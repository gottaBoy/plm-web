import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import cpy from 'cpy';
import ts from 'typescript';
import { treeInventory } from '../plm-candidate-host.mjs';

const file = new URL('../../vite-plugins/ibiz-vite-plugin.ts', import.meta.url);
const require = createRequire(file);
const source = ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    esModuleInterop: true,
  },
}).outputText;
function loadPlugin() {
  const sandbox = {
    exports: {},
    __dirname: path.dirname(file.pathname),
    require(name) {
      if (name === 'cpy') return cpy;
      if (name === './local-documentation')
        return { localDocumentationPlugin: () => ({}) };
      return require(name);
    },
    console,
  };
  vm.runInNewContext(source, sandbox, { filename: file.pathname });
  return sandbox.exports.default()[0];
}

test('build asset publisher rejects an unresolved output before any copying', async () => {
  await assert.rejects(
    loadPlugin().closeBundle(),
    /Build output must be resolved/,
  );
});

for (const relative of [false, true]) {
  test(`actual build hook publishes only the configured ${
    relative ? 'relative' : 'absolute'
  } outDir`, async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'plm-build-output-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const project = path.join(root, 'project');
    const live = path.join(project, 'dist');
    const output = path.join(root, 'candidate');
    for (const directory of [live, output]) {
      await mkdir(path.join(directory, 'extras/json'), { recursive: true });
      await mkdir(path.join(directory, 'environments'));
      await writeFile(
        path.join(directory, 'index.html'),
        '<script type="module" src="./static/js/index-a.js"></script><script nomodule src="./legacy.js"></script>',
      );
      await writeFile(
        path.join(directory, 'extras/json/system-import.json'),
        '{"imports":{},"styles":{}}',
      );
      await writeFile(
        path.join(directory, 'environments/environment.js'),
        "window.Environment={dev: true, logLevel: 'TRACE'};",
      );
    }
    const before = await treeInventory(live);
    for (const name of [
      'core',
      'runtime',
      'model-helper',
      'vue3-util',
      'vue3-components',
      'web-theme',
      'devtool',
    ]) {
      const directory = path.join(
        project,
        'node_modules/@ibiz-template',
        name,
        'dist',
      );
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, 'index.system.min.js'),
        `runtime:${name}`,
      );
      await writeFile(
        path.join(directory, 'style.css'),
        `.component-${name}{}`,
      );
    }
    for (const name of ['ai-chat', 'gantt', 'bi-report', 'data-view']) {
      const directory = path.join(
        project,
        'node_modules/@ibiz-template-plugin',
        name,
      );
      await mkdir(path.join(directory, 'dist'), { recursive: true });
      await writeFile(
        path.join(directory, 'package.json'),
        '{"version":"1.0.0"}',
      );
      await writeFile(
        path.join(directory, 'dist/index.legacy.js'),
        `plugin:${name}`,
      );
      await writeFile(
        path.join(directory, 'dist/polyfills.legacy.js'),
        `polyfills:${name}`,
      );
      await writeFile(
        path.join(directory, 'dist/style.css'),
        `.plugin-${name}{}`,
      );
    }
    const plugin = loadPlugin();
    plugin.configResolved({
      root: project,
      build: { outDir: relative ? path.relative(project, output) : output },
    });
    await plugin.closeBundle();
    assert.deepEqual(
      await treeInventory(live),
      before,
      'custom outDir must not rewrite the default live dist',
    );
    assert.equal(
      await readFile(
        path.join(output, 'extras/js/@ibiz-template/core/index.system.min.js'),
        'utf8',
      ),
      'runtime:core',
    );
    assert.equal(
      await readFile(
        path.join(output, 'extras/js/@ibiz-template/vue3-components/style.css'),
        'utf8',
      ),
      '.component-vue3-components{}',
    );
    for (const name of ['ai-chat', 'gantt', 'bi-report', 'data-view']) {
      assert.equal(
        await readFile(
          path.join(
            output,
            'extras/js/@ibiz-template-plugin',
            name,
            '1.0.0/index.system.min.js',
          ),
          'utf8',
        ),
        `plugin:${name}`,
      );
    }
    const html = await readFile(path.join(output, 'index.html'), 'utf8');
    assert.doesNotMatch(html, /type="module"|nomodule/);
    const map = JSON.parse(
      await readFile(
        path.join(output, 'extras/json/system-import.json'),
        'utf8',
      ),
    );
    assert.match(
      map.imports['@ibiz-template-plugin/ai-chat'],
      /index\.system\.min\.js\?time=\d+$/,
    );
    assert.match(
      await readFile(path.join(output, 'environments/environment.js'), 'utf8'),
      /dev: false, logLevel: 'ERROR'/,
    );
  });
}
