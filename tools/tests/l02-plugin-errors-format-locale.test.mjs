import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as vue from 'vue';
import { createI18n } from 'vue-i18n';
import dayjs from 'dayjs';

const root = new URL('../../', import.meta.url);
const read = relative => readFileSync(new URL(relative, root), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const parsed = new Map();
function execute(source, bindings = {}) {
  const compiled = ts.transpileModule(source, {
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  });
  assert.equal(compiled.diagnostics?.length || 0, 0);
  const exports = {};
  vm.runInNewContext(compiled.outputText, { exports, ...bindings });
  return exports;
}
function declarations(relative, names, bindings) {
  if (!parsed.has(relative)) {
    let ast = ts.createSourceFile(relative, read(relative), ts.ScriptTarget.Latest, true);
    assert.equal(ast.parseDiagnostics.length, 0);
    if (relative.endsWith('/use-row-edit-popover.ts')) {
      // Expose the original async routine so expected errors are awaited.
      ast = ts.transform(ast, [context => source => {
        const visit = node => {
          if (ts.isObjectLiteralExpression(node) &&
              node.properties.some(item => item.name?.getText(source) === 'renderPopover')) {
            return ts.factory.updateObjectLiteralExpression(node, [
              ...node.properties,
              ts.factory.createPropertyAssignment('openPopover', ts.factory.createIdentifier('l')),
            ]);
          }
          return ts.visitEachChild(node, visit, context);
        };
        return ts.visitNode(source, visit);
      }]).transformed[0];
    }
    const printer = ts.createPrinter();
    const entries = new Map();
    for (const statement of ast.statements) {
      if (ts.isVariableStatement(statement)) {
        for (const item of statement.declarationList.declarations) {
          entries.set(item.name.getText(ast), `const ${item.getText(ast)};`);
        }
      } else if (statement.name) {
        entries.set(statement.name.text, printer.printNode(ts.EmitHint.Unspecified, statement, ast));
      }
    }
    parsed.set(relative, entries);
  }
  const code = names.map(name => {
    assert.ok(parsed.get(relative).has(name), `Actual source declaration: ${name}`);
    return parsed.get(relative).get(name);
  }).join('\n');
  return execute(`${code}\nexport { ${names.join(',')} };`, bindings);
}
const dictionary = JSON.parse(read('src/locale/en.json'));
const { translatePlmLabel } = execute(read('src/locale/model-locale.ts'), {
  require: name => { assert.equal(name, './en.json'); return dictionary; },
});
const plugin = (name, file = 'index.ts') =>
  `plugin-src/@ibiz-template-plm/${name}/src/${file}`;
function host(language) {
  const resourceLanguage = /^en(?:[-_]|$)/i.test(language) ? 'en' : 'zh-CN';
  const framework = execute(read(
    `../ibiz-app-hub/components/ibiz-next-vue3/src/locale/${resourceLanguage}/index.ts`,
  ), { require: () => ({}) }).default;
  const i18n = createI18n({
    legacy: false, locale: language, messages: { [language]: framework },
    missingWarn: false, fallbackWarn: false,
  });
  const ibiz = {
    i18n: { getLang: () => language, t: (...args) => i18n.global.t(...args) },
  };
  return ibiz;
}
const { RuntimeError } = execute(read(
  '../ibiz-app-hub/packages/core/src/error/runtime-error/runtime-error.ts',
));
function popover(ibiz, table) {
  const timers = [], positions = [], switches = [];
  let change;
  const controller = {
    state: { rows: [] },
    evt: { on: (name, callback) => {
      assert.equal(name, 'onRowEditChange'); change = callback;
    } },
    switchRowEdit: (...args) => switches.push(args),
  };
  const { useRowEditPopover } = declarations(
    plugin('attachment-grid', 'use-row-edit-popover.ts'), ['useRowEditPopover'], {
      ...vue, ibiz, RuntimeError, resolveComponent: name => name,
      setTimeout: (callback, delay) => {
        assert.equal(delay, 0); timers.push(callback);
      },
      computePosition: async (...args) => {
        positions.push(args); return { x: 12, y: 34 };
      },
    },
  );
  const instance = useRowEditPopover(vue.ref(table), controller);
  return {
    ...instance, positions, switches,
    async open(row) {
      controller.state.rows = [row];
      change({ row });
      assert.equal(timers.length, 1);
      timers.shift();
      return instance.openPopover(row);
    },
    close(row) { change({ row: { ...row, showRowEdit: false } }); },
  };
}
function chart(ibiz) {
  const { gX } = declarations(plugin('chart-grid'), ['gX'], {
    ibiz, BL: class {}, qh: (object, key, value) => { object[key] = value; },
    Jh: value => structuredClone(value), translatePlmLabel,
  });
  return new gX();
}
const namespace = () => ({
  b: (...args) => args.join('-'), e: (...args) => args.join('-'),
  be: (...args) => args.join('-'), em: (...args) => args.join('-'),
});
function stage(ibiz) {
  const { W } = declarations(plugin('stage-progress-bar'), ['W'], {
    ibiz, translatePlmLabel, he: vue.defineComponent, ce: () => ({}),
    ue: namespace, q: vue.ref, me: (getter, callback) => callback(getter()),
    pe: () => {}, D: vue.h, K: vue.createTextVNode, ge: name => name,
    ve: Array.isArray, we: value => value === undefined, T: dayjs,
  });
  const formats = [];
  const controller = {
    showMode: 'operate', isOperateField: 'target', isCurrentField: 'is_current',
    dateShowConfig: { fieldName: 'operated_time', format: 'YYYY年MM月DD日' },
    dateRange: { startField: 'start', endField: 'end' },
    showConfig: { sort: 'p_sequence', typeName: 'pname', color: 'p_color' },
    dateFormat: (value, format) => {
      formats.push(format); return dayjs(value).format(format);
    },
    placeHolder: '中文-business-placeholder',
  };
  const rows = [{
    id: '阶段-😀', target: 1, is_current: 1, p_sequence: 1,
    pname: '业务状态-🧪', p_color: '#abcdef', operated_time: '2026-11-29 10:20:30',
    start: '2026-11-01', end: '2026-12-31',
  }];
  const state = W.setup({ controller, value: rows, readonly: false });
  const walk = node => typeof node === 'string' ? [{ type: vue.Text, children: node }] :
    !node || typeof node !== 'object' ? [] :
    [node, ...(Array.isArray(node) ? node :
      Array.isArray(node.children) ? node.children : []).flatMap(walk)];
  return {
    controller, rows, formats,
    picker: () => walk(state.renderContent()).find(node => node.type === 'el-date-picker'),
    text: () => walk(state.renderContent()).filter(node => node.type === vue.Text)
      .map(node => node.children).join(' '),
  };
}

// Controlled source checks cover locale and unchanged contracts, not native UI acceptance.
for (const language of ['zh-CN', 'en', 'en-US', 'en_GB']) {
  test(`L02 attachment errors and row IDs retain native contracts (${language})`, async () => {
    const ibiz = host(language);
    const english = language !== 'zh-CN';
    const row = { data: { srfkey: '中文-id-😀' }, showRowEdit: true };
    const messages = english ? [
      'Unable to find table component reference',
      'Unable to find corresponding table row dom element',
      'Unable to obtain an instance of the pop component',
    ] : ['找不到表格组件引用', '找不到对应的表格行dom元素', '拿不到pop组件的实例'];
    const element = {};
    const selectors = [];
    for (const [index, table] of [
      undefined, { $el: { querySelector: () => null } },
      { $el: { querySelector: selector => { selectors.push(selector); return element; } } },
    ].entries()) {
      const fixture = popover(ibiz, table);
      await assert.rejects(fixture.open(row), error =>
        error instanceof RuntimeError && error.name === 'Runtime Error' &&
        error.message === messages[index]);
    }
    assert.deepEqual(selectors, ['.el-table__row.id-中文-id-😀']);
    const original = new TypeError('服务动态错误："\\\n😀e\u0301');
    const fixture = popover(ibiz, { $el: { querySelector: () => { throw original; } } });
    await assert.rejects(fixture.open(row), error => error === original);
    const success = popover(ibiz, { $el: { querySelector: () => element } });
    success.renderPopover()[1].props.ref({ $el: { id: 'popover-id' } });
    await success.open(row);
    const rendered = success.renderPopover()[1];
    assert.equal(rendered.props.show, true);
    assert.deepEqual(plain(rendered.props.style), { top: '34px', left: '12px' });
    rendered.props.onConfirm();
    rendered.props.onCancel();
    assert.equal(vue.toRaw(success.switches[0][0]), row);
    assert.deepEqual(success.switches.map(args => args.slice(1)), [[false, true], [false, false]]);
    assert.equal(success.positions[0][2].placement, 'bottom');
  });

  test(`L02 chart hints preserve parameters, API paths and dynamic errors (${language})`, async () => {
    const ibiz = host(language), messages = [];
    const rejection = { type: 'original-message-result' };
    ibiz.message = { error: message => { messages.push(message); return rejection; } };
    for (const dynamic of [false, true]) {
      const instance = chart(ibiz);
      const items = [{ id: '数据-😀', count: 12.5 }];
      const context = { srfappid: 'plmweb', project: '项目-😀' };
      const params = { groupcond: 'series-id', path: '/projects/项目-😀/work_items' };
      const calls = [];
      Object.assign(instance, {
        state: { items, searchParams: params }, context, params,
        generator: {
          chartUserParam: {},
          seriesGenerators: dynamic
            ? [{ model: { id: 'series-id' }, seriesUserParam: { isDynamicChart: true } }]
            : [],
          calcOptionsByData: async (...args) => { calls.push(args); return {}; },
        },
      });
      await assert.rejects(instance.calcOptions(), error => error === rejection);
      assert.equal(messages.at(-1), language === 'zh-CN' ? '未配置表格' : 'Table is not configured');
      if (!dynamic) {
        assert.equal(calls[0][0], items);
        assert.equal(calls[0][1], context);
        assert.equal(calls[0][2], params);
        assert.equal(calls[0][2].path, '/projects/项目-😀/work_items');
      }
      assert.deepEqual(items, [{ id: '数据-😀', count: 12.5 }]);
    }
    const instance = chart(ibiz);
    const original = new RangeError('未知错误😀 " \\\n');
    Object.assign(instance, {
      state: { items: [] }, generator: {
        seriesGenerators: [], calcOptionsByData: async () => { throw original; },
      },
    });
    await assert.rejects(instance.calcOptions(), error => error === original);
    assert.equal(messages.length, 2, 'Dynamic errors do not become configuration hints');
    const values = [{ count: 1 }, { count: 2 }];
    instance.parseItemsPercent(values);
    assert.deepEqual(values, [{ count: 1, srfpercent: '33.33%' }, { count: 2, srfpercent: '66.67%' }]);
    assert.equal(translatePlmLabel(original.message, language), original.message);
  });

  test(`L02 stage shortcuts retain dates, field values and formats (${language})`, () => {
    const ibiz = host(language), fixture = stage(ibiz);
    const picker = fixture.picker();
    assert.deepEqual(plain(picker.props.shortcuts.map(item => item.text)),
      language === 'zh-CN' ? ['今天', '明天', '下周'] : ['Today', 'Tomorrow', 'Next Week']);
    assert.equal(fixture.text(), language === 'zh-CN'
      ? '业务状态-🧪 设置日期' : '业务状态-🧪 Set Date');
    for (const [index, days] of [0, 1, 7].entries()) {
      const before = Date.now();
      const value = picker.props.shortcuts[index].value();
      const after = Date.now();
      assert.ok(value.getTime() >= before + days * 86400000);
      assert.ok(value.getTime() <= after + days * 86400000);
    }
    picker.props.onChange(new Date(2026, 11, 5, 12, 34, 56));
    assert.equal(fixture.rows[0].operated_time, '2026-12-05 12:34:56');
    assert.equal(fixture.rows[0].id, '阶段-😀');
    assert.equal(fixture.rows[0].pname, '业务状态-🧪');
    assert.equal(picker.props.placeholder, '中文-business-placeholder');
    assert.equal(picker.props.type, 'date');
    assert.equal(picker.props['disabled-date'](new Date(2027, 0, 1)), true);
    picker.props.onChange(null);
    assert.equal(fixture.rows[0].operated_time, null);
    assert.ok(fixture.formats.includes('YYYY-MM-DD HH:mm:ss'));
    assert.ok(fixture.formats.every(format =>
      ['YYYY-MM-DD HH:mm:ss', 'YYYY年MM月DD日'].includes(format)));
    fixture.controller.showMode = 'default';
    fixture.rows[0].operated_time = '2026-11-29 10:20:30';
    assert.ok(fixture.text().includes('2026年11月29日'));
    assert.equal(fixture.formats.at(-1), 'YYYY年MM月DD日');
    ibiz.i18n.getLang = () => language === 'zh-CN' ? 'en_GB' : 'zh-CN';
    assert.equal(picker.props.shortcuts[0].text, language === 'zh-CN' ? 'Today' : '今天');
  });
}
