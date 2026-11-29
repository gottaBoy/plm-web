import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { syncIdeaCreateLogic } from '../sync-idea-create-logic.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(root, 'package.json'));
const entityText = fs.readFileSync(path.join(root, 'src/publish/model/entities/idea.ts'), 'utf8');
const authority = JSON.parse(fs.readFileSync(path.join(root,
  '../plm/model/PSSYSAPPS/plmweb/PSAPPDATAENTITIES/idea.json'), 'utf8'));
const exports = {};
vm.runInNewContext(ts.transpileModule(entityText, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports });
const generatedLogic = exports.default.appDEUILogics.find(item => item.codeName === 'create_and_relation_customer');

test('the post-create customer logic removes only its unused form declaration reproducibly', () => {
  assert.equal(syncIdeaCreateLogic(authority, entityText), entityText);
  const form = "        {\n          codeName: 'form',\n          ctrlParam: true,\n          name: '表单对象',\n          id: 'form',\n        },";
  const target = "          name: '传入后台对象',\n          id: 'dto',\n        },";
  const ast = ts.createSourceFile('idea.ts', entityText, ts.ScriptTarget.Latest, true);
  let begin;
  const visit = node => {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'codeName' &&
      node.initializer.getText(ast) === "'create_and_relation_customer'") begin = node.parent.pos;
    ts.forEachChild(node, visit);
  };
  visit(ast);
  const offset = entityText.indexOf(target, begin);
  assert.ok(offset > begin);
  const legacy = entityText.slice(0, offset + target.length) + '\n' + form + entityText.slice(offset + target.length);
  assert.equal(syncIdeaCreateLogic(authority, legacy), entityText);
  const referenced = structuredClone(authority);
  referenced.getAllPSAppDEUILogics.find(item => item.codeName === generatedLogic.codeName)
    .getPSDEUILogicNodes[0].code = 'uiLogic.form.save()';
  assert.throws(() => syncIdeaCreateLogic(referenced, legacy), /referenced form/);
});

const hub = path.resolve(root, '../ibiz-app-hub');
test('the real runtime executes both customer branches without a form or relaxed error logging', async () => {
  const errors = [];
  const ibiz = { hub: { getApp: () => ({}) }, log: { error: (...args) => errors.push(args), debug() {} },
    i18n: { t: key => key } };
  const source = fs.readFileSync(path.join(hub,
    'packages/runtime/src/ui-logic/ui-logic-param/ui-logic-param.ts'), 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { module, exports: module.exports, ibiz,
    require: name => name === '@ibiz-template/core' ? { ModelError: Error } : require(name) });
  const { UILogicParam } = module.exports;
  for (const customerId of [undefined, 'customer-one,customer-two']) {
    const calls = [], notifications = [];
    const record = { id: 'owned-idea', title: '需求🙂 " \' \\', customer_id: customerId };
    const context = { idea: record.id };
    const view = { getController: name => { calls.push(name); return undefined; } };
    const ctx = { parameters: { context, params: {}, data: [record], view }, params: {} };
    for (const param of generatedLogic.deuilogicParams) new UILogicParam(param).calc(ctx);
    assert.deepEqual(calls, []);
    assert.equal(ctx.params.default, record);
    ctx.params.idea = ctx.params.default;
    for (const name of ['RAWJSCODE2', 'RAWJSCODE3']) {
      const node = generatedLogic.deuilogicNodes.find(item => item.codeName === name);
      vm.runInNewContext(node.code, { uiLogic: ctx.params, view, context,
        ibiz: { mc: { command: { create: { send: value => notifications.push(value) } } } } });
    }
    assert.equal(ctx.params.idea, record);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].srfkey, record.id);
    if (customerId) {
      assert.equal(ctx.params.dto.principal_id, record.id);
      assert.equal(ctx.params.dto.target_type, 'customer');
      assert.deepEqual(JSON.parse(JSON.stringify(ctx.params.dto.srfactionparam)),
        [{ id: 'customer-one' }, { id: 'customer-two' }]);
    } else assert.equal(ctx.params.dto.srfactionparam, undefined);
  }
  assert.deepEqual(errors, []);
  const missing = { parameters: { view: { getController: () => undefined } }, params: {} };
  new UILogicParam({ id: 'form', codeName: 'form', ctrlParam: true }).calc(missing);
  assert.equal(errors.length, 1, 'A genuinely required missing controller must still be an error');
});
