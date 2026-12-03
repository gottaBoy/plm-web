import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { apiPrefix, assertBootstrapRequest, inspectSystemExports,
  observeBootstrap, parserInputLimit, reviewedCommit, rewriteNativeImports,
  allowedSourceRequest, allowedSourceQuery } from '../native-locale-browser-20261202.mjs';

test('preflight pins the reviewed application commit and only exact normal bootstrap routes', () => {
  assert.equal(reviewedCommit, 'c602a27f60268bfd805346b8279ab117a2c37bb6');
  assert.doesNotThrow(() => assertBootstrapRequest('POST', `${apiPrefix}/v7/login`,
    { loginname: 'private-account', password: 'private-password' }));
  for (const pathname of [`${apiPrefix}/appdata`, `${apiPrefix}/uaa/getbydcsystem/ibizplm`]) {
    assert.doesNotThrow(() => assertBootstrapRequest('GET', pathname));
  }
  for (const [method, pathname, body] of [
    ['POST', `${apiPrefix}/customers/save`, {}],
    ['GET', `${apiPrefix}/appdata?srforgid=forged`],
    ['GET', `${apiPrefix}/appdata/../appdata`],
    ['GET', `${apiPrefix}/uaa/getbydcsystem/another-system`],
    ['DELETE', `${apiPrefix}/appdata`],
    ['GET', '/ibizutil/download/file'],
    ['POST', `${apiPrefix}/v7/login`, { loginname: 'a', password: 'b', orgid: 'forged' }],
    ['GET', `${apiPrefix}/appdata`, {}],
  ]) assert.throws(() => assertBootstrapRequest(method, pathname, body));
});

test('SystemJS export inspection preserves exact static names and ignores shadowed callback names', () => {
  const source = `System.register(["vue"], function (publish) {
    var dep;
    publish("early", 1);
    return {
      setters: [function (value) { dep = value; publish({ reexport: value.reexport }); }],
      execute: function () {
        publish({ runApp: function () {}, default: dep });
        function unrelated(publish) { publish("falseExport", "user data"); }
        const ignored = publish => publish({ anotherFalseExport: true });
      }
    };
  });`;
  assert.deepEqual(inspectSystemExports(source), ['default', 'early', 'reexport', 'runApp']);
  assert.deepEqual(inspectSystemExports('const userContent = "publish runApp";'), []);
  assert.throws(() => inspectSystemExports('System.register([], function('));
  assert.throws(() => inspectSystemExports(' '.repeat(parserInputLimit + 1)),
    /bounded parser input/);
});

const credential = {
  username: 'contract-user', password: 'contract-secret', organizationId: 'native-org',
  userId: 'native-user', personId: 'native-person',
};

function bootstrapFixture({ choices, context, loginStatus = 200, appdataStatus = 200 } = {}) {
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url, options });
    const step = calls.length;
    const data = step === 1 ? { token: 'contract-token' }
      : step === 2 ? choices ?? [{ systemid: 'ibizplm', orgid: 'native-org' }]
        : { context: context ?? { srforgid: 'native-org', srfuserid: 'native-user',
          srfpersonid: 'native-person' } };
    const status = step === 1 ? loginStatus : step === 3 ? appdataStatus : 200;
    return new Response(JSON.stringify(data), { status });
  };
  return { calls, request };
}

test('normal bootstrap preflight derives organization only from the native selection response', async () => {
  const fixture = bootstrapFixture();
  const report = await observeBootstrap(credential, fixture.request);
  assert.equal(report.status, 'OBSERVED_NATIVE_BOOTSTRAP_PREREQUISITES');
  assert.equal(report.normalUiLogin, false);
  assert.equal(report.nativeIdentityMatches, true);
  assert.equal(report.tokenPersisted, false);
  assert.equal(fixture.calls.length, 3);
  assert.equal(fixture.calls[0].options.headers.srforgid, undefined);
  assert.equal(fixture.calls[1].options.headers.srforgid, undefined);
  assert.equal(fixture.calls[2].options.headers.srforgid, 'native-org');
  assert.equal(fixture.calls[2].options.headers.srfuserid, undefined);
  assert.equal(fixture.calls[2].options.headers.srfpersonid, undefined);
  assert.equal(fixture.calls[2].options.redirect, 'error');
  assert.equal(JSON.stringify(report).includes('contract-token'), false);
  assert.equal(JSON.stringify(report).includes('contract-secret'), false);
});

test('empty, mismatched or failed native bootstrap stops without identity fallback or business calls', async () => {
  for (const options of [
    { choices: [] },
    { choices: [{ systemid: 'ibizplm', orgid: 'foreign-org' }] },
    { context: {} },
    { context: { srforgid: 'native-org', srfuserid: 'foreign-user', srfpersonid: 'native-person' } },
    { loginStatus: 401 },
    { appdataStatus: 403 },
  ]) {
    const fixture = bootstrapFixture(options);
    const report = await observeBootstrap(credential, fixture.request);
    assert.equal(report.status, 'BLOCKED_NATIVE_BOOTSTRAP');
    assert.equal(report.nativeIdentityMatches, undefined);
    assert.ok(fixture.calls.length <= 3);
    assert.equal(report.normalUiLogin, false);
    assert.equal(report.tokenPersisted, false);
  }
});

test('source compatibility imports use actual namespaces and reject missing native exports', async () => {
  const nativeFunction = () => 'native';
  const namespace = { nativeFunction, default: { native: true } };
  const rewritten = await rewriteNativeImports(`
import nativeDefault, { nativeFunction as alias } from 'native-runtime';
import * as nativeNamespace from 'native-runtime';
const lazy = await import('native-runtime');
globalThis.result = [nativeDefault, alias, nativeNamespace, lazy];`,
  new Set(['native-runtime']));
  const context = { System: { import: async name => {
    assert.equal(name, 'native-runtime');
    return namespace;
  } } };
  await vm.runInNewContext(`(async () => { ${rewritten} })()`, context);
  assert.equal(context.result[0], namespace.default);
  assert.equal(context.result[1], nativeFunction);
  assert.equal(context.result[2], namespace);
  assert.equal(context.result[3], namespace);
  const missing = await rewriteNativeImports("import { invented } from 'native-runtime';",
    new Set(['native-runtime']));
  await assert.rejects(vm.runInNewContext(`(async () => { ${missing} })()`, context),
    /missing export invented/);
});

test('only explicitly reviewed fetches can cross the source server boundary', () => {
  const reads = [{ method: 'POST', pathname: `${apiPrefix}/products/owned/customers/fetch_normal` },
    { method: 'POST', pathname: `${apiPrefix}/customers/save` }];
  assert.equal(allowedSourceRequest('POST', reads[0].pathname, { page: 0, size: 20 }, reads), true);
  for (const [method, pathname, body] of [
    ['POST', `${apiPrefix}/customers/save`, {}],
    ['POST', `${apiPrefix}/products/foreign/customers/fetch_normal`, {}],
    ['GET', `${apiPrefix}/customers/fetch_normal`],
    ['POST', `${apiPrefix}/products/owned/customers/fetch_normal`, []],
    ['POST', `${apiPrefix}/products/owned/../customers/fetch_normal`, {}],
  ]) assert.equal(allowedSourceRequest(method, pathname, body, reads), false);
});

test('dictionary queries retain the exact reviewed native product scope and fixed size', () => {
  const pathname = `${apiPrefix}/dictionaries/codelist/SysOperator`;
  const search = `?product=${'a'.repeat(32)}&size=10000`;
  const reviewed = [{ method: 'GET', pathname, search }];
  assert.equal(allowedSourceQuery('GET', pathname, search, reviewed), true);
  assert.equal(allowedSourceQuery('POST', pathname, search, reviewed), false);
  assert.equal(allowedSourceQuery('GET', pathname, `${search}&srforgid=forged`, reviewed), false);
  assert.equal(allowedSourceQuery('GET', pathname, search.replace('10000', '10001'), reviewed), false);
  assert.equal(allowedSourceQuery('GET', pathname, search, []), false);
});
