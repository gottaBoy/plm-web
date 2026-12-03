import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import postcss from 'postcss';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const shared = new URL('../../../ibiz-app-hub/', import.meta.url);
const sharedRequire = createRequire(new URL('package.json', shared));
const { Window } = sharedRequire('happy-dom');
const sass = sharedRequire('sass');
const selectorParser = createRequire(createRequire(import.meta.url).resolve('postcss'))(
  'postcss-selector-parser',
);
const read = name => fs.readFileSync(new URL(name, root), 'utf8');
const modelSource = read('src/publish/model/views/customer-all-grid-view.ts');
const exports = {};
vm.runInNewContext(ts.transpileModule(modelSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports });
const model = exports.default;
const stylesheet = read('src/runtime/list-toolbar.css');
const dictionary = JSON.parse(read('src/locale/en.json'));
const nativeCss = sass.compileString([
  'packages/theme/style/global.scss',
  'components/ibiz-next-vue3/src/common/col/col.scss',
  'components/ibiz-next-vue3/src/panel-component/panel-view-header/panel-view-header.scss',
  'components/ibiz-next-vue3/src/control/caption-bar/caption-bar.scss',
  'components/ibiz-next-vue3/src/control/search-bar/search-bar.scss',
  'components/ibiz-next-vue3/src/control/toolbar/toolbar.scss',
].map(name => `@import "${name}";`).join('\n'), {
  loadPaths: [fileURLToPath(shared)],
  logger: sass.Logger.silent,
}).css;

// Happy DOM 13 lacks :is(); expand its selector AST for cascade tests, not pixel acceptance.
function supportedSelectors(source) {
  const style = postcss.parse(source);
  style.walkRules(rule => {
    rule.selector = selectorParser(selectors => {
      const expand = selector => {
        const index = selector.nodes.findIndex(node => node.type === 'pseudo' && node.value === ':is');
        if (index < 0) return [selector];
        return selector.nodes[index].nodes.flatMap(branch => {
          const copy = selector.clone();
          copy.nodes[index].replaceWith(...branch.nodes.map(node => node.clone()));
          return expand(copy);
        });
      };
      const result = selectors.nodes.flatMap(expand);
      selectors.removeAll();
      result.forEach(selector => selectors.append(selector));
    }).processSync(rule.selector, { lossless: false });
  });
  return style.toString();
}

function fixture(width, view = model.codeName, language = 'en', css = stylesheet) {
  const window = new Window({ width, height: 852 });
  const document = window.document;
  const element = (tag, classes, text) => {
    const node = document.createElement(tag);
    node.className = classes;
    if (text) node.textContent = text;
    return node;
  };
  const label = text => language === 'en' ? dictionary[text] || text : text;
  const panel = item => {
    const type = item.predefinedType === 'VIEWHEADER' ? 'view-header'
      : item.itemType === 'CTRLPOS' ? 'ctrl-pos' : 'container';
    const node = element('div', `ibiz-panel-${type} ibiz-panel-${type}--${item.id}`);
    if (item.panelItems) {
      const row = element('div', 'ibiz-row');
      node.append(row);
      for (const child of item.panelItems) {
        const col = element('div', 'ibiz-col ibiz-col--flex');
        col.append(panel(child));
        row.append(col);
      }
    } else if (item.id === 'captionbar') {
      const control = element('div', 'ibiz-control-captionbar');
      const caption = element('div', 'ibiz-control-captionbar-caption');
      caption.append(element('div', 'ibiz-control-captionbar-caption__content', label(model.caption)));
      control.append(caption);
      node.append(control);
    } else if (item.id === 'searchbar') {
      const control = element('div', 'ibiz-control-searchbar');
      const search = element('div', 'ibiz-control-searchbar-quick-search');
      const wrapper = element('div', 'el-input__wrapper');
      const input = element('input', 'el-input__inner');
      input.placeholder = label('客户名称');
      wrapper.append(input);
      search.append(wrapper);
      control.append(search, element('button', 'ibiz-control-searchbar-filter', 'Filter'));
      node.append(control);
    } else if (item.id === 'toolbar') {
      const control = element('div', 'ibiz-control-toolbar');
      const metadata = model.viewLayoutPanel.controls.find(value => value.name === 'toolbar');
      for (const action of metadata.detoolbarItems.filter(value => value.itemType !== 'SEPERATOR')) {
        const entry = element('div', 'ibiz-control-toolbar__item');
        const button = element('button', 'el-button', label(action.caption) || 'Actions');
        button.dataset.action = action.id;
        entry.append(button);
        control.append(entry);
      }
      node.append(control);
    }
    return node;
  };
  const style = element('style', '');
  style.textContent = supportedSelectors(nativeCss + '\n' + css);
  const host = element('div', `ibiz-view ibiz-view--${view}`);
  host.append(panel(model.viewLayoutPanel.rootPanelItems.find(item => item.id === 'view_header')));
  document.head.append(style);
  document.body.append(host);
  return { window, host, style: selector => window.getComputedStyle(host.querySelector(selector)) };
}

test('customer header, search and actions receive separate mobile rows in the actual native cascade', () => {
  assert.equal(model.codeName, 'customer_all_grid_view');
  for (const language of ['en', 'zh-CN']) {
    const context = fixture(393, model.codeName, language);
    try {
      assert.equal(context.style('.ibiz-panel-view-header--view_header').height, 'auto');
      assert.equal(context.style('.ibiz-panel-view-header--view_header > .ibiz-row').flexWrap, 'wrap');
      for (const selector of [
        '.ibiz-panel-view-header--view_header > .ibiz-row > .ibiz-col',
        '.ibiz-panel-container--view_toolbar > .ibiz-row > .ibiz-col',
      ]) {
        assert.equal(context.style(selector).flexBasis, '100%');
        assert.equal(context.style(selector).flexShrink, '0');
      }
      assert.equal(context.style('.ibiz-control-searchbar').width, '100%');
      assert.equal(context.style('.ibiz-control-searchbar-quick-search').flexGrow, '1');
      assert.equal(context.style('.ibiz-control-toolbar').flexWrap, 'wrap');
      assert.equal(context.style('.ibiz-control-toolbar__item').flexShrink, '0');
      for (const selector of [
        '.el-input__wrapper', '.ibiz-control-searchbar-filter', '.ibiz-control-toolbar .el-button',
      ]) assert.equal(context.style(selector).minHeight, '44px');
    } finally { context.window.close(); }
  }
});

test('full title and native action/search labels remain visible without discarding unusual text', () => {
  const context = fixture(393);
  try {
    const caption = context.host.querySelector('.ibiz-control-captionbar-caption__content');
    caption.textContent = '客户 😀 e\u0301 "quote" \\ slash\nsecond line';
    const style = context.style('.ibiz-control-captionbar-caption__content');
    assert.equal(style.whiteSpace, 'normal');
    assert.equal(style.textOverflow, 'clip');
    assert.equal(style.overflow, 'visible');
    assert.equal(style.overflowWrap, 'anywhere');
    assert.equal(caption.textContent, '客户 😀 e\u0301 "quote" \\ slash\nsecond line');
    for (const selector of ['input', '.ibiz-control-searchbar-filter',
      '.ibiz-control-toolbar .el-button']) {
      assert.notEqual(context.style(selector).display, 'none');
      assert.notEqual(context.style(selector).visibility, 'hidden');
    }
    assert.equal(context.host.querySelectorAll('button[data-action]').length, 2);
    assert.equal(context.host.querySelector('button[data-action="deuiaction4"]').textContent,
      dictionary['新建客户']);
  } finally { context.window.close(); }
});

test('desktop, unrelated views and native permission visibility retain their existing rules', () => {
  for (const [width, view] of [[1024, model.codeName], [393, 'customer_pick_up_grid_view']]) {
    const context = fixture(width, view);
    try {
      assert.equal(context.style('.ibiz-panel-view-header--view_header').height, '64px');
      assert.equal(context.style('.ibiz-control-captionbar-caption__content').whiteSpace, 'nowrap');
      assert.notEqual(context.style('.ibiz-control-toolbar .el-button').minHeight, '44px');
    } finally { context.window.close(); }
  }
  for (const view of ['product', 'project', 'library', 'space', 'customer']) {
    const context = fixture(393, `${view}_all_grid_view`);
    try {
      const column = context.host.querySelector('.ibiz-col');
      column.classList.add('is-hidden');
      assert.equal(context.window.getComputedStyle(column).display, 'none');
      assert.equal(context.style('.ibiz-panel-view-header--view_header').height, 'auto');
    } finally { context.window.close(); }
  }
});

test('the four accepted lists retain their original caption, search and toolbar sizing', () => {
  const baseline = postcss.parse(stylesheet);
  baseline.walkRules(rule => {
    if (rule.selector.startsWith('.ibiz-view--customer_all_grid_view')) rule.remove();
  });
  const originalDeclarations = [
    { height: 'auto', 'min-height': '64px', padding: '8px 0' },
    { height: 'auto', 'flex-wrap': 'wrap', gap: '8px' },
    { flex: '0 0 100%', 'min-width': '0', height: 'auto' },
    { height: 'auto', 'flex-wrap': 'wrap', gap: '8px', overflow: 'visible' },
    { flex: '1 0 100%', 'min-width': '0', height: 'auto' },
    { height: 'auto', overflow: 'visible' },
    { 'flex-shrink': '0' },
  ];
  const rules = baseline.nodes[0].nodes.filter(node => node.type === 'rule');
  assert.equal(rules.length, originalDeclarations.length);
  rules.forEach((rule, index) => assert.deepEqual(Object.fromEntries(
    rule.nodes.map(declaration => [declaration.prop, declaration.value])),
  originalDeclarations[index]));
  const properties = [
    ['.ibiz-panel-container--view_toolbar > .ibiz-row', ['flexWrap', 'gap']],
    ['.ibiz-panel-container--view_toolbar > .ibiz-row > .ibiz-col', ['flexBasis', 'width']],
    ['.ibiz-control-captionbar-caption__content', ['whiteSpace', 'overflow', 'textOverflow']],
    ['.ibiz-control-toolbar__item', ['overflow', 'flexShrink']],
    ['.ibiz-control-toolbar', ['flexWrap', 'gap']],
    ['.ibiz-control-searchbar', ['width', 'height']],
    ['.ibiz-control-searchbar-quick-search', ['flexGrow', 'width', 'marginLeft']],
    ['.el-input__wrapper', ['minHeight']],
    ['.ibiz-control-searchbar-filter', ['minHeight']],
    ['.ibiz-control-toolbar .el-button', ['minHeight']],
  ];
  for (const view of ['product', 'project', 'library', 'space']) {
    const context = fixture(393, `${view}_all_grid_view`);
    const previous = fixture(393, `${view}_all_grid_view`, 'en', baseline.toString());
    try {
      for (const [selector, names] of properties) {
        for (const name of names) {
          assert.equal(context.style(selector)[name], previous.style(selector)[name],
            `${view}: ${selector} ${name}`);
        }
      }
    } finally {
      context.window.close();
      previous.window.close();
    }
  }
});

test('the maintained CSS import and authority model stay intact with no text or behavior replacement', () => {
  assert.match(read('src/main.ts'), /import '\.\/runtime\/list-toolbar\.css';/);
  const tree = postcss.parse(stylesheet);
  tree.walkDecls(declaration => {
    assert.equal(Boolean(declaration.important), false);
    assert.notEqual(declaration.prop, 'content');
    assert.notEqual(declaration.prop, 'font-family');
    assert.notEqual(declaration.prop, 'font-size');
  });
  const toolbar = model.viewLayoutPanel.controls.find(value => value.name === 'toolbar');
  const create = toolbar.detoolbarItems.find(value => value.id === 'deuiaction4');
  assert.equal(create.uiactionId, 'new_customer@customer');
  assert.equal(create.controlLogics[0].scriptCode, 'context.srfreadonly != true');
  assert.equal(toolbar.detoolbarItems.find(value => value.id === 'items1')
    .detoolbarItems[0].uiactionId, 'customer_import_data@customer');
  assert.equal(read('src/publish/model/views/customer-all-grid-view.ts'), modelSource);
});
