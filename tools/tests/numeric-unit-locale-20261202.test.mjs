import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const dictionary = JSON.parse(fs.readFileSync(new URL('src/locale/en.json', root), 'utf8'));
const plain = value => JSON.parse(JSON.stringify(value));
const cache = new Map();
const expectedUnits = new Map([['人', '\u00a0people'], ['天', '\u00a0days']]);
const views = [
  'customer-all-grid-view',
  'customer-pick-up-grid-view',
  'customer-quick-create-view',
  'work-item-dyna-hybrid-tree-grid-view',
  'work-item-dyna-kanban-tree-grid-view',
  'work-item-dyna-srcum-tree-grid-view',
  'work-item-dyna-waterfall-grid-view',
  'work-item-dyna-waterfall-tree-grid-view',
  'work-item-gantt-view',
  'work-item-overdue-grid-view',
  'work-item-scrum-bug-grid-view',
  'work-item-scrum-require-tree-grid-view',
  'work-item-waterfall-bug-grid-view',
  'work-item-waterfall-require-tree-grid-view',
];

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

const { displayKeys, localizePlmModel } = execute('src/locale/model-locale.ts');

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function model(view, fresh = false) {
  const load = () => freeze(execute(`src/publish/model/views/${view}.ts`).default);
  if (fresh) return load();
  if (!cache.has(view)) cache.set(view, load());
  return cache.get(view);
}

function* objects(value, path = []) {
  if (!value || typeof value !== 'object') return;
  yield { value, path };
  for (const [key, item] of Object.entries(value)) yield* objects(item, [...path, key]);
}

const at = (value, path) => path.reduce((item, key) => item[key], value);
const units = source => [...objects(source)].filter(item => Object.hasOwn(item.value, 'unitName'));
const controls = source => source.controls || source.viewLayoutPanel.controls;
function protectedValues(source, translated) {
  assert.deepEqual(Object.keys(translated), Object.keys(source));
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === 'object') {
      protectedValues(value, translated[key]);
    } else if (!displayKeys.has(key) && ![
      'unitName', 'logicName', 'toplabel', 'lastlabel', 'content', 'rawContent',
      'valueFormat', 'dateTimeFormat', 'format', 'TIMEFMT',
    ].includes(key)) {
      assert.equal(translated[key], value, `Unexpected change to ${key}`);
    }
  }
}

function verify(view) {
  const source = model(view);
  const before = plain(source);
  const declared = units(source);
  assert.ok(declared.length > 0, view);
  for (const language of ['en', 'en-US', 'EN_gb']) {
    const translated = localizePlmModel(source, language);
    for (const { value, path } of declared) {
      assert.equal(at(translated, path).unitName, expectedUnits.get(value.unitName),
        `${view}: ${path.join('.')}`);
      assert.equal(at(translated, path).enableUnitName, true);
      assert.equal(at(translated, path).appDEFieldId, value.appDEFieldId);
    }
    protectedValues(source, translated);
  }
  for (const language of ['zh-CN', 'zh', 'zh_TW', '', 'unknown']) {
    assert.deepEqual(plain(localizePlmModel(source, language)), before);
  }
  assert.deepEqual(plain(source), before);
}

test('all actual unitName declarations are covered without making the property a global label', () => {
  const discovered = [];
  function scan(directory, relative = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const name = `${relative}${entry.name}`;
      const filename = new URL(`src/publish/model/${name}`, root);
      if (entry.isDirectory()) scan(filename, `${name}/`);
      else if (entry.name.endsWith('.ts') && fs.readFileSync(filename, 'utf8').includes('unitName')) {
        const value = execute(`src/publish/model/${name}`).default;
        for (const declaration of units(value)) discovered.push({ file: name, ...declaration });
      }
    }
  }
  scan(new URL('src/publish/model/', root));
  assert.equal(discovered.length, 17);
  assert.deepEqual([...new Set(discovered.map(item => item.file))].sort(),
    views.map(view => `views/${view}.ts`).sort());
  assert.equal(discovered.filter(item => item.value.unitName === '人').length, 5);
  assert.equal(discovered.filter(item => item.value.unitName === '天').length, 12);
  for (const { value } of discovered) {
    assert.equal(value.enableUnitName, true);
    assert.ok(['scale', 'overdue_time'].includes(value.appDEFieldId));
  }
  assert.equal(displayKeys.has('unitName'), false);
});

test('native customer form headcount units localize without editing the source form', () => {
  verify('customer-quick-create-view');
  const source = model('customer-quick-create-view');
  const form = controls(source).find(item => item.controlType === 'FORM');
  const translated = localizePlmModel(form, 'en-US');
  const [field] = units(translated);
  assert.equal(field.value.unitName, '\u00a0people');
  assert.equal(field.value.appDEFieldId, 'scale');
  assert.equal(field.value.editor.editorType, 'NUMBER');
  assert.equal(`12${field.value.unitName}`, '12\u00a0people');
  assert.equal(units(form)[0].value.unitName, '人');
});

test('native customer grid columns and row editors both receive display suffixes', () => {
  for (const view of ['customer-all-grid-view', 'customer-pick-up-grid-view']) {
    verify(view);
    const grid = controls(model(view)).find(item => item.controlType === 'GRID');
    const translated = localizePlmModel(grid, 'en_GB');
    const column = translated.degridColumns.find(item => item.appDEFieldId === 'scale');
    const editor = translated.degridEditItems.find(item => item.appDEFieldId === 'scale');
    assert.equal(column.unitName, '\u00a0people');
    assert.equal(editor.unitName, column.unitName);
    assert.equal(column.columnType, 'DEFGRIDCOLUMN');
    assert.equal(editor.editor.editorType, 'TEXTBOX');
    assert.equal(column.id, 'scale');
    assert.equal(editor.id, 'scale');
    const panel = model(view).viewLayoutPanel;
    if (panel?.controls) {
      const filledPanel = localizePlmModel(panel, 'en-US');
      const filledGrid = filledPanel.controls.find(item => item.controlType === 'GRID');
      assert.equal(filledGrid.degridEditItems[0].unitName, '\u00a0people');
    }
  }
});

test('native day units cover grids, tree grids and both Gantt node types', () => {
  for (const view of views.filter(name => name.startsWith('work-item-'))) verify(view);
  const gantt = controls(localizePlmModel(model('work-item-gantt-view'), 'en'))
    .find(item => item.controlType === 'GANTT');
  assert.equal(units(gantt).length, 2);
  for (const { value } of units(gantt)) {
    assert.equal(value.appDEFieldId, 'overdue_time');
    assert.equal(`3${value.unitName}`, '3\u00a0days');
  }
});

test('fresh localization, language variants and repeated English localization retain stable metadata', () => {
  for (const view of views) {
    const source = model(view);
    const first = localizePlmModel(source, 'en-US');
    const fresh = model(view, true);
    assert.deepEqual(plain(localizePlmModel(fresh, 'en_GB')), plain(first));
    assert.deepEqual(plain(localizePlmModel(first, 'en')), plain(first));
    assert.deepEqual(plain(localizePlmModel(fresh, 'zh-CN')), plain(source));
    for (const { value } of units(source)) assert.ok(expectedUnits.has(value.unitName));
  }
  const source = controls(model('customer-pick-up-grid-view'))[0];
  assert.equal(units(localizePlmModel([source], 'en'))[0].value.unitName, '\u00a0people');
});

test('unknown, user-authored and already English units retain exact Unicode and whitespace', () => {
  const original = model('customer-quick-create-view');
  const path = units(original)[0].path;
  for (const unit of [
    '人次', '天 ', ' 人', '人/天', 'custom unit', '\u00a0people', 'constructor', '__proto__',
    '中文 \u{1f642} \u{20000} e\u0301 "引号" \'单引号\' \\路径\n下一行\r\n末行',
  ]) {
    const source = plain(original);
    at(source, path).unitName = unit;
    freeze(source);
    const before = plain(source);
    assert.equal(at(localizePlmModel(source, 'en'), path).unitName, unit);
    assert.deepEqual(plain(localizePlmModel(source, 'zh-CN')), before);
    assert.deepEqual(plain(source), before);
  }
});

test('units require an enabled flag, a real field binding and their declared schema location', () => {
  const original = model('customer-quick-create-view');
  const path = units(original)[0].path;
  for (const patch of [
    { enableUnitName: false }, { enableUnitName: undefined }, { enableUnitName: 'true' },
    { enableUnitName: 1 }, { appDEFieldId: undefined }, { appDEFieldId: '' },
    { appDEFieldId: '  ' }, { detailType: 'FORMPAGE' }, { detailType: undefined },
  ]) {
    const source = plain(original);
    Object.assign(at(source, path), patch);
    assert.equal(at(localizePlmModel(freeze(source), 'en'), path).unitName, '人');
  }
  const grid = controls(model('customer-pick-up-grid-view'))[0];
  for (const patch of [
    { columnType: 'GROUPGRIDCOLUMN' }, { columnType: undefined },
    { appDEFieldId: '' }, { enableUnitName: false },
  ]) {
    const source = plain(grid);
    Object.assign(source.degridColumns.find(item => item.unitName), patch);
    assert.equal(localizePlmModel(freeze(source), 'en').degridColumns
      .find(item => item.unitName).unitName, '人');
  }
  for (const patch of [
    { editor: undefined }, { editor: { editorType: '' } },
    { appDEFieldId: undefined }, { enableUnitName: 'true' },
  ]) {
    const source = plain(grid);
    Object.assign(source.degridEditItems[0], patch);
    assert.equal(localizePlmModel(freeze(source), 'en').degridEditItems[0].unitName, '人');
  }
  for (const controlType of ['CUSTOM', 'TOOLBAR', undefined]) {
    const source = freeze({ ...plain(grid), controlType });
    assert.equal(localizePlmModel(source, 'en').degridEditItems[0].unitName, '人');
  }
});

test('business records cannot acquire unit translation by imitating field, column or view metadata', () => {
  const unicode = '中文 \u{1f642} e\u0301 "引号" \'单引号\' \\路径\n下一行';
  const spoof = {
    unitName: '人', enableUnitName: true, appDEFieldId: 'scale',
    detailType: 'FORMITEM', columnType: 'DEFGRIDCOLUMN',
    editor: { editorType: 'NUMBER' }, id: '人', codeName: '天',
    value: '人', state: '天', name: unicode, body: unicode,
    formula: 'SUM(天) / COUNT(人)', requestPath: '/customers/人/days/天',
    scriptCode: `return ${JSON.stringify(unicode)};`,
  };
  const fakeView = {
    viewType: 'DEGRIDVIEW',
    controls: [{ controlType: 'GRID', degridColumns: [spoof], degridEditItems: [spoof] }],
  };
  const data = { unitName: '天', records: [spoof, fakeView], nested: { data: fakeView } };
  const source = plain(model('customer-quick-create-view'));
  source.unitName = '人';
  source.enableUnitName = true;
  source.records = [spoof, data];
  source.data = data;
  source.defaultValue = fakeView;
  const fieldPath = units(model('customer-quick-create-view'))[0].path;
  at(source, fieldPath).userParam = data;
  at(source, fieldPath).value = data;
  freeze(source);
  const before = plain(source);
  const translated = localizePlmModel(source, 'en');
  assert.equal(at(translated, fieldPath).unitName, '\u00a0people');
  assert.equal(translated.unitName, '人');
  for (const key of ['records', 'data', 'defaultValue']) {
    assert.deepEqual(plain(translated[key]), before[key]);
  }
  assert.deepEqual(plain(at(translated, fieldPath).userParam), data);
  assert.deepEqual(plain(at(translated, fieldPath).value), data);
  assert.deepEqual(plain(localizePlmModel(data, 'en')), plain(data));
  assert.deepEqual(plain(localizePlmModel(source, 'zh-CN')), before);
  assert.deepEqual(plain(source), before);
});
