import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const dictionary = JSON.parse(fs.readFileSync(new URL('src/locale/en.json', root), 'utf8'));
function compile(text) {
  return ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}
const adapter = {};
vm.runInNewContext(compile(fs.readFileSync(new URL('src/locale/model-locale.ts', root), 'utf8')), {
  exports: adapter, require: name => { assert.equal(name, './en.json'); return dictionary; },
});
const model = {};
vm.runInNewContext(compile(fs.readFileSync(new URL('src/publish/model/app/app.ts', root), 'utf8')),
  { exports: model });
const source = fs.readFileSync(new URL('src/model/model-loader.ts', root), 'utf8');
const tree = ts.createSourceFile('model-loader.ts', source, ts.ScriptTarget.Latest, true);
const branches = [];
function visit(node) {
  if (ts.isIfStatement(node) && node.expression.getText(tree).includes('!ibiz.env.AppTitle')) {
    branches.push(node.getText(tree));
  }
  ts.forEachChild(node, visit);
}
visit(tree);
assert.equal(branches.length, 1);

function run(language, title = '', appId) {
  const context = {
    appId, app: Object.freeze({ caption: model.default.caption }),
    ibiz: { env: { appId: 'plmweb', AppTitle: title }, i18n: { getLang: () => language } },
    translatePlmLabel: adapter.translatePlmLabel,
  };
  vm.runInNewContext(compile(branches[0]), context);
  return context.ibiz.env.AppTitle;
}

test('the actual application caption is translated before the native title cache is populated', () => {
  assert.equal(model.default.caption, '软件生命周期管理系统');
  assert.equal(run('en'), 'Product Lifecycle Management');
  assert.equal(run('en-US', '', 'plmweb'), 'Product Lifecycle Management');
  assert.equal(run('zh-CN'), model.default.caption);
  assert.equal(run('unknown'), model.default.caption);
});

test('configured Unicode titles and sub-application boundaries remain unchanged', () => {
  const custom = '自定义 🙂 e\u0301 "引号" \\路径\n下一行';
  assert.equal(run('en', custom), custom);
  assert.equal(run('zh-CN', custom), custom);
  assert.equal(run('en', '', 'another-app'), '');
});
