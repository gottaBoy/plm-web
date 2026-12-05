import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { after, test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

assert(process.execArgv.includes('--test-isolation=none'));
assert(process.execArgv.includes('--max-old-space-size=192'));
assert(process.execArgv.includes('--max-semi-space-size=4'));

const repositoryRequire = createRequire(
  new URL('../../package.json', import.meta.url),
);
const explicitRoot = process.env.WIKI_PUBLICATION_JSONC_ROOT;
if (explicitRoot) assert(isAbsolute(explicitRoot));
const packageFile = explicitRoot
  ? join(fs.realpathSync(explicitRoot), 'package.json')
  : repositoryRequire.resolve('jsonc-parser/package.json');
const packageMetadata = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
assert.equal(packageMetadata.name, 'jsonc-parser');
assert.equal(packageMetadata.version, '3.2.1');
assert.equal(packageMetadata.license, 'MIT');
const packageRequire = createRequire(packageFile);
const scannerPins = [
  [
    'lib/umd/impl/scanner.js',
    '1532ee2eda528d0d08742a8cd841cebcb2d9286b0a842cde4d68e633d5d77726',
  ],
  [
    'lib/esm/impl/scanner.js',
    '65c28ee5c3b051940a7dad840e645060cbd7a61b42a560600ddc8977470add3e',
  ],
].map(([relative, expected]) => {
  const file = join(dirname(packageFile), relative);
  const sha256 = createHash('sha256')
    .update(fs.readFileSync(file))
    .digest('hex');
  assert.equal(
    sha256,
    expected,
    'The declared local scanner patch must be applied',
  );
  return { file, sha256 };
});
const library = packageRequire(packageMetadata.main);
const source = fs.readFileSync(
  new URL('../../src/share/wiki-publication-json.ts', import.meta.url),
  'utf8',
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
  },
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics?.length, 0);

function load() {
  const exports = {};
  let materializations = 0;
  vm.runInNewContext(
    compiled.outputText,
    {
      exports,
      require(name) {
        assert.equal(name, 'jsonc-parser');
        return library;
      },
      SyntaxError,
      JSON: {
        parse(text) {
          materializations += 1;
          return JSON.parse(text);
        },
      },
    },
    { filename: 'wiki-publication-json.js' },
  );
  return { ...exports, materializations: () => materializations };
}

function rejects(raw) {
  const api = load();
  assert.throws(
    () => api.parseWikiPublicationJson(raw),
    error =>
      error instanceof SyntaxError &&
      error.message === 'Invalid Wiki publication JSON',
  );
  return api;
}

test('the whole wrapper uses the exact public 3.2.1 visitor and strict bounded contract', () => {
  const api = load();
  assert.equal(typeof library.visit, 'function');
  assert.equal(
    api.MAX_WIKI_PUBLICATION_JSON_LENGTH,
    8 * 1024 * 1024 + 64 * 1024,
  );
  assert.equal(api.MAX_WIKI_PUBLICATION_JSON_DEPTH, 8);
  assert.equal(api.MAX_WIKI_PUBLICATION_JSON_NODES, 4096);
  assert.deepEqual(
    api.parseWikiPublicationJson('{"effective":1,"password_required":false}'),
    {
      effective: 1,
      password_required: false,
    },
  );
  assert.equal(api.materializations(), 1);
});

test('literal and escaped duplicate decoded names are refused before materialization', () => {
  const ambiguous = '{"id":"outside","\\u0069d":"page-1"}';
  assert.equal(JSON.parse(ambiguous).id, 'page-1');
  for (const raw of [
    '{"id":"one","id":"two"}',
    ambiguous,
    '{"\\u0069d":"one","id":"two"}',
    '{"":"one","":"two"}',
    '{"__proto__":1,"\\u005f_proto__":2}',
    '{"constructor":1,"constructor":2}',
    '{"🙂":1,"\\ud83d\\ude42":2}',
    '{"中文":1,"\\u4e2d\\u6587":2}',
  ]) {
    assert.equal(rejects(raw).materializations(), 0);
  }
});

test('each nested object has its own decoded-name set', () => {
  for (const raw of [
    '{"outer":{"id":1,"\\u0069d":2}}',
    '[{"id":"one"},{"nested":{"id":1,"id":2}}]',
  ]) {
    assert.equal(rejects(raw).materializations(), 0);
  }
  const raw =
    '{"left":{"id":"one"},"right":{"id":"two"},"rows":[{"id":3},{"id":4}]}';
  assert.deepEqual(load().parseWikiPublicationJson(raw), JSON.parse(raw));
});

test('Chinese supplemental combining quote backslash and newline values round-trip unchanged', () => {
  const value = {
    id: 'page-1',
    space_id: 'space-1',
    parent_id: null,
    publish_name: '中文 🙂 e\u0301 "标题" \\路径\n下一行',
    publish_content: '正文 😀 cafe\u0301 "quoted" \\slash\r\nnext',
    publish_format_type: 'MD',
  };
  const actual = load().parseWikiPublicationJson(JSON.stringify(value));
  assert.deepEqual(actual, value);
  assert.deepEqual(
    Buffer.from(actual.publish_content),
    Buffer.from(value.publish_content),
  );
  assert.deepEqual(
    load().parseWikiPublicationJson(
      JSON.stringify([value, { ...value, id: 'page-2' }]),
    ),
    [value, { ...value, id: 'page-2' }],
  );
  assert.deepEqual(load().parseWikiPublicationJson('{"é":1,"e\\u0301":2}'), {
    é: 1,
    'e\u0301': 2,
  });
});

test('comments trailing commas trailing tokens and parser recovery never produce a value', () => {
  for (const raw of [
    '',
    ' \t\r\n ',
    '// comment\n{}',
    '{}/* comment */',
    '/* open',
    '{"id":1,}',
    '[1,]',
    '{}{}',
    '{} true',
    'true false',
    '{"a" 1}',
    '{"a":}',
    '{"a":1 "b":2}',
    '[1,,2]',
    '{"a":01}',
    '{"a":"\\q"}',
    '{"a":"\\uZZZZ"}',
    '{"a":"unterminated}',
    '{"a":"line\nbreak"}',
    '{"a":undefined}',
    '{"a":NaN}',
    '{"a":Infinity}',
    "{'a':1}",
    '{a:1}',
    '[1',
    '{"a":1',
  ]) {
    assert.throws(() => JSON.parse(raw));
    assert.equal(rejects(raw).materializations(), 0);
  }
});

test('native JSON materialization remains the final syntax authority', () => {
  for (const raw of [
    '{}',
    '[]',
    'null',
    'true',
    'false',
    '0',
    '-0',
    '1.2e-3',
    '1e400',
    '"text"',
    '"\\ud800"',
    ' \t\r\n {"a":1} \r\n',
  ]) {
    assert.deepEqual(load().parseWikiPublicationJson(raw), JSON.parse(raw));
  }
  assert.throws(() => JSON.parse('\ufeff{}'));
  rejects('\ufeff{}');
});

test('prototype-like names are ordinary JSON fields without shared prototype mutation', () => {
  const actual = load().parseWikiPublicationJson(
    '{"__proto__":{"polluted":true},"constructor":"value"}',
  );
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.getPrototypeOf(actual), Object.prototype);
  assert.equal(Object.hasOwn(actual, '__proto__'), true);
  assert.deepEqual(actual.__proto__, { polluted: true });
});

test('the container depth cap stops visitor recursion before native materialization', () => {
  const depth = load().MAX_WIKI_PUBLICATION_JSON_DEPTH;
  const nested = count => '['.repeat(count) + '0' + ']'.repeat(count);
  assert.deepEqual(
    load().parseWikiPublicationJson(nested(depth)),
    JSON.parse(nested(depth)),
  );
  assert.equal(rejects(nested(depth + 1)).materializations(), 0);
  assert.equal(rejects(nested(10000)).materializations(), 0);
  let object = '0';
  for (let index = 0; index < depth + 1; index += 1)
    object = '{"child":' + object + '}';
  assert.equal(rejects(object).materializations(), 0);
});

test('the event budget bounds wide objects and arrays as well as depth', () => {
  const max = load().MAX_WIKI_PUBLICATION_JSON_NODES;
  const within =
    '[' +
    Array(max - 1)
      .fill('0')
      .join(',') +
    ']';
  assert.equal(load().parseWikiPublicationJson(within).length, max - 1);
  const excess = '[' + Array(max).fill('0').join(',') + ']';
  assert.equal(rejects(excess).materializations(), 0);
  const properties = Array.from(
    { length: max },
    (_, index) => `"key${index}":0`,
  ).join(',');
  assert.equal(rejects('{' + properties + '}').materializations(), 0);
});

test('the full raw boundary accepts the original outer-whitespace fixture', () => {
  const max = load().MAX_WIKI_PUBLICATION_JSON_LENGTH;
  assert.deepEqual(
    load().parseWikiPublicationJson('{}' + ' '.repeat(max - 2)),
    {},
  );
});

test('the full raw boundary accepts internal spaces and tabs without semantic changes', () => {
  const api = load();
  const max = api.MAX_WIKI_PUBLICATION_JSON_LENGTH;
  const prefix = '{"id":';
  const suffix = '"page-1"}';
  const remaining = max - prefix.length - suffix.length;
  const raw =
    prefix +
    ' \t'.repeat(Math.floor(remaining / 2)) +
    ' '.repeat(remaining % 2) +
    suffix;
  assert.equal(raw.length, max);
  assert.deepEqual(api.parseWikiPublicationJson(raw), { id: 'page-1' });
  assert.equal(api.materializations(), 1);
});

test('maximum whitespace-only is invalid and oversized input refuses before materialization', () => {
  const max = load().MAX_WIKI_PUBLICATION_JSON_LENGTH;
  assert.equal(rejects(' '.repeat(max)).materializations(), 0);
  assert.equal(rejects(' '.repeat(max + 1)).materializations(), 0);
});

test('a large heavily escaped publication preserves every code unit and UTF8 byte', () => {
  const value = {
    id: 'page-1',
    space_id: 'space-1',
    parent_id: null,
    publish_name: '中文 🙂 e\u0301 "title"',
    publish_content: '段落 "quoted" \\path\n\t😀 e\u0301\n'.repeat(50000),
    publish_format_type: 'MD',
  };
  const raw = JSON.stringify(value);
  assert(
    value.publish_name.length + value.publish_content.length <= 2 * 1024 * 1024,
  );
  assert(raw.length > 1024 * 1024);
  assert(raw.length <= load().MAX_WIKI_PUBLICATION_JSON_LENGTH);
  assert(Buffer.byteLength(raw) <= load().MAX_WIKI_PUBLICATION_JSON_LENGTH);
  const actual = load().parseWikiPublicationJson(raw);
  assert.deepEqual(actual, value);
  assert.deepEqual(
    Buffer.from(actual.publish_content),
    Buffer.from(value.publish_content),
  );
});

test('raw nonstring inputs fail without reflecting their contents', () => {
  for (const raw of [null, undefined, 1, false, [], {}, new String('{}')])
    rejects(raw);
});

after(() => {
  assert.equal(
    fs.readFileSync(`/proc/self/task/${process.pid}/children`, 'utf8').trim(),
    '',
  );
  console.log(
    JSON.stringify({
      dependency: packageMetadata.name,
      version: packageMetadata.version,
      license: packageMetadata.license,
      packageRoot: dirname(packageFile),
      resolution: explicitRoot
        ? 'explicit-private-patched-package-for-tests-only'
        : 'normal-declared-dependency',
      patchHash: 'nzzv73g6inn4fw4bpkbmhojhdu',
      mainBinding: packageRequire.resolve(packageMetadata.main),
      moduleBinding: join(dirname(packageFile), packageMetadata.module),
      scannerPins,
      wholeMaintainedWrapper: true,
      actualPublicVisitor: true,
      nativeMaterializationSpyOnly: true,
    }),
  );
});
