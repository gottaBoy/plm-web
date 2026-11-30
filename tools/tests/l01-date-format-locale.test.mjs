import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const dictionary = JSON.parse(readFileSync(new URL('src/locale/en.json', root), 'utf8'));
const source = readFileSync(new URL('src/locale/model-locale.ts', root), 'utf8');
const adapter = {};
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
  },
}).outputText, {
  exports: adapter,
  require(name) {
    assert.equal(name, './en.json');
    return dictionary;
  },
});

const { localizePlmModel, normalizePlmLanguage } = adapter;

test('English language variants normalize before date-format localization', () => {
  for (const language of ['en', 'en-US', 'EN_gb']) {
    assert.equal(normalizePlmLanguage(language), 'en');
    assert.equal(
      localizePlmModel({ valueFormat: 'YYYY年MM月DD日' }, language).valueFormat,
      'YYYY-MM-DD',
    );
  }
  for (const language of ['zh-CN', 'zh', 'unknown', undefined]) {
    assert.equal(normalizePlmLanguage(language), 'zh-CN');
    assert.equal(
      localizePlmModel({ valueFormat: 'YYYY年MM月DD日' }, language).valueFormat,
      'YYYY年MM月DD日',
    );
  }
});

test('deep date metadata localizes only known formats in English', () => {
  const model = {
    id: '日期格式标识',
    codeName: '日期格式代码',
    valueFormat: 'YYYY年MM月DD日',
    dateTimeFormat: 'YYYY年MM月DD日 HH时mm分ss秒',
    nested: {
      format: 'YYYY年MM月DD日 HH:mm',
      TIMEFMT: 'YYYY年MM月DD日 HH:mm:ss',
      fields: [{
        id: 'field-id',
        codeName: 'field_code',
        valueFormat: 'YYYY年MM月DD日',
      }],
    },
  };
  const before = structuredClone(model);
  const localized = localizePlmModel(model, 'en-US');

  assert.equal(localized.valueFormat, 'YYYY-MM-DD');
  assert.equal(localized.dateTimeFormat, 'YYYY-MM-DD HH:mm:ss');
  assert.equal(localized.nested.format, 'YYYY-MM-DD HH:mm');
  assert.equal(localized.nested.TIMEFMT, 'YYYY-MM-DD HH:mm:ss');
  assert.equal(localized.nested.fields[0].valueFormat, 'YYYY-MM-DD');
  assert.equal(localized.id, model.id);
  assert.equal(localized.codeName, model.codeName);
  assert.deepEqual(model, before);
});

test('unknown formats, dynamic values, Unicode and API fields remain unchanged', () => {
  const behavior = () => 'unchanged';
  const model = {
    valueFormat: 'MM月DD日',
    dateTimeFormat: 'YYYY年MM月DD日 [业务]',
    format: '${dateFormat}',
    TIMEFMT: 'YYYY年MM月DD日 🙂 e\u0301',
    businessText: 'YYYY年MM月DD日',
    id: 'YYYY年MM月DD日',
    codeName: 'YYYY年MM月DD日',
    api: {
      path: '/api/日期格式',
      method: 'GET',
      valueFormat: '动态值',
      behavior,
    },
  };
  const localized = localizePlmModel(model, 'en');

  assert.equal(localized.valueFormat, model.valueFormat);
  assert.equal(localized.dateTimeFormat, model.dateTimeFormat);
  assert.equal(localized.format, model.format);
  assert.equal(localized.TIMEFMT, model.TIMEFMT);
  assert.equal(localized.businessText, model.businessText);
  assert.equal(localized.id, model.id);
  assert.equal(localized.codeName, model.codeName);
  assert.equal(localized.api.path, model.api.path);
  assert.equal(localized.api.method, model.api.method);
  assert.equal(localized.api.valueFormat, model.api.valueFormat);
  assert.equal(localized.api.behavior, behavior);
});

test('Chinese localization and non-string metadata stay unchanged', () => {
  const model = {
    valueFormat: 'YYYY年MM月DD日',
    dateTimeFormat: null,
    format: 42,
    TIMEFMT: { nested: 'YYYY年MM月DD日' },
  };
  const localized = localizePlmModel(model, 'zh-CN');
  assert.equal(JSON.stringify(localized), JSON.stringify(model));
  assert.equal(JSON.stringify(localizePlmModel(model, 'en')), JSON.stringify({
    valueFormat: 'YYYY-MM-DD',
    dateTimeFormat: null,
    format: 42,
    TIMEFMT: { nested: 'YYYY年MM月DD日' },
  }));
});
