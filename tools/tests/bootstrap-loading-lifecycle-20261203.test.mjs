import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const read = relative => fs.readFileSync(new URL(relative, root), 'utf8');
const main = read('src/main.ts');
const helper = read('src/runtime/bootstrap-loading-lifecycle.ts');
const compiled = (source, filename) => {
  const output = ts.transpileModule(source, {
    fileName: filename,
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      esModuleInterop: true },
  });
  assert.deepEqual(output.diagnostics ?? [], []);
  return output.outputText;
};
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = () => new Promise(resolve => setImmediate(resolve));

function harness({ startup, navigation, render, missingRouter = false, runtimeUtil, system } = {}) {
  const calls = [];
  const app = { config: { globalProperties: missingRouter ? {} : {
    $router: { isReady() { calls.push('router-ready'); return navigation?.promise; } },
  } } };
  const util = runtimeUtil || { hiddenAppLoading() { calls.push('hidden'); } };
  const exports = {};
  vm.runInNewContext(compiled(helper, 'bootstrap-loading-lifecycle.ts'), {
    exports,
    require(name) {
      assert.equal(name, 'vue');
      return { nextTick() { calls.push('render-tick'); return render?.promise; } };
    },
    ibiz: { util },
  });
  const execute = source => {
    const tree = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true);
    const declaration = tree.statements.find(node => ts.isFunctionDeclaration(node) &&
      node.name?.text === 'bootstrap');
    assert.ok(declaration);
    return vm.runInNewContext(compiled(`${declaration.getText(tree)}\nbootstrap();`, 'main.ts'), {
      Vue: {}, VueRouter: {}, VueTextFormat: {}, gridLayout: {}, ComponentsRegister: {},
      UserRegister: {}, StaticAuthGuard: class {}, userRoutes: [],
      System: system,
      createBootstrapLoadingLifecycle: exports.createBootstrapLoadingLifecycle,
      async runApp(plugins) {
        calls.push('startup');
        for (const plugin of plugins) plugin.install?.(app);
        if (startup) await startup.promise;
        calls.push('mounted');
      },
    });
  };
  return { calls, exports, execute, util, app };
}

test('the real bootstrap releases only after startup, initial navigation and render settle', async () => {
  const startup = deferred();
  const navigation = deferred();
  const render = deferred();
  const context = harness({ startup, navigation, render });
  const result = context.execute(main);
  assert.deepEqual(context.calls, ['startup']);
  startup.resolve();
  await flush();
  assert.deepEqual(context.calls, ['startup', 'mounted', 'router-ready']);
  navigation.resolve();
  await flush();
  assert.deepEqual(context.calls, ['startup', 'mounted', 'router-ready', 'render-tick']);
  render.resolve();
  await result;
  assert.deepEqual(context.calls, ['startup', 'mounted', 'router-ready', 'render-tick', 'hidden']);
});

test('startup, initial-route and render failures stay visible and propagate the original error', async () => {
  for (const stage of ['startup', 'navigation', 'render']) {
    const pending = deferred();
    const context = harness({ [stage]: pending });
    const expected = new Error(`${stage} failed`);
    const result = context.execute(main);
    const rejected = assert.rejects(result, error => error === expected);
    await flush();
    pending.reject(expected);
    await rejected;
    assert.equal(context.calls.includes('hidden'), false, stage);
  }
});

test('SystemJS resolution failure remains a bootstrap failure before startup or cover release', async () => {
  const expected = new Error('SystemJS resolution failed');
  const context = harness({ system: { resolve: () => Promise.reject(expected),
    set() { throw new Error('Must not register an unresolved module'); } } });
  await assert.rejects(context.execute(main), error => error === expected);
  assert.deepEqual(context.calls, []);
});

test('a missing native router fails explicitly without hiding the cover', async () => {
  const context = harness({ missingRouter: true });
  await assert.rejects(context.execute(main), /did not install its router/);
  assert.deepEqual(context.calls, ['startup', 'mounted']);
});

test('the completion uses the loaded runtime hide operation instead of DOM or controller patches', async () => {
  const context = harness();
  const original = context.util.hiddenAppLoading;
  await context.execute(main);
  assert.equal(context.util.hiddenAppLoading, original);
  assert.doesNotMatch(helper, /document|querySelector|style\.|setTimeout|MutationObserver|\.finally\s*\(/);
  assert.doesNotMatch(helper, /controller|store|appData|orgData/);
  assert.match(main, /await runApp\([\s\S]*loadingLifecycle\.plugin[\s\S]*await loadingLifecycle\.ready\(\)/);
});

test('the delivered HTML retains a blocking initial cover and the original application entry', () => {
  const html = read('index.html');
  assert.match(html, /id="app-loading-x" class="app-loading-x"/);
  assert.match(html, /type="module" src="\/src\/main\.ts"/);
  assert.doesNotMatch(html, /app-loading-x[^>]*(?:hidden|display:\s*none)/);
});

test('the exact loaded SystemJS hide method releases the cover only after successful readiness', async () => {
  const source = read('node_modules/@ibiz-template/runtime/dist/index.system.min.js');
  const start = source.indexOf('hiddenAppLoading(){');
  assert.ok(start > 0);
  const end = source.indexOf('setBrowserTitle(', start);
  assert.ok(end > start && end - start < 1024);
  const timers = [];
  const cover = { style: { display: 'block' } };
  const runtimeUtil = vm.runInNewContext(
    `new (class LoadedGlobalUtil { ${source.slice(start, end)} })()`, {
      document: { getElementById(id) { assert.equal(id, 'app-loading-x'); return cover; } },
      setTimeout(callback, delay) { timers.push({ callback, delay }); },
    });
  const navigation = deferred();
  const context = harness({ navigation, runtimeUtil });
  const result = context.execute(main);
  await flush();
  assert.equal(cover.style.display, 'block');
  assert.equal(timers.length, 0);
  navigation.resolve();
  await result;
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 300);
  assert.equal(cover.style.display, 'block');
  timers[0].callback();
  assert.equal(cover.style.display, 'none');
});

test('later overlay apps cannot replace the captured mounted application router', async () => {
  const context = harness();
  const lifecycle = context.exports.createBootstrapLoadingLifecycle();
  lifecycle.plugin.install(context.app);
  lifecycle.plugin.install({ config: { globalProperties: {} } });
  await lifecycle.ready();
  assert.deepEqual(context.calls, ['router-ready', 'render-tick', 'hidden']);
});
