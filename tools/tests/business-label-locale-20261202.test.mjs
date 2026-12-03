import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const dictionary = JSON.parse(fs.readFileSync(new URL('src/locale/en.json', root), 'utf8'));
const plain = value => JSON.parse(JSON.stringify(value));
const cache = new Map();

function execute(relative) {
  const filename = new URL(relative, root);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename.pathname,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  assert.deepEqual(compiled.diagnostics ?? [], []);
  const exports = {};
  vm.runInNewContext(compiled.outputText, {
    exports,
    require(name) {
      assert.equal(name, './en.json');
      return dictionary;
    },
  }, { filename: filename.pathname });
  return exports;
}

const { displayKeys, localizePlmModel, translatePlmLabel } =
  execute('src/locale/model-locale.ts');

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function model(relative) {
  if (!cache.has(relative)) {
    cache.set(relative, freeze(execute(`src/publish/model/${relative}.ts`).default));
  }
  return cache.get(relative);
}

function* objects(value) {
  if (!value || typeof value !== 'object') return;
  yield value;
  for (const item of Object.values(value)) yield* objects(item);
}

function displayOnly(source, translated) {
  assert.deepEqual(Object.keys(translated), Object.keys(source));
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === 'object') {
      displayOnly(value, translated[key]);
    } else {
      const expected = displayKeys.has(key) && typeof value === 'string'
        ? translatePlmLabel(value, 'en') : value;
      assert.equal(translated[key], expected, `Unexpected change to ${key}`);
    }
  }
}

function actual(relative, property, original, expected) {
  const matches = [...objects(model(relative))].filter(item => item[property] === original);
  assert.ok(matches.length > 0, `Missing actual ${property}: ${original} in ${relative}`);
  for (const source of matches) {
    const before = plain(source);
    for (const language of ['en', 'en-US', 'EN_gb']) {
      const english = localizePlmModel(source, language);
      assert.equal(english[property], expected);
      displayOnly(source, english);
    }
    for (const language of ['zh-CN', 'zh', '']) {
      assert.deepEqual(plain(localizePlmModel(source, language)), before);
    }
    assert.deepEqual(plain(source), before);
  }
  return matches;
}

test('blocked test execution keeps its stored result, color and distinct neighboring results', () => {
  for (const relative of ['code-list/test-mgmt-run-status', 'code-list/test-mgmt-run-status-color']) {
    const [blocked] = actual(relative, 'text', '受阻', 'Blocked');
    assert.equal(blocked.value, '20');
    assert.equal(blocked.id, 'item_20');
    assert.equal(blocked.textCls, 'orange-span');
    const source = model(relative);
    const english = localizePlmModel(source, 'en');
    displayOnly(source, english);
    assert.deepEqual(plain(english.codeItems.map(item => [item.text, item.value])), [
      ['Pass', '10'], ['Blocked', '20'], ['Failed', '30'], ['Skipped', '40'],
    ]);
    assert.equal(english.appDataEntityId, 'plmweb.run');
  }
});

test('test planning commands keep their separate native sources and selection targets', () => {
  for (const [original, expected, action] of [
    ['规划计划', 'Plan Test Cases', 'choose_test_case@run'],
    ['手动规划', 'Plan Manually', 'choose_test_case@run'],
    ['通过迭代规划', 'Plan from a Sprint', 'sprint_choose_case@run'],
    ['通过发布规划', 'Plan from a Release', 'program_plan_by_release@run'],
    ['通过工作项规划', 'Plan from Work Items', 'work_item_choose_case@run'],
  ]) {
    for (const source of actual('views/run-all-grid-view', 'tooltip', original, expected)) {
      assert.equal(source.uiactionId, action);
      assert.equal(source.uiactionTarget, 'NONE');
      assert.equal(source.caption, original);
    }
  }
});

test('test export headings and execution filters retain fields, linked plans and date bounds', () => {
  const [executors] = actual('views/run-all-grid-view', 'excelCaption',
    '多人执行', 'Multiple Executors');
  assert.equal(executors.appDEFieldId, 'executors');
  assert.equal(executors.valueType, 'OBJECTS');
  const [plan] = actual('views/run-filter-grid-view', 'excelCaption', '所属计划', 'Test Plan');
  assert.equal(plan.appDEFieldId, 'plan_name');
  assert.equal(plan.linkAppViewId, 'plmweb.test_plan_main_view');
  assert.equal(plan.linkValueItem, 'plan_id');
  const [date] = actual('views/run-comparative-analysis-report-view', 'placeHolder',
    '选择执行时间', 'Select Execution Time');
  assert.deepEqual(plain(date.editorItems.map(item => item.id)),
    ['n_executed_at_gtandeq', 'n_executed_at_ltandeq']);
  const [sprint] = actual('views/work-item-bug-state-statement', 'placeHolder',
    '选择所属迭代', 'Select a Sprint');
  assert.equal(sprint.editorItems[0].id, 'n_sprint_id_eq');
});

test('test lifecycle prompts retain completion privileges and the current review stage logic', () => {
  for (const [original, expected, method, privilege] of [
    ['确认结束该测试？', 'End this test plan?', 'end_test_plan', 'completed'],
    ['确认开始该测试？', 'Start this test plan?', 'start_test_plan', 'in_progress'],
  ]) {
    const [action] = actual('entities/test-plan', 'confirmMsg', original, expected);
    assert.equal(action.appDEMethodId, method);
    assert.equal(action.deopprivId, privilege);
    assert.equal(action.dataAccessAction, privilege.toUpperCase());
    assert.equal(action.enableConfirm, true);
  }
  const [stage] = actual('entities/review-content', 'confirmMsg',
    '是否开始当前阶段评审', 'Start the current review stage?');
  assert.equal(stage.appDEUILogicId, 'start_cur_stage_review');
  assert.equal(stage.appDEMethodId, 'update');
  assert.equal(stage.uiactionMode, 'FRONT');
  assert.equal(stage.enableConfirm, true);
});

test('test case feedback and selectors retain assignment methods, library scope and templates', () => {
  for (const [original, expected, method] of [
    ['设置维护人成功', 'Maintainer updated', 'set_maintenance'],
    ['设置重要程度成功', 'Importance updated', 'set_level'],
    ['设置状态成功', 'Status updated', 'set_state'],
    ['移入计划成功', 'Added to plan', 'case_move_plan'],
  ]) {
    const [action] = actual('entities/test-case', 'successMsg', original, expected);
    assert.equal(action.appDEMethodId, method);
    assert.equal(action.uiactionMode, 'BACKEND');
  }
  const [module] = actual('views/test-case-quick-create-view', 'placeHolder',
    '选择模块', 'Select a Module');
  assert.equal(module.editorItems[0].id, 'suite_id');
  assert.deepEqual(plain(module.navigateParams),
    [{ key: 'n_test_library_id_eq', value: 'test_library_id', id: 'n_test_library_id_eq' }]);
  const [template] = actual('entities/test-case', 'placeHolder',
    '选择用例模板', 'Select a Test Case Template');
  assert.equal(template.appCodeListId, 'plmweb.testmgmt__case_template');
});

test('customer form and search prompts retain names, numeric headcount and authored content fields', () => {
  for (const [original, expected, id, type] of [
    ['输入客户名称', 'Enter a customer name', 'name', 'TEXTBOX'],
    ['输入客户规模', 'Enter customer headcount', 'scale', 'NUMBER'],
    ['输入客户介绍', 'Enter a customer description', 'description', 'HTMLEDITOR'],
  ]) {
    const [editor] = actual('views/customer-quick-create-view', 'placeHolder', original, expected);
    assert.equal(editor.id, id);
    assert.equal(editor.editorType, type);
  }
  const scale = [...objects(model('views/customer-quick-create-view'))]
    .find(item => item.appDEFieldId === 'scale' && item.editor);
  assert.equal(scale.unitName, '人');
  const [search] = actual('views/customer-all-grid-view', 'placeHolder',
    '请输入客户名称', 'Enter a customer name');
  assert.equal(search.id, 'n_name_like');
  const [customer] = actual('views/idea-quick-create-view', 'placeHolder',
    '选择客户', 'Select a Customer');
  assert.equal(customer.editorItems[0].id, 'customer_id');
});

test('customer import, export, linking and category feedback keep their native action bindings', () => {
  for (const [view, original, expected, action] of [
    ['customer-all-grid-view', '导入客户', 'Import Customers', 'customer_import_data@customer'],
    ['customer-all-grid-view', '导出客户', 'Export Customers', 'gridview_exportaction'],
    ['relation-idea-re-customer-grid-view', '添加客户', 'Add Customer', 'add_relation@relation'],
  ]) {
    const [source] = actual(`views/${view}`, 'tooltip', original, expected);
    assert.equal(source.uiactionId, action);
    assert.equal(source.caption, original);
  }
  const [categories] = actual('entities/customer', 'successMsg',
    '设置类别成功', 'Categories updated');
  assert.equal(categories.appDEMethodId, 'add_categories');
  assert.equal(categories.deopprivId, 'product__update');
});

test('plan and tag prompts retain persisted names, tag code lists and backend methods', () => {
  for (const [view, original, expected] of [
    ['product-plan-edit-option-view', '输入计划名称', 'Enter a plan name'],
    ['product-tag-edit-option-view', '输入标签名称', 'Enter a tag name'],
  ]) {
    const [editor] = actual(`views/${view}`, 'placeHolder', original, expected);
    assert.equal(editor.id, 'name');
  }
  const [tags] = actual('views/ticket-set-tags-option-view', 'placeHolder',
    '请选择标签', 'Select Tags');
  assert.equal(tags.id, 'tags');
  assert.equal(tags.appCodeListId, 'plmweb.prodmgmt__product_tag');
  const [action] = actual('entities/ticket', 'successMsg', '设置标签成功', 'Tags updated');
  assert.equal(action.appDEMethodId, 'choose_tag');
});

test('relationship picker prompts retain quoted text, object IDs and resource navigation', () => {
  const [params] = actual('views/relation-work-item-re-idea-grid-view', 'placeholder',
    '"选择需求，点击确定按钮进行关联"', '"Select requirements, then confirm to link"');
  assert.equal(params['srfnavparam.principal_id'], '%principal_id%');
  assert.equal(params['srfnavparam.size'], '20');
  for (const [view, original, expected, id] of [
    ['product-choose-product-option-view', '选择关联产品，点击确定按钮保存',
      'Select products to link, then confirm', 'target_id'],
    ['project-choose-project-option-view', '选择关联项目，点击确定按钮保存',
      'Select projects to link, then confirm', 'target_id'],
    ['space-choose-option-view', '选择关联空间，点击确定按钮保存',
      'Select spaces to link, then confirm', 'space_id'],
  ]) {
    const [editor] = actual(`views/${view}`, 'placeHolder', original, expected);
    assert.equal(editor.editorItems[0].id, id);
    assert.ok(editor.navigateContexts?.length || editor.navigateParams?.length);
  }
});

test('release removal, dependency removal and child deletion retain distinct native operations', () => {
  const [release] = actual('entities/work-item', 'confirmMsg', '确认从此发布中移出？',
    'Remove this work item from this release?');
  assert.equal(release.appDEMethodId, 'shift_out_release');
  const [dependency] = actual('entities/relation', 'confirmMsg', '确认取消依赖?',
    'Remove this dependency?');
  assert.equal(dependency.appDEMethodId, 'remove');
  assert.equal(dependency.id, 'del_dependency@relation');
  const [deletion] = actual('entities/work-item', 'confirmMsg',
    '删除工作项会一起删除子工作项，确认删除工作项吗？',
    'Deleting this work item also deletes its child work items. Delete this work item?');
  assert.equal(deletion.appDEMethodId, 'delete');
  assert.equal(deletion.id, 'remove_waterfall_plan@work_item');
  for (const action of [release, dependency, deletion]) assert.equal(action.enableConfirm, true);
  actual('entities/work-item', 'successMsg', '已删除工作项', 'Work item deleted');
});

test('real API method metadata stays byte-for-byte equivalent in both languages', () => {
  for (const entity of ['test-case', 'test-plan', 'review-content', 'customer',
    'ticket', 'work-item', 'relation']) {
    const methods = model(`entities/${entity}`).appDEMethods;
    assert.ok(methods.some(method => method.requestPath));
    for (const language of ['en', 'en-US', 'zh-CN']) {
      assert.deepEqual(plain(localizePlmModel(methods, language)), plain(methods));
    }
  }
});

test('mapped terms cannot rewrite non-display values, formulas or special-character user data', () => {
  const unicode = '中文 \u{1f642} \u{20000} e\u0301 "引号" \'单引号\' \\路径\n下一行\r\n末行';
  const source = freeze({
    caption: '受阻',
    id: '受阻',
    codeName: '规划计划',
    name: '输入客户名称',
    state: '受阻',
    value: '设置状态成功',
    deopprivId: '确认结束该测试？',
    requestPath: '/products/输入客户名称/customers/受阻',
    formula: 'SUM(受阻) / COUNT(所属计划)',
    scriptCode: `return ${JSON.stringify(unicode)};`,
    body: unicode,
    records: [{ name: '选择客户', content: unicode, value: '确认取消依赖?' }],
  });
  const before = plain(source);
  assert.deepEqual(plain(localizePlmModel(source, 'en')), { ...before, caption: 'Blocked' });
  assert.deepEqual(plain(localizePlmModel(source, 'zh-CN')), before);
  assert.deepEqual(plain(source), before);
  for (const value of [unicode, '受阻 ', '受阻🙂', '用户输入：设置标签成功',
    '/products/选择客户', 'constructor', '__proto__']) {
    assert.equal(translatePlmLabel(value, 'en'), value);
    assert.equal(translatePlmLabel(value, 'zh-CN'), value);
    assert.equal(localizePlmModel({ caption: value }, 'en').caption, value);
  }
});
