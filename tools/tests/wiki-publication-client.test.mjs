import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const repositoryRequire = createRequire(new URL('../../package.json', import.meta.url));
const explicitRoot = process.env.WIKI_PUBLICATION_JSONC_ROOT;
if (explicitRoot) assert(isAbsolute(explicitRoot));
const packageFile = explicitRoot
  ? join(fs.realpathSync(explicitRoot), 'package.json')
  : repositoryRequire.resolve('jsonc-parser/package.json');
const packageMetadata = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
assert.equal(packageMetadata.name, 'jsonc-parser');
assert.equal(packageMetadata.version, '3.2.1');
for (const [relative, expected] of [
  ['lib/umd/impl/scanner.js', '1532ee2eda528d0d08742a8cd841cebcb2d9286b0a842cde4d68e633d5d77726'],
  ['lib/esm/impl/scanner.js', '65c28ee5c3b051940a7dad840e645060cbd7a61b42a560600ddc8977470add3e'],
]) {
  assert.equal(createHash('sha256').update(
    fs.readFileSync(join(dirname(packageFile), relative)),
  ).digest('hex'), expected, 'The declared local scanner patch must be applied');
}
const library = createRequire(packageFile)(packageMetadata.main);
const parserSource = fs.readFileSync(
  new URL('../../src/share/wiki-publication-json.ts', import.meta.url), 'utf8',
);
const parserCompiled = ts.transpileModule(parserSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  reportDiagnostics: true,
});
assert.equal(parserCompiled.diagnostics?.length, 0);
const parserExports = {};
vm.runInNewContext(parserCompiled.outputText, {
  exports: parserExports,
  require(name) {
    assert.equal(name, 'jsonc-parser');
    return library;
  },
}, { filename: 'wiki-publication-json.js' });

const source = fs.readFileSync(
  new URL('../../src/share/wiki-publication-client.ts', import.meta.url),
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
const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
};
const token = 'YWJj.ZGVm';
const grant = () => ({ capability: token, expires_in: 600 });
const page = (changes = {}) => ({
  id: 'page-1',
  space_id: 'space-1',
  parent_id: null,
  publish_name: '发布 🙂 e\u0301 "标题" \\路径\n下一行',
  publish_content: '正文 🙂 e\u0301 "引号" \\路径\n下一行',
  publish_format_type: 'MD',
  ...changes,
});
const json = (value, options = {}) =>
  new Response(JSON.stringify(value), { headers, ...options });
const plain = value => JSON.parse(JSON.stringify(value));
const rejection = code => error =>
  error.code === code && error.message === code;
function deferred() {
  let resolve;
  const promise = new Promise(done => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(initial = []) {
  const state = { clock: 0 };
  const pending = [...initial];
  const calls = [];
  const timers = new Set();
  const exports = {};
  const send = async (url, init) => {
    calls.push({ url, init });
    assert.ok(pending.length, 'unexpected request');
    const next = pending.shift();
    const value = typeof next === 'function' ? await next(url, init) : next;
    return value instanceof Response ? value : json(value);
  };
  vm.runInNewContext(
    compiled.outputText,
    {
      exports,
      require(name) {
        assert.equal(name, './wiki-publication-json');
        return parserExports;
      },
      URL,
      TextEncoder,
      TextDecoder,
      AbortController,
      setTimeout(callback, milliseconds) {
        assert.equal(milliseconds, 10000);
        const timer = { callback };
        timers.add(timer);
        return timer;
      },
      clearTimeout(timer) {
        timers.delete(timer);
      },
      performance: { now: () => state.clock },
      location: { origin: 'http://localhost:18080' },
      fetch: send,
    },
    { filename: 'wiki-publication-client.js' },
  );
  const options = {
    servicePath: '/api/ibizplm/wiki_public',
    kind: 'space',
    shareId: 'space-1',
  };
  const client = exports.createWikiPublicationClient(options);
  return { client, exports, pending, calls, options, state, timers };
}

test('the dedicated four-method protocol preserves Unicode and sends no login identity or credentials', async () => {
  const h = setup([
    { effective: 1, password_required: true },
    grant(),
    page(),
    [page()],
  ]);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(plain(await h.client.check()), {
    effective: 1,
    passwordRequired: true,
  });
  const password = '口令 🙂 e\u0301 " \\ \n';
  const admitted = await h.client.admit(password);
  assert.deepEqual(plain(admitted), { expiresIn: 600 });
  assert.equal('capability' in admitted, false);
  const actual = await h.client.getPage('page-1');
  assert.deepEqual(plain(actual), page());
  assert.ok(Object.isFrozen(actual));
  assert.deepEqual(
    plain(await h.client.search({ q: '发布', page: 0, size: 5 })),
    [page()],
  );
  assert.deepEqual(
    h.calls.map(call => call.url),
    [
      'http://localhost:18080/api/ibizplm/wiki_public/shares/space/space-1/check',
      'http://localhost:18080/api/ibizplm/wiki_public/shares/space/space-1/admit',
      'http://localhost:18080/api/ibizplm/wiki_public/shares/space/space-1/pages/page-1',
      'http://localhost:18080/api/ibizplm/wiki_public/shares/space/space-1/pages/search',
    ],
  );
  assert.deepEqual(
    h.calls.map(call => call.init.method),
    ['GET', 'POST', 'GET', 'POST'],
  );
  assert.deepEqual(JSON.parse(h.calls[1].init.body), { password });
  assert.deepEqual(JSON.parse(h.calls[3].init.body), {
    q: '发布',
    page: 0,
    size: 5,
  });
  for (const { init } of h.calls) {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.mode, 'same-origin');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.headers.Authorization, undefined);
    assert.equal(init.headers['X-Person-Id'], undefined);
  }
  assert.equal(h.calls[0].init.headers['X-Wiki-Share-Capability'], undefined);
  assert.equal(h.calls[1].init.headers['X-Wiki-Share-Capability'], undefined);
  assert.equal(h.calls[2].init.headers['X-Wiki-Share-Capability'], token);
  assert.equal(h.calls[3].init.headers['X-Wiki-Share-Capability'], token);
  assert.equal(h.timers.size, 0);
});

test('configuration rejects common APIs, redirects, queries, traversal and malformed native identities before fetch', () => {
  const h = setup();
  for (const servicePath of [
    '/api/ibizplm__plmweb',
    '//elsewhere/wiki_public',
    'https://elsewhere/wiki_public',
    '/api/../wiki_public',
    '/api/%77iki_public',
    '/wiki_public?x=1',
    '/wiki_public#x',
    '/wiki_public/shares',
    '/wiki_public\n',
  ]) {
    assert.throws(
      () =>
        h.exports.createWikiPublicationClient({ ...h.options, servicePath }),
      rejection('invalid-request'),
    );
  }
  for (const shareId of [
    '',
    '../other',
    'id/other',
    'id?x',
    '中文',
    'x'.repeat(129),
    'id\n',
  ]) {
    assert.throws(
      () => h.exports.createWikiPublicationClient({ ...h.options, shareId }),
      rejection('invalid-request'),
    );
  }
  assert.throws(
    () =>
      h.exports.createWikiPublicationClient({ ...h.options, kind: 'anything' }),
    rejection('invalid-request'),
  );
  assert.equal(h.calls.length, 0);
});

test('a passwordless share uses explicit empty admission; an existing human login never substitutes for capability', async () => {
  const h = setup([grant()]);
  await assert.rejects(h.client.getPage('page-1'), rejection('expired'));
  await assert.rejects(h.client.search(), rejection('expired'));
  assert.equal(h.calls.length, 0);
  const admitted = await h.client.admit();
  assert.deepEqual(JSON.parse(h.calls[0].init.body), {});
  assert.deepEqual(Object.keys(admitted), ['expiresIn']);
  assert.ok(Object.isFrozen(admitted));
  assert.equal(JSON.stringify(h.client).includes(token), false);
});

test('only the closed published DTO is accepted; draft, password and unrelated fields invalidate the session', async () => {
  for (const change of [
    { content: 'private draft' },
    { access_password: 'private' },
    { attachments: [] },
    { publish_content: null },
    { publish_format_type: null },
    { publish_format_type: 'html' },
    { id: '../other' },
    { parent_id: 'bad/id' },
    { id: 'page-2' },
    { space_id: 'space-2' },
  ]) {
    const h = setup([grant(), page(change)]);
    await h.client.admit();
    await assert.rejects(
      h.client.getPage('page-1'),
      rejection('invalid-response'),
    );
    await assert.rejects(h.client.getPage('page-1'), rejection('expired'));
    assert.equal(h.calls.length, 2);
  }
});

test('raw duplicate protocol members including escaped identities are refused before a grant or publication survives', async () => {
  const duplicate = (value, rawKey, first) =>
    `{${rawKey}:${JSON.stringify(first)},${JSON.stringify(value).slice(1)}`;
  const cases = [
    ['check', duplicate({ effective: 1, password_required: false }, '"effective"', 0)],
    ['check', duplicate({ effective: 1, password_required: false }, String.raw`"\u0070assword_required"`, true)],
    ['admit', duplicate(grant(), String.raw`"\u0063apability"`, 'foreign.token')],
    ['admit', duplicate(grant(), '"expires_in"', 1)],
    ['getPage', duplicate(page(), '"id"', 'outside-page')],
    ['getPage', duplicate(page(), String.raw`"\u0069d"`, 'outside-page')],
    ['getPage', duplicate(page(), String.raw`"\u0073pace_id"`, 'outside-space')],
    ['getPage', duplicate(page(), '"publish_content"', 'private draft')],
    ['search', `[${duplicate(page(), String.raw`"\u0069d"`, 'outside-page')}]`],
  ];
  for (const [method, raw] of cases) {
    // Native JSON.parse accepts these bytes and silently chooses the last key.
    assert.doesNotThrow(() => JSON.parse(raw));
    const h = setup(method === 'admit'
      ? [new Response(raw, { headers })]
      : [grant(), new Response(raw, { headers })]);
    if (method !== 'admit') await h.client.admit();
    const request = method === 'getPage'
      ? h.client.getPage('page-1')
      : h.client[method]();
    await assert.rejects(request, rejection('invalid-response'), method);
    await assert.rejects(h.client.getPage('page-1'), rejection('expired'));
    assert.equal(h.timers.size, 0);
    assert.equal(h.calls.length, method === 'admit' ? 1 : 2);
  }
});

test('unique escaped wire names and Unicode values still pass the real client and parser', async () => {
  const raw = JSON.stringify(page()).replace('"id":', String.raw`"\u0069d":`);
  const h = setup([grant(), new Response(raw, { headers }), [page(), page({ id: 'page-2' })]]);
  await h.client.admit();
  assert.deepEqual(plain(await h.client.getPage('page-1')), page());
  assert.deepEqual(plain(await h.client.search({ size: 2 })), [page(), page({ id: 'page-2' })]);
  assert.equal(h.timers.size, 0);
});

test('share configuration is detached from caller mutation and cannot weaken space response binding', async () => {
  const h = setup([grant(), page({ space_id: 'other-space' })]);
  h.options.kind = 'page';
  h.options.shareId = 'other-space';
  h.options.servicePath = '/api/common';
  await h.client.admit();
  await assert.rejects(
    h.client.getPage('page-1'),
    rejection('invalid-response'),
  );
  assert.ok(h.calls.every(call => call.url.includes('/shares/space/space-1/')));
});

test('search validates pagination, query limits and exact response scope without accepting empty wrappers', async () => {
  const h = setup([grant()]);
  await h.client.admit();
  for (const input of [
    { page: -1 },
    { page: 26 },
    { page: 0.5 },
    { size: 0 },
    { size: 51 },
    { q: null },
    { q: 'x'.repeat(201) },
    { q: '', draft: true },
    null,
    [],
  ])
    await assert.rejects(h.client.search(input), rejection('invalid-request'));
  assert.equal(h.calls.length, 1);
  for (const [result, size] of [
    [{ data: [] }, 20],
    [[page(), page()], 2],
    [[page(), page({ id: 'page-2', space_id: 'space-2' })], 2],
    [[page(), page({ id: 'page-2' })], 1],
  ]) {
    const candidate = setup([grant(), result]);
    await candidate.client.admit();
    await assert.rejects(
      candidate.client.search({ size }),
      rejection('invalid-response'),
    );
    await assert.rejects(candidate.client.search(), rejection('expired'));
  }
  const empty = setup([grant(), []]);
  await empty.client.admit();
  const rows = await empty.client.search();
  assert.deepEqual(plain(rows), []);
  assert.ok(Object.isFrozen(rows));
});

test('expiry is measured from request start, including admission delay and in-flight page delay', async () => {
  const h = setup();
  h.pending.push(() => {
    h.state.clock = 4000;
    return { capability: token, expires_in: 10 };
  });
  assert.deepEqual(plain(await h.client.admit()), { expiresIn: 6 });
  h.pending.push(() => {
    h.state.clock = 10000;
    return page();
  });
  await assert.rejects(h.client.getPage('page-1'), rejection('expired'));
  assert.equal(h.calls.length, 2);
  const delayed = setup();
  delayed.pending.push(() => {
    delayed.state.clock = 1000;
    return { capability: token, expires_in: 1 };
  });
  await assert.rejects(delayed.client.admit(), rejection('expired'));
  await assert.rejects(delayed.client.search(), rejection('expired'));
});

test('refusal or transport failure clears a prior grant with no automatic retry or common API fallback', async () => {
  for (const reply of [
    new Response('private error details', { status: 403 }),
    () => {
      throw new Error('password=private capability=private');
    },
    new Response(null, { status: 204 }),
  ]) {
    const h = setup([grant(), reply]);
    await h.client.admit();
    await assert.rejects(h.client.getPage('page-1'), error => {
      assert.ok(['denied', 'network', 'invalid-response'].includes(error.code));
      assert.ok(!error.message.includes('private'));
      return true;
    });
    await assert.rejects(h.client.getPage('page-1'), rejection('expired'));
    assert.equal(h.calls.length, 2);
  }
});

test('denial cancels other pending reads and a late successful response cannot survive re-admission', async () => {
  const late = deferred();
  const h = setup([
    grant(),
    () => late.promise,
    new Response('denied', { status: 403 }),
    grant(),
  ]);
  await h.client.admit();
  const read = h.client.getPage('page-1');
  await assert.rejects(h.client.search(), rejection('denied'));
  assert.equal(h.calls[1].init.signal.aborted, true);
  await h.client.admit();
  late.resolve(json(page()));
  await assert.rejects(read, rejection('cancelled'));
  assert.equal(h.calls.length, 4);
});

test('the latest admission wins even when an old fetch ignores abort', async () => {
  const late = deferred();
  const h = setup([
    () => late.promise,
    { capability: 'bmV3.dG9rZW4', expires_in: 600 },
    page(),
  ]);
  const original = h.client.admit('old');
  await h.client.admit('new');
  late.resolve(json(grant()));
  await assert.rejects(original, rejection('cancelled'));
  await h.client.getPage('page-1');
  assert.equal(
    h.calls[2].init.headers['X-Wiki-Share-Capability'],
    'bmV3.dG9rZW4',
  );
  assert.equal(h.calls[0].init.signal.aborted, true);
});

for (const variant of ['denied', 'invalid-media']) {
  test(`superseded response cleanup preserves the latest grant: ${variant}`, async () => {
    const cancellationStarted = deferred();
    const finishCancellation = deferred();
    const response = new Response(
      new ReadableStream({
        cancel() {
          cancellationStarted.resolve();
          return finishCancellation.promise;
        },
      }),
      variant === 'denied'
        ? { status: 403 }
        : { headers: { ...headers, 'Content-Type': 'text/html' } },
    );
    const h = setup([grant(), response, grant(), page()]);
    await h.client.admit();
    const oldRead = h.client.getPage('page-1').then(
      () => 'success',
      error => error.code,
    );
    await cancellationStarted.promise;
    await h.client.admit('latest');
    finishCancellation.resolve();
    const oldOutcome = await oldRead;
    assert.ok(['cancelled', 'denied', 'invalid-response'].includes(oldOutcome));
    assert.deepEqual(plain(await h.client.getPage('page-1')), page());
    assert.equal(h.calls.length, 4);
    assert.equal(h.timers.size, 0);
  });
}

test('public method handoffs preserve the latest admission across microtask schedules', async () => {
  for (const method of ['getPage', 'search', 'check', 'admit']) {
    for (let offset = 0; offset < 33; offset += 1) {
      const oldReply =
        method === 'getPage'
          ? page()
          : method === 'search'
          ? [page()]
          : method === 'check'
          ? { effective: 1, password_required: false, private: 'refuse' }
          : { ...grant(), expires_in: 601 };
      const h = setup([grant(), oldReply, grant(), page()]);
      await h.client.admit();
      const oldRequest =
        method === 'getPage'
          ? h.client.getPage('page-1')
          : method === 'search'
          ? h.client.search()
          : method === 'check'
          ? h.client.check()
          : h.client.admit('old');
      const oldOutcome = oldRequest.then(
        () => 'success',
        error => error.code,
      );
      const latestOutcome = (async () => {
        for (let turn = 0; turn < offset; turn += 1) await Promise.resolve();
        return h.client.admit('latest').then(
          () => 'success',
          error => error.code,
        );
      })();
      const [old, latest] = await Promise.all([oldOutcome, latestOutcome]);
      assert.equal(latest, 'success', `${method}, microtask offset ${offset}`);
      assert.ok(
        ['success', 'cancelled', 'invalid-response'].includes(old),
        `${method}, microtask offset ${offset}: ${old}`,
      );
      assert.deepEqual(plain(await h.client.getPage('page-1')), page());
      assert.equal(h.calls.length, 4);
      assert.equal(h.timers.size, 0);
    }
  }
});

test('malformed, extra-field and oversized capability replies cannot establish a session', async () => {
  for (const response of [
    { ...grant(), password: 'private' },
    { ...grant(), expires_in: 601 },
    { ...grant(), expires_in: 0 },
    { ...grant(), expires_in: '600' },
    { ...grant(), capability: 'bad\nheader' },
    { ...grant(), capability: 'a.b.c' },
    { ...grant(), capability: `${'a'.repeat(1024)}.b` },
    { ...grant(), capability: `${token}\n` },
  ]) {
    const h = setup([response]);
    await assert.rejects(h.client.admit(), rejection('invalid-response'));
    await assert.rejects(h.client.getPage('page-1'), rejection('expired'));
  }
});

test('unexpected media/cache headers, invalid UTF-8 and oversized actual bodies are refused and cancelled', async () => {
  let cancelled = false;
  let pulls = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulls += 1;
      controller.enqueue(new Uint8Array(1024 * 1024));
    },
    cancel() {
      cancelled = true;
    },
  });
  for (const response of [
    json(page(), { headers: { ...headers, 'Content-Type': 'text/html' } }),
    json(page(), { headers: { ...headers, 'Cache-Control': 'private' } }),
    json(page(), { headers: { ...headers, 'Content-Length': '9000000' } }),
    new Response(new Uint8Array([0xc3, 0x28]), { headers }),
    new Response(stream, { headers }),
  ]) {
    const h = setup([grant(), response]);
    await h.client.admit();
    await assert.rejects(
      h.client.getPage('page-1'),
      rejection('invalid-response'),
    );
    await assert.rejects(h.client.getPage('page-1'), rejection('expired'));
  }
  assert.equal(cancelled, true);
  assert.ok(pulls <= 10);
});

test('a schema-invalid check response also clears any earlier capability', async () => {
  const h = setup([
    grant(),
    { effective: 1, password_required: false, access_password: 'private' },
  ]);
  await h.client.admit();
  await assert.rejects(h.client.check(), rejection('invalid-response'));
  await assert.rejects(h.client.getPage('page-1'), rejection('expired'));
});

test('closing a client cancels in-flight work and prevents later publication or token reuse', async () => {
  const late = deferred();
  const h = setup([grant(), () => late.promise]);
  await h.client.admit();
  const read = h.client.getPage('page-1');
  h.client.close();
  late.resolve(json(page()));
  await assert.rejects(read, rejection('closed'));
  await assert.rejects(h.client.admit(), rejection('closed'));
  await assert.rejects(h.client.check(), rejection('closed'));
  await assert.rejects(h.client.getPage('page-1'), rejection('closed'));
  assert.equal(h.calls.length, 2);
});

test('caller cancellation is honored even if fetch returns a late response', async () => {
  const late = deferred();
  const h = setup([grant(), () => late.promise, page()]);
  await h.client.admit();
  const controller = new AbortController();
  const read = h.client.getPage('page-1', controller.signal);
  controller.abort();
  late.resolve(json(page()));
  await assert.rejects(read, rejection('cancelled'));
  await h.client.getPage('page-1');
  assert.equal(h.calls[1].init.signal.aborted, true);
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  await assert.rejects(
    h.client.check(alreadyAborted.signal),
    rejection('cancelled'),
  );
  assert.equal(h.calls.length, 3);
});

test('the ten-second timer aborts a request without retaining timers or retrying', async () => {
  const late = deferred();
  const h = setup([grant(), () => late.promise]);
  await h.client.admit();
  const read = h.client.getPage('page-1');
  assert.equal(h.timers.size, 1);
  [...h.timers][0].callback();
  assert.equal(h.calls[1].init.signal.aborted, true);
  late.resolve(json(page()));
  await assert.rejects(read, rejection('cancelled'));
  assert.equal(h.timers.size, 0);
  assert.equal(h.calls.length, 2);
});

test('publication character limits apply to both individual pages and the complete search result', async () => {
  const long = 'x'.repeat(2 * 1024 * 1024);
  const one = setup([grant(), page({ publish_content: long })]);
  await one.client.admit();
  await assert.rejects(
    one.client.getPage('page-1'),
    rejection('invalid-response'),
  );
  const half = 'x'.repeat(1024 * 1024);
  const many = setup([
    grant(),
    [
      page({ publish_content: half }),
      page({ id: 'page-2', publish_content: half }),
    ],
  ]);
  await many.client.admit();
  await assert.rejects(many.client.search(), rejection('invalid-response'));
});

test('all failure codes have Chinese and English user messages without reflecting transport details', () => {
  const h = setup();
  for (const code of [
    'invalid-request',
    'invalid-response',
    'denied',
    'expired',
    'network',
    'cancelled',
    'closed',
  ]) {
    const error = new h.exports.WikiPublicationError(code);
    const zh = h.exports.wikiPublicationErrorMessage(error, 'zh-CN');
    const en = h.exports.wikiPublicationErrorMessage(error, 'en-US');
    assert.ok(/[\u4e00-\u9fff]/.test(zh));
    assert.ok(/^[\x20-\x7e]+$/.test(en));
    assert.notEqual(en, zh);
  }
  assert.equal(
    h.exports.wikiPublicationErrorMessage(new Error('secret'), 'en'),
    'The connection failed. Please try again.',
  );
  const invalid = new h.exports.WikiPublicationError('unrecognized');
  assert.equal(
    h.exports.wikiPublicationErrorMessage(invalid, 'en'),
    'The connection failed. Please try again.',
  );
});
