#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { request as httpRequest } from 'node:http';
import ts from 'typescript';

export const reviewedCommit = 'c602a27f60268bfd805346b8279ab117a2c37bb6';
export const apiPrefix = '/api/ibizplm__plmweb';
export const parserInputLimit = 256 * 1024;
const project = fileURLToPath(new URL('../', import.meta.url));
const workspace = path.dirname(project);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function git(args, encoding = 'utf8') {
  const result = spawnSync('git', args, {
    cwd: project, encoding, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  assert.equal(result.status, 0, 'Cannot read committed source inputs');
  return result.stdout;
}

export function validateApplicationCommit(commit = reviewedCommit,
  resolveCommit = value => git(['rev-parse', `${value}^{commit}`]).trim()) {
  assert.match(commit, /^[a-f0-9]{40}$/, 'Application selection requires an exact commit hash');
  assert.equal(resolveCommit(commit), commit, 'Application hash must identify the commit itself');
  return commit;
}

export function inspectSystemExports(source) {
  assert.ok(Buffer.byteLength(source) <= parserInputLimit,
    'SystemJS module exceeds the bounded parser input; do not attempt a whole-runtime parse');
  const tree = ts.createSourceFile('system.js', source, ts.ScriptTarget.Latest, true);
  assert.equal(tree.parseDiagnostics.length, 0);
  const unparen = node => ts.isParenthesizedExpression(node) ? unparen(node.expression) : node;
  const names = new Set();
  function registration(node) {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === 'System.register') {
      const factory = unparen(node.arguments.at(-1));
      assert.ok(ts.isFunctionExpression(factory) || ts.isArrowFunction(factory));
      const exported = factory.parameters[0]?.name;
      assert.ok(exported && ts.isIdentifier(exported));
      const binding = exported.text;
      function visit(item) {
        if (item !== factory && ts.isFunctionLike(item) &&
          item.parameters.some(parameter => parameter.name.getText(tree) === binding)) return;
        if (ts.isCallExpression(item) && ts.isIdentifier(item.expression) &&
          item.expression.text === binding) {
          const argument = item.arguments[0];
          if (argument && ts.isStringLiteralLike(argument)) names.add(argument.text);
          if (argument && ts.isObjectLiteralExpression(argument)) {
            for (const property of argument.properties) {
              if (property.name && !ts.isComputedPropertyName(property.name)) {
                names.add(property.name.text);
              }
            }
          }
        }
        ts.forEachChild(item, visit);
      }
      visit(factory);
    } else ts.forEachChild(node, registration);
  }
  registration(tree);
  return [...names].sort();
}

export function assertBootstrapRequest(method, requestPath, body) {
  assert.ok([
    `POST ${apiPrefix}/v7/login`,
    `GET ${apiPrefix}/uaa/getbydcsystem/ibizplm`,
    `GET ${apiPrefix}/appdata`,
  ].includes(`${method} ${requestPath}`), 'Only exact normal bootstrap requests are reviewed');
  if (method === 'POST') {
    assert.deepEqual(Object.keys(body || {}).sort(), ['loginname', 'password']);
    assert.ok(Object.values(body).every(value => typeof value === 'string' && value.length > 0));
  } else assert.equal(body, undefined);
}

export async function observeBootstrap(credential, request = fetch, record = () => {}) {
  let token;
  let selection;
  const report = { status: 'BLOCKED_NATIVE_BOOTSTRAP', normalUiLogin: false, requests: [],
    suppliedIdentity: false, tokenPersisted: false };
  const call = async (method, suffix, body) => {
    const pathname = `${apiPrefix}${suffix}`;
    assertBootstrapRequest(method, pathname, body);
    const response = await request(`http://127.0.0.1:30250${pathname}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {
        accept: 'application/json', 'content-type': 'application/json',
        srfsystemid: selection?.systemid || 'ibizplm',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(selection ? { srforgid: selection.orgid } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length <= 4 * 1024 * 1024, 'Bootstrap response exceeds the bounded input');
    let data;
    try { data = JSON.parse(bytes); } catch {}
    const item = { method, pathname, status: response.status, bytes: bytes.length,
      sha256: digest(bytes), json: data !== undefined };
    report.requests.push(item);
    record(item, response.status >= 400 ? bytes : undefined);
    assert.equal(response.status, 200, `Bootstrap HTTP ${response.status}`);
    assert.ok(data && typeof data === 'object', 'Bootstrap requires native JSON');
    return data;
  };
  try {
    const login = await call('POST', '/v7/login',
      { loginname: credential.username, password: credential.password });
    assert.ok(typeof login.token === 'string' && login.token.length > 0);
    token = login.token;
    const choices = await call('GET', '/uaa/getbydcsystem/ibizplm');
    assert.ok(Array.isArray(choices) && choices.length > 0);
    // The native auth guard selects the first returned organization.
    selection = choices[0];
    assert.equal(selection.systemid, 'ibizplm');
    assert.equal(selection.orgid, credential.organizationId);
    const appdata = await call('GET', '/appdata');
    assert.equal(appdata.context?.srforgid, credential.organizationId);
    assert.equal(appdata.context?.srfpersonid, credential.personId);
    assert.equal(appdata.context?.srfuserid, credential.userId);
    report.status = 'OBSERVED_NATIVE_BOOTSTRAP_PREREQUISITES';
    report.nativeIdentityMatches = true;
  } catch (error) {
    report.failure = { name: error.name, messageSha256: digest(error.message) };
  } finally {
    token = undefined;
  }
  return report;
}

function privateCredential(filename) {
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(fd);
    assert.ok(info.isFile() && info.uid === process.geteuid() &&
      (info.mode & 0o077) === 0 && info.size < 65536, 'Expected an owned private credential file');
    const bytes = fs.readFileSync(fd);
    const value = JSON.parse(bytes);
    for (const name of ['username', 'password', 'organizationId', 'userId', 'personId']) {
      assert.ok(typeof value[name] === 'string' && value[name].length > 0);
    }
    return { value, sha256: digest(bytes) };
  } finally { fs.closeSync(fd); }
}

async function exportSource(output, applicationCommit) {
  fs.mkdirSync(output, { mode: 0o700 });
  const archive = spawn('git', ['archive', applicationCommit, 'src', 'public', 'index.html',
    'package.json', 'pnpm-lock.yaml', 'vite.config.ts', 'vite-plugins'], {
    cwd: project, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const extract = spawn('tar', ['-x', '-C', output], { stdio: ['pipe', 'ignore', 'pipe'] });
  archive.stdout.pipe(extract.stdin);
  const wait = child => new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Source export failed')));
  });
  await Promise.all([wait(archive), wait(extract)]);
}

export async function preflight({ output, credentials, sourceExport,
  applicationCommit = reviewedCommit }) {
  applicationCommit = validateApplicationCommit(applicationCommit);
  const parent = fs.realpathSync(path.dirname(output));
  assert.ok(parent.startsWith(`${workspace}/.artifacts/`),
    'Private evidence must be in a task-owned artifacts directory');
  assert.ok(!fs.existsSync(output), 'Preflight requires a fresh output directory');
  fs.mkdirSync(output, { mode: 0o700 });
  const write = (name, value) => fs.writeFileSync(path.join(output, name),
    `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  const report = { commit: applicationCommit, status: 'PREFLIGHT_INCOMPLETE',
    sourceServerLaunched: false, browserAcceptance: false, sharedDistUsed: false,
    fullBuildRun: false, dependencyInstallRun: false, blockers: [] };
  const source = sourceExport ? fs.realpathSync(sourceExport) : path.join(output, 'source');
  if (!sourceExport) await exportSource(source, applicationCommit);
  assert.ok(source.startsWith(`${workspace}/.artifacts/`),
    'Source inputs must be a private committed export');
  const sourceFiles = git(['ls-tree', '-rz', '--full-tree', applicationCommit, 'src', 'public',
    'index.html', 'package.json', 'pnpm-lock.yaml', 'vite.config.ts', 'vite-plugins'])
    .split('\0').filter(Boolean).map(line => {
      const [metadata, relative] = line.split('\t');
      const [mode, type, oid] = metadata.split(' ');
      assert.equal(type, 'blob');
      assert.ok(['100644', '100755'].includes(mode), 'Reviewed export contains a non-file');
      const bytes = fs.readFileSync(path.join(source, relative));
      const actualOid = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      assert.equal(actualOid, oid, `Source export drift: ${relative}`);
      fs.chmodSync(path.join(source, relative), mode === '100755' ? 0o500 : 0o400);
      return { path: relative, mode, gitOid: oid, sha256: digest(bytes), bytes: bytes.length };
    });
  write('source-inputs.private.json', sourceFiles);
  report.exportedFiles = sourceFiles.length;
  report.exportedSourceFingerprint = digest(JSON.stringify(sourceFiles));
  report.sourceHashes = Object.fromEntries(sourceFiles.filter(item => [
    'src/main.ts', 'src/locale/model-locale.ts', 'src/locale/en.json',
    'src/model/model-loader.ts', 'src/guard/auth-guard/auth-guard.ts',
    'public/environments/environment.js', 'vite.config.ts',
    'vite-plugins/ibiz-vite-plugin.ts', 'index.html',
  ].includes(item.path)).map(item => [item.path, item.sha256]));
  const map = JSON.parse(fs.readFileSync(path.join(source, 'public/extras/json/system-import.json')));
  const runtime = [];
  const exportsByPackage = new Map();
  for (const [name, relative] of Object.entries(map.imports)) {
    const runtimeName = /^@ibiz-template\/([a-z0-9-]+)$/.exec(name);
    const filename = runtimeName
      ? path.join(project, 'node_modules', name, 'dist/index.system.min.js')
      : path.resolve(source, 'public/extras/json', relative);
    if (!fs.existsSync(filename)) {
      report.blockers.push({ kind: 'MISSING_LOCAL_SYSTEM_MODULE', name });
      continue;
    }
    const bytes = fs.readFileSync(filename);
    if (bytes.length > parserInputLimit) {
      runtime.push({ name, filename, sha256: digest(bytes), bytes: bytes.length,
        exportInspection: 'BLOCKED_PARSER_INPUT_BUDGET' });
      report.blockers.push({ kind: 'BOUNDED_RUNTIME_EXPORT_MANIFEST_REQUIRED', name,
        bytes: bytes.length, parserInputLimit });
      continue;
    }
    const exports = inspectSystemExports(bytes.toString('utf8'));
    runtime.push({ name, filename, sha256: digest(bytes), bytes: bytes.length, exports });
    exportsByPackage.set(name, new Set(exports));
  }
  const requiredImports = [];
  for (const input of sourceFiles.filter(item => /^src\/.*\.(?:ts|tsx)$/.test(item.path) &&
    !item.path.endsWith('.d.ts'))) {
    const bytes = fs.readFileSync(path.join(source, input.path), 'utf8');
    if (Buffer.byteLength(bytes) > parserInputLimit) {
      const externalImports = ts.preProcessFile(bytes, true, true).importedFiles
        .map(item => item.fileName).filter(name => !name.startsWith('.') && !name.startsWith('@/'));
      if (externalImports.length) {
        report.blockers.push({ kind: 'BOUNDED_SOURCE_IMPORT_MANIFEST_REQUIRED',
          source: input.path, modules: [...new Set(externalImports)],
          bytes: Buffer.byteLength(bytes), parserInputLimit });
      }
      continue;
    }
    const compiled = ts.transpileModule(bytes, {
      fileName: input.path, compilerOptions: {
        module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.Preserve, importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
      },
    }).outputText;
    const tree = ts.createSourceFile(input.path, compiled, ts.ScriptTarget.Latest, false);
    for (const node of tree.statements) {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
      const name = node.moduleSpecifier.text;
      const available = exportsByPackage.get(name);
      if (!available) continue;
      const clause = node.importClause;
      if (!clause) continue;
      const required = [];
      if (clause.name) required.push('default');
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        required.push(...clause.namedBindings.elements.map(item => (item.propertyName || item.name).text));
      }
      for (const exported of required) {
        requiredImports.push({ source: input.path, module: name, exported });
        if (!available.has(exported)) {
          report.blockers.push({ kind: 'LOCAL_SYSTEM_EXPORT_UNPROVEN',
            source: input.path, module: name, exported });
        }
      }
    }
  }
  write('runtime-inputs.private.json', runtime);
  write('required-runtime-exports.private.json', requiredImports);
  report.runtimeInputFingerprint = digest(JSON.stringify(runtime));
  report.runtimeModules = runtime.length;
  report.requiredRuntimeImports = requiredImports.length;
  report.candidateDesign = {
    committedApplicationSource: true, originalIndexEntry: '/src/main.ts',
    configFile: false, loopbackOnly: true, privateCacheOnly: true,
    disabledBroadDependencyDiscovery: true, skippedNodeModulesCopyHook: true,
    systemRuntimeFromExistingLocalArtifacts: true, noControllerOrStoreInjection: true,
    exactBootstrapProxyRequests: 3, businessProxyRequestsReviewed: false,
    status: 'DESIGN_ONLY_NO_VITE_SERVER_IMPLEMENTED',
  };
  const credential = privateCredential(credentials);
  report.credentialInputSha256 = credential.sha256;
  report.bootstrap = await observeBootstrap(credential.value, fetch, (item, errorBytes) => {
    if (errorBytes) {
      fs.writeFileSync(path.join(output, `bootstrap-error-${item.status}.private.json`),
        errorBytes, { flag: 'wx', mode: 0o600 });
    }
  });
  if (report.bootstrap.status !== 'OBSERVED_NATIVE_BOOTSTRAP_PREREQUISITES') {
    report.blockers.push({ kind: 'NATIVE_BOOTSTRAP_UNAVAILABLE' });
  }
  report.status = report.blockers.length ? 'BLOCKED_BEFORE_SOURCE_SERVER' : 'PREFLIGHT_INPUTS_OBSERVED';
  write('preflight.private.json', report);
  console.log(JSON.stringify({ status: report.status, blockers: report.blockers,
    exportedFiles: report.exportedFiles, runtimeModules: report.runtimeModules,
    normalBootstrapObserved: report.bootstrap.nativeIdentityMatches === true,
    sourceServerLaunched: false, browserAcceptance: false }));
  return report;
}

const viteRequire = createRequire(createRequire(import.meta.url).resolve('vite'));

export async function rewriteNativeImports(source, modules) {
  const lexer = viteRequire('es-module-lexer');
  await lexer.init;
  const [imports] = lexer.parse(source);
  const replacements = [];
  let serial = 0;
  for (const entry of imports) {
    if (!entry.n || !modules.has(entry.n)) continue;
    if (entry.d >= 0) {
      replacements.push({ start: entry.ss, end: entry.se,
        text: `globalThis.System.import(${JSON.stringify(entry.n)})` });
      continue;
    }
    const statement = ts.createSourceFile('import.js', source.slice(entry.ss, entry.se),
      ts.ScriptTarget.Latest, false).statements[0];
    assert.ok(ts.isImportDeclaration(statement), 'Native runtime re-exports require explicit review');
    const binding = statement.importClause;
    const variable = `__native_runtime_${serial++}`;
    const required = [];
    const declarations = [];
    if (binding?.name) {
      required.push('default');
      declarations.push(`const ${binding.name.text} = ${variable}.default;`);
    }
    if (binding?.namedBindings) {
      if (ts.isNamespaceImport(binding.namedBindings)) {
        declarations.push(`const ${binding.namedBindings.name.text} = ${variable};`);
      } else {
        for (const specifier of binding.namedBindings.elements) {
          const name = (specifier.propertyName || specifier.name).text;
          required.push(name);
          declarations.push(`const ${specifier.name.text} = ${variable}[${JSON.stringify(name)}];`);
        }
      }
    }
    replacements.push({ start: entry.ss, end: entry.se, text: [
      `const ${variable} = await globalThis.System.import(${JSON.stringify(entry.n)});`,
      `for (const key of ${JSON.stringify(required)}) {`,
      `if (!Object.prototype.hasOwnProperty.call(${variable}, key)) throw new Error(` +
        `${JSON.stringify(`Native module ${entry.n} is missing export `)} + key);`,
      '}',
      ...declarations,
    ].join('\n') });
  }
  let result = source;
  for (const change of replacements.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, change.start) + change.text + result.slice(change.end);
  }
  return result;
}

export function allowedSourceRequest(method, pathname, body, reviewed = []) {
  try {
    if (!pathname.startsWith(`${apiPrefix}/`) || /[%\\?#\s]/.test(pathname) ||
      pathname.split('/').some(part => part === '.' || part === '..')) return false;
    assertBootstrapRequest(method, pathname, body);
    return true;
  } catch {
    return reviewed.some(item => item.method === method && item.pathname === pathname &&
      ['GET', 'POST'].includes(method) &&
      (method === 'GET' || /\/fetch_[a-z0-9_]+$/.test(pathname))) &&
      (method !== 'POST' || body && typeof body === 'object' && !Array.isArray(body));
  }
}

export function allowedSourceQuery(method, pathname, search, reviewed = []) {
  const query = new URLSearchParams(search);
  const keys = [...query.keys()].sort().join(',');
  return method === 'GET' && search.startsWith('?') && reviewed.some(item =>
    item.method === method && item.pathname === pathname && item.search === search &&
    /^[a-f0-9]{32}$/.test(query.get('product') || '') &&
    (pathname === `${apiPrefix}/dictionaries/codelist/SysOperator` &&
      keys === 'product,size' && query.get('size') === '10000' ||
      pathname === `${apiPrefix}/appdata` && keys === 'product'));
}

function processImage(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const values = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
  return { pid, ppid: Number(values[1]), startTicks: values[19],
    executable: fs.readlinkSync(`/proc/${pid}/exe`),
    rssKiB: Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] || 0),
    hwmKiB: Number(status.match(/^VmHWM:\s+(\d+)/m)?.[1] || 0) };
}

export function selectProcessDescendants(root, images, tracked = []) {
  const ids = new Set([root.pid]);
  const byId = new Map(images.map(item => [item.pid, item]));
  assert.equal(byId.get(root.pid)?.startTicks, root.startTicks, 'Root process image changed');
  assert.equal(byId.get(root.pid)?.executable, root.executable, 'Root executable changed');
  for (const item of tracked) {
    const current = byId.get(item.pid);
    if (current?.startTicks === item.startTicks && current.executable === item.executable) {
      ids.add(item.pid);
    }
  }
  let added = true;
  while (added) {
    added = false;
    for (const item of byId.values()) {
      if (!ids.has(item.pid) && ids.has(item.ppid) &&
        BigInt(item.startTicks) >= BigInt(root.startTicks)) {
        ids.add(item.pid);
        added = true;
      }
    }
  }
  return [...ids].map(pid => byId.get(pid)).sort((a, b) => a.pid - b.pid);
}

export function validatePrivateOutput(output, artifactRoot = path.join(workspace, '.artifacts')) {
  const root = fs.realpathSync(artifactRoot);
  const destination = path.resolve(output);
  const parent = fs.realpathSync(path.dirname(destination));
  assert.ok(parent.startsWith(`${root}${path.sep}`),
    'Source server output must be in a private task-owned artifacts directory');
  const info = fs.statSync(parent);
  assert.ok(info.isDirectory() && info.uid === process.geteuid() &&
    (info.mode & 0o077) === 0, 'Source server output parent must be owned and private');
  assert.ok(!fs.existsSync(destination), 'A new source-server evidence directory is required');
  return path.join(parent, path.basename(destination));
}

export function verifyReviewedSourceManifest(source, inputs, expected) {
  assert.ok(Array.isArray(inputs) && Array.isArray(expected));
  const names = inputs.map(item => item.path);
  assert.equal(new Set(names).size, names.length, 'Duplicate source manifest path');
  for (const name of names) {
    assert.ok(typeof name === 'string' && name.length > 0 && !path.isAbsolute(name) &&
      !name.includes('\\') && name.split('/').every(part => part && part !== '.' && part !== '..'),
    'Unsafe source manifest path');
  }
  assert.deepEqual([...names].sort(), expected.map(item => item.path).sort(),
    'The manifest must cover the complete reviewed commit export');
  const declared = new Map(inputs.map(item => [item.path, item]));
  const actualNames = [];
  const scan = (directory, prefix = '') => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      assert.ok(!entry.isSymbolicLink(), 'Source export cannot contain symlinks');
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) scan(filename, name);
      else {
        assert.ok(entry.isFile(), 'Unexpected source export file type');
        actualNames.push(name);
      }
    }
  };
  scan(source);
  assert.deepEqual(actualNames.sort(), [...names].sort(), 'Unreviewed files in source export');
  for (const item of expected) {
    const metadata = declared.get(item.path);
    assert.equal(metadata.mode, item.mode, `Reviewed Git mode mismatch: ${item.path}`);
    assert.equal(metadata.gitOid, item.gitOid, `Reviewed Git identity mismatch: ${item.path}`);
    const info = fs.statSync(path.join(source, item.path));
    assert.equal((info.mode & 0o111) !== 0, item.mode === '100755',
      `Source executable mode mismatch: ${item.path}`);
    const bytes = fs.readFileSync(path.join(source, item.path));
    const oid = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    assert.equal(oid, item.gitOid, `Committed source drift: ${item.path}`);
    assert.equal(bytes.length, metadata.bytes, `Source length mismatch: ${item.path}`);
    assert.equal(digest(bytes), metadata.sha256, `Source digest mismatch: ${item.path}`);
  }
}

export async function serveNativeSource({ output, sourceExport, manifest, port = 0,
  applicationCommit = reviewedCommit }) {
  assert.ok(output && sourceExport && manifest);
  applicationCommit = validateApplicationCommit(applicationCommit);
  assert.ok(Number.isInteger(port) && port >= 0 && port <= 65535, 'Invalid loopback port');
  const source = fs.realpathSync(sourceExport);
  assert.ok(source.startsWith(`${workspace}/.artifacts/`));
  output = validatePrivateOutput(output);
  const inputs = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const expected = git(['ls-tree', '-rz', '--full-tree', applicationCommit, 'src', 'public',
    'index.html', 'package.json', 'pnpm-lock.yaml', 'vite.config.ts', 'vite-plugins'])
    .split('\0').filter(Boolean).map(line => {
      const [metadata, relative] = line.split('\t');
      const [mode, type, oid] = metadata.split(' ');
      assert.equal(type, 'blob');
      assert.ok(['100644', '100755'].includes(mode), 'Reviewed export contains a non-file');
      return { path: relative, mode, gitOid: oid };
    });
  verifyReviewedSourceManifest(source, inputs, expected);
  fs.mkdirSync(output, { mode: 0o700 });
  const log = (name, value) => fs.appendFileSync(path.join(output, name),
    `${JSON.stringify({ at: new Date().toISOString(), ...value })}\n`, { mode: 0o600 });
  const map = JSON.parse(fs.readFileSync(path.join(source, 'public/extras/json/system-import.json')));
  const moduleNames = new Set(Object.keys(map.imports));
  const assetRoots = Object.fromEntries(['core', 'runtime', 'model-helper', 'vue3-util',
    'vue3-components', 'web-theme', 'devtool'].map(name =>
    [name, fs.realpathSync(path.join(project, 'node_modules/@ibiz-template', name, 'dist'))]));
  const assetTypes = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2' };
  const binding = processImage(process.pid);
  fs.writeFileSync(path.join(output, 'process-binding.private.json'), JSON.stringify(binding),
    { mode: 0o600 });
  const tracked = new Map();
  const sample = () => {
    const images = [];
    let disappearedOrUnavailable = 0;
    for (const name of fs.readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
      try {
        images.push(processImage(Number(name)));
      } catch { disappearedOrUnavailable += 1; }
    }
    const owned = selectProcessDescendants(binding, images, [...tracked.values()]);
    owned.forEach(item => tracked.set(item.pid, item));
    log('resources.private.jsonl', { processes: owned,
      aggregateRssKiB: owned.reduce((sum, item) => sum + item.rssKiB, 0),
      scannedProcessImages: images.length, disappearedOrUnavailable,
      snapshotRaceFreeClaimed: false });
    if (owned.some(item => item.rssKiB > 512 * 1024) ||
      owned.reduce((sum, item) => sum + item.rssKiB, 0) > 1024 * 1024) {
      log('budget-failure.private.jsonl', { processes: owned });
      void close('RESOURCE_BUDGET_EXCEEDED');
    }
  };
  process.env.NODE_ENV = 'production';
  const { createServer } = await import('vite');
  const { default: vue } = await import('@vitejs/plugin-vue');
  const { default: vueJsx } = await import('@vitejs/plugin-vue-jsx');
  const mime = filename => assetTypes[path.extname(filename)] || 'application/octet-stream';
  const localRequire = createRequire(path.join(project, 'package.json'));
  const aliases = {
    '@': path.join(source, 'src'),
    '@ibiz/rt-model-api': path.join(project, 'node_modules/@ibiz/rt-model-api/es/index.mjs'),
    'vue-text-format': path.join(project, 'node_modules/vue-text-format/src/main.js'),
    'element-plus/dist/locale/en.mjs': path.join(project, 'node_modules/element-plus/dist/locale/en.mjs'),
    'element-plus/dist/locale/zh-cn.mjs': path.join(project, 'node_modules/element-plus/dist/locale/zh-cn.mjs'),
  };
  const dayjsLocale = fs.realpathSync(localRequire.resolve('dayjs/locale/zh-cn'));
  const observer = `addEventListener('error', e => console.error('[native-observer:error]', e.message));
addEventListener('unhandledrejection', e => console.error('[native-observer:unhandled]', String(e.reason)));`;
  const server = await createServer({
    configFile: false, root: source, publicDir: path.join(source, 'public'),
    cacheDir: path.join(output, 'vite-cache'), base: '/', clearScreen: false,
    optimizeDeps: { disabled: true, noDiscovery: true, include: [] },
    resolve: { alias: aliases },
    css: { preprocessorOptions: { scss: {
      additionalData: `@import "${path.join(project, 'node_modules/@ibiz-template/theme/style/global.scss')}";`,
    } } },
    server: {
      host: '127.0.0.1', port, strictPort: true, hmr: false,
      watch: { ignored: ['**/*'] },
      fs: { strict: true, allow: [source, path.join(project, 'node_modules'),
        ...Object.values(assetRoots), fs.realpathSync(path.join(project, 'node_modules/@ibiz/rt-model-api')),
        fs.realpathSync(path.join(project, 'node_modules/element-plus')),
        fs.realpathSync(path.join(project, 'node_modules/vue-text-format'))] },
    },
    plugins: [
      {
        name: 'native-source-boundaries',
        configureServer(instance) {
          instance.middlewares.use(async (req, res, next) => {
            const raw = req.url || '/';
            const url = new URL(raw, 'http://native.invalid');
            const respond = (status, body, type = 'application/json') => {
              res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
              res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
            };
            res.setHeader('Content-Security-Policy',
              "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; " +
              "style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:");
            res.once('finish', () => log('requests.private.jsonl', {
              method: req.method, path: url.pathname, status: res.statusCode }));
            if (raw.split('?')[0] !== url.pathname || /[%\\]/.test(url.pathname)) {
              respond(403, { code: 'NATIVE_SOURCE_PATH_DENIED' }); return;
            }
            if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ibizutil/')) {
              const chunks = [];
              let size = 0;
              for await (const chunk of req) {
                size += chunk.length;
                if (size > 65536) { respond(413, { code: 'NATIVE_BODY_LIMIT' }); return; }
                chunks.push(chunk);
              }
              const bytes = Buffer.concat(chunks);
              let body;
              try { body = bytes.length ? JSON.parse(bytes) : undefined; } catch {}
              const readsFile = path.join(output, 'reviewed-reads.private.json');
              const reviewed = fs.existsSync(readsFile) ? JSON.parse(fs.readFileSync(readsFile)) : [];
              if (url.search
                ? !allowedSourceQuery(req.method, url.pathname, url.search, reviewed)
                : !allowedSourceRequest(req.method, url.pathname, body, reviewed)) {
                log('denied.private.jsonl', { method: req.method, path: url.pathname,
                  queryKeys: [...url.searchParams.keys()], bodyKeys: Object.keys(body || {}) });
                respond(403, { code: 'NATIVE_READ_ONLY_UNREVIEWED' }); return;
              }
              const headers = { ...req.headers, host: '127.0.0.1:30250' };
              for (const key of ['connection', 'upgrade', 'transfer-encoding']) delete headers[key];
              const outgoing = httpRequest(`http://127.0.0.1:30250${url.pathname}${url.search}`, {
                method: req.method, headers, timeout: 15000,
              }, incoming => {
                const parts = [];
                incoming.on('data', chunk => parts.push(chunk));
                incoming.on('end', () => {
                  const result = Buffer.concat(parts);
                  const responseHeaders = { ...incoming.headers, 'cache-control': 'no-store' };
                  delete responseHeaders['transfer-encoding'];
                  delete responseHeaders.connection;
                  log('business-responses.private.jsonl', { method: req.method,
                    path: url.pathname, status: incoming.statusCode, bytes: result.length,
                    sha256: digest(result), identityHeadersInjected: false });
                  if (!url.pathname.endsWith('/v7/login')) {
                    const filename = `response-${Date.now()}-${digest(url.pathname).slice(0, 8)}.private.json`;
                    fs.writeFileSync(path.join(output, filename), result, { mode: 0o600 });
                  }
                  res.writeHead(incoming.statusCode, responseHeaders);
                  res.end(result);
                });
              });
              outgoing.on('timeout', () => outgoing.destroy());
              outgoing.on('error', () => respond(502, { code: 'NATIVE_UPSTREAM_FAILURE' }));
              outgoing.end(bytes); return;
            }
            if (!['GET', 'HEAD'].includes(req.method)) {
              respond(405, { code: 'NATIVE_STATIC_READ_ONLY' }); return;
            }
            if (url.pathname === '/__native/observe.js') {
              respond(200, observer, 'text/javascript'); return;
            }
            const native = /^\/extras\/js\/@ibiz-template\/([^/]+)\/(.+)$/.exec(url.pathname);
            if (native && assetRoots[native[1]]) {
              const filename = path.resolve(assetRoots[native[1]], native[2]);
              if (!filename.startsWith(`${assetRoots[native[1]]}/`) || !fs.existsSync(filename)) {
                respond(404, { code: 'NATIVE_ASSET_MISSING' }); return;
              }
              const bytes = fs.readFileSync(filename);
              log('served-assets.private.jsonl', { path: url.pathname,
                source: filename, bytes: bytes.length, sha256: digest(bytes) });
              respond(200, bytes, mime(filename)); return;
            }
            next();
          });
        },
        resolveId(id) {
          if (id === 'dayjs/locale/zh-cn') return '\0native-dayjs-locale';
        },
        load(id) {
          if (id !== '\0native-dayjs-locale') return;
          const original = fs.readFileSync(dayjsLocale, 'utf8');
          log('served-assets.private.jsonl', { path: 'native-dayjs-locale', source: dayjsLocale,
            sha256: digest(original), bytes: Buffer.byteLength(original) });
          return `const nativeDayjs = await globalThis.System.import('dayjs');
const module = { exports: {} };
const require = name => { if (name !== 'dayjs') throw new Error('Unexpected locale dependency');
return nativeDayjs.default; };
(function(module,exports,require) { ${original}\n})(module,module.exports,require);
export default module.exports;`;
        },
        transformIndexHtml(html) {
          const styles = Object.values(map.styles).flat().map(value =>
            ({ tag: 'link', attrs: { rel: 'stylesheet', href: value.replace('../', '/extras/') },
              injectTo: 'head' }));
          return { html, tags: [...styles, { tag: 'script',
            attrs: { src: '/__native/observe.js' }, injectTo: 'head-prepend' }] };
        },
      },
      vue({ template: { compilerOptions: { isCustomElement: tag => tag.startsWith('ion-') } } }),
      vueJsx({ isCustomElement: tag => tag.startsWith('ion-') }),
      {
        name: 'native-system-import-identity', enforce: 'post',
        async transform(code, id) {
          if (!/\.(?:[cm]?[jt]sx?|vue)(?:\?|$)/.test(id) || /(?:type=style|\.css)/.test(id)) return;
          const result = await rewriteNativeImports(code, moduleNames);
          if (id.startsWith(source)) {
            log('served-source.private.jsonl', { path: path.relative(source, id.split('?')[0]),
              inputSha256: fs.existsSync(id.split('?')[0])
                ? digest(fs.readFileSync(id.split('?')[0])) : null,
              transformedSha256: digest(result), bytes: Buffer.byteLength(result) });
          }
          return { code: result, map: null };
        },
      },
    ],
  });
  let closing = false;
  const close = async reason => {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    log('shutdown.private.jsonl', { reason, finalProcessImage: processImage(process.pid) });
    await server.close();
    process.exit(reason === 'RESOURCE_BUDGET_EXCEEDED' ? 3 : 0);
  };
  const timer = setInterval(sample, 500);
  process.on('SIGTERM', () => void close('SIGTERM'));
  process.on('SIGINT', () => void close('SIGINT'));
  await server.listen();
  sample();
  const address = server.httpServer.address();
  fs.writeFileSync(path.join(output, 'server.private.json'), JSON.stringify({
    url: `http://127.0.0.1:${address.port}/`, commit: applicationCommit,
    pid: process.pid, processBinding: binding, originalEntry: '/src/main.ts',
    configFile: false, optimizeDepsDisabled: true, source, inputManifest: manifest,
  }, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ url: `http://127.0.0.1:${address.port}/`, pid: process.pid }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    output: { type: 'string' }, credentials: { type: 'string' },
    'source-export': { type: 'string' },
    serve: { type: 'boolean' }, manifest: { type: 'string' }, port: { type: 'string' },
    'application-commit': { type: 'string' },
  } });
  assert.ok(values.output && (values.serve ? values.manifest && values['source-export'] : values.credentials),
    'Use a fresh --output with credentials for preflight or --serve --manifest --source-export');
  const task = values.serve ? serveNativeSource({ output: path.resolve(values.output),
    sourceExport: path.resolve(values['source-export']), manifest: path.resolve(values.manifest),
    port: values.port === undefined ? 0 : Number(values.port),
    applicationCommit: values['application-commit'] || reviewedCommit })
    : preflight({ output: path.resolve(values.output), credentials: path.resolve(values.credentials),
    sourceExport: values['source-export'] ? path.resolve(values['source-export']) : undefined,
    applicationCommit: values['application-commit'] || reviewedCommit })
      .then(report => { process.exitCode = report.blockers.length ? 2 : 0; });
  task.catch(error => {
      console.error(JSON.stringify({ status: 'PREFLIGHT_FAILED', error: error.name,
        detailSha256: digest(error.message), sourceServerLaunched: false }));
      process.exitCode = 1;
    });
}
