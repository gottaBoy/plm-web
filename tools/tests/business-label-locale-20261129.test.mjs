import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const dictionary = JSON.parse(fs.readFileSync(new URL('src/locale/en.json', root), 'utf8'));
const plain = value => JSON.parse(JSON.stringify(value));
const modelCache = new Map();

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

const { displayKeys, localizePlmModel, translatePlmLabel } = execute('src/locale/model-locale.ts');

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function verifyBehavior(source, translated, inFields = false) {
  assert.deepEqual(Object.keys(translated), Object.keys(source));
  for (const [key, value] of Object.entries(source)) {
    if (Array.isArray(value)) {
      assert.equal(translated[key].length, value.length);
      value.forEach((item, index) => {
        if (item && typeof item === 'object') {
          verifyBehavior(item, translated[key][index], key === 'appDEFields');
        } else assert.equal(translated[key][index], item);
      });
    } else if (value && typeof value === 'object') {
      verifyBehavior(value, translated[key]);
    } else {
      const isDisplay = displayKeys.has(key) || inFields && key === 'logicName';
      const expected = isDisplay && typeof value === 'string'
        ? translatePlmLabel(value, 'en') : value;
      assert.equal(translated[key], expected, `Unexpected change to ${key}`);
    }
  }
}

function actualText(relative, property, original, expected) {
  if (!modelCache.has(relative)) {
    modelCache.set(relative, freeze(execute(`src/publish/model/${relative}.ts`).default));
  }
  const model = modelCache.get(relative);
  const matches = [];
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (value[property] === original) matches.push(value);
    Object.values(value).forEach(visit);
  }
  visit(model);
  assert.ok(matches.length > 0, `Missing actual ${property}: ${original} in ${relative}`);
  // Exercise the real declaring control/action without loading unrelated app HTML.
  for (const source of matches) {
    const before = plain(source);
    const localized = localizePlmModel(source, 'en-US');
    assert.equal(localized[property], expected);
    verifyBehavior(source, localized);
    assert.deepEqual(plain(localizePlmModel(source, 'zh-CN')), before);
    assert.deepEqual(plain(source), before);
  }
}

test('actual export columns retain business fields, units and metric semantics', () => {
  for (const [model, original, expected] of [
    ['views/sys-todo-done-grid-view', '业务对象', 'Business Object'],
    ['views/insight-view-deleted-grid-view', '视图名称', 'View Name'],
    ['views/insight-report-system-report-grid-view', '图表类型', 'Chart Type'],
    ['views/project-archived-grid-view', '项目名', 'Project Name'],
    ['app/app', '总预估工时', 'Total Estimated Hours'],
    ['views/psde-notify-event-hook-grid-view', '通知名称', 'Notification Name'],
    ['views/customer-all-grid-view', '工单总数', 'Total Tickets'],
    ['views/customer-all-grid-view', '已完成工单数', 'Completed Tickets'],
    ['views/role-grid-view', '角色标识', 'Role ID'],
    ['views/role-grid-view', '角色名称', 'Role Name'],
    ['views/search-attachment-cur-product-grid-view', '文件名称', 'File Name'],
    ['views/product-tag-tag-grid-view', '标签名', 'Tag Name'],
    ['views/psde-logic-all-log-grid-view', '起始时间', 'Start Time'],
    ['views/psde-logic-all-log-grid-view', '持续时间（ms）', 'Duration (ms)'],
    ['views/ai-kb-tag-set-grid-view', '展示名称', 'Display Name'],
    ['views/baseline-page-comparison-grid-view', '页面类型', 'Page Type'],
  ]) actualText(model, 'excelCaption', original, expected);
});

test('actual import, export and create actions retain native action bindings', () => {
  for (const [view, original, expected] of [
    ['dyna-dashboard-insight-view-grid-view', '新建仪表盘', 'New Dashboard'],
    ['idea-quick-create-view', '选择模板', 'Select a Template'],
    ['work-item-scrum-bug-state-report-view', '导出为PDF', 'Export as PDF'],
    ['work-item-scrum-bug-grid-view', '导入缺陷', 'Import Bugs'],
    ['work-item-scrum-bug-grid-view', '导出缺陷', 'Export Bugs'],
    ['test-case-all-grid-view', '导入用例', 'Import Test Cases'],
    ['deliverable-project-grid-view', '新建交付目标', 'New Deliverable'],
  ]) actualText(`views/${view}`, 'tooltip', original, expected);
});

test('actual portfolio, resource, account and configuration actions retain their targets', () => {
  for (const [model, property, original, expected] of [
    ['views/portfolio-project-index-view', 'tooltip', '项目集信息', 'Portfolio Information'],
    ['views/user-account-view', 'caption', '修改密码', 'Change Password'],
    ['views/work-tree-grid-ex-view', 'tooltip', '选择项目集', 'Select a Portfolio'],
    ['views/product-advanced-setting-edit-view', 'tooltip', '移动产品', 'Move Product'],
    ['entities/insight-view', 'tooltip', '移动视图', 'Move View'],
    ['entities/addon-resource', 'tooltip', '编辑资源', 'Edit Resource'],
    ['views/ps-core-prd-func-info-view', 'tooltip', '扩展设置', 'Extension Settings'],
    ['views/ps-core-prd-func-info-view', 'tooltip', '重新加载', 'Reload'],
    ['views/ai-kb-document-nested-grid-view', 'tooltip', '同步设置', 'Sync Settings'],
    ['app/app', 'tooltip', '查看客户信息', 'View Customer Information'],
  ]) actualText(model, property, original, expected);
});

test('actual navigation and position picker labels retain role and filter parameters', () => {
  for (const [view, original, expected] of [
    ['discuss-topic-tree-exp-view', '打开话题配置', 'Open Topic Configuration'],
    ['project-tree-exp-view', '打开项目集主视图', 'Open Portfolio'],
    ['library-tree-exp-view', '打开星标测试库', 'Open Starred Test Libraries'],
    ['discuss-topic-tree-exp-view', '打开星标话题', 'Open Starred Topics'],
    ['insight-view-tree-exp-view', '打开星标视图', 'Open Starred Views'],
    ['project-tree-exp-view', '打开星标项目', 'Open Starred Projects'],
  ]) actualText(`views/${view}`, 'tooltip', original, expected);
  actualText('views/discuss-member-choose-position-option-view', 'placeHolder',
    '请选择职位', 'Select a Position');
});

test('translated display terms do not rewrite stored identifiers, scripts or Unicode data', () => {
  const value = '中文 🙂 e\u0301 "双引号" \'单引号\' \\路径\n下一行';
  const source = freeze({
    caption: '角色标识',
    id: '角色标识',
    value: '导入缺陷',
    codeName: '同步设置',
    state: '新建仪表盘',
    name: '移动产品',
    scriptCode: `return ${JSON.stringify(value)};`,
    user_title: value,
    rawContent: value,
    records: [{ name: '展示名称', value }],
  });
  const before = plain(source);
  const result = localizePlmModel(source, 'en-US');
  assert.equal(result.caption, 'Role ID');
  for (const key of Object.keys(source).filter(key => key !== 'caption')) {
    assert.deepEqual(plain(result[key]), plain(source[key]));
  }
  assert.equal(localizePlmModel({ caption: value }, 'en').caption, value);
  assert.deepEqual(plain(localizePlmModel(source, 'zh-CN')), before);
  assert.deepEqual(plain(source), before);
});
