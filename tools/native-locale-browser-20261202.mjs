#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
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

async function exportSource(output) {
  fs.mkdirSync(output, { mode: 0o700 });
  const archive = spawn('git', ['archive', reviewedCommit, 'src', 'public', 'index.html',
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

export async function preflight({ output, credentials, sourceExport }) {
  assert.equal(git(['rev-parse', `${reviewedCommit}^{commit}`]).trim(), reviewedCommit);
  const parent = fs.realpathSync(path.dirname(output));
  assert.ok(parent.startsWith(`${workspace}/.artifacts/`),
    'Private evidence must be in a task-owned artifacts directory');
  assert.ok(!fs.existsSync(output), 'Preflight requires a fresh output directory');
  fs.mkdirSync(output, { mode: 0o700 });
  const write = (name, value) => fs.writeFileSync(path.join(output, name),
    `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  const report = { commit: reviewedCommit, status: 'PREFLIGHT_INCOMPLETE',
    sourceServerLaunched: false, browserAcceptance: false, sharedDistUsed: false,
    fullBuildRun: false, dependencyInstallRun: false, blockers: [] };
  const source = sourceExport ? fs.realpathSync(sourceExport) : path.join(output, 'source');
  if (!sourceExport) await exportSource(source);
  assert.ok(source.startsWith(`${workspace}/.artifacts/`),
    'Source inputs must be a private committed export');
  const sourceFiles = git(['ls-tree', '-rz', '--full-tree', reviewedCommit, 'src', 'public',
    'index.html', 'package.json', 'pnpm-lock.yaml', 'vite.config.ts', 'vite-plugins'])
    .split('\0').filter(Boolean).map(line => {
      const [metadata, relative] = line.split('\t');
      const [mode, type, oid] = metadata.split(' ');
      assert.equal(type, 'blob');
      const bytes = fs.readFileSync(path.join(source, relative));
      const actualOid = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      assert.equal(actualOid, oid, `Source export drift: ${relative}`);
      fs.chmodSync(path.join(source, relative), mode === '100755' ? 0o500 : 0o400);
      return { path: relative, gitOid: oid, sha256: digest(bytes), bytes: bytes.length };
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    output: { type: 'string' }, credentials: { type: 'string' },
    'source-export': { type: 'string' },
  } });
  assert.ok(values.output && values.credentials, 'Use --output <fresh private path> --credentials <private file>');
  preflight({ output: path.resolve(values.output), credentials: path.resolve(values.credentials),
    sourceExport: values['source-export'] ? path.resolve(values['source-export']) : undefined })
    .then(report => { process.exitCode = report.blockers.length ? 2 : 0; })
    .catch(error => {
      console.error(JSON.stringify({ status: 'PREFLIGHT_FAILED', error: error.name,
        detailSha256: digest(error.message), sourceServerLaunched: false }));
      process.exitCode = 1;
    });
}
