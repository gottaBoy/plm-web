import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

// PLM_LOCALE_SOURCE_REF replays the committed adapter and models with this dictionary.
// PLM_LOCALE_DICTIONARY_REF separately selects a dictionary for the negative control.
const root = new URL('../../', import.meta.url);
const sourceRef = process.env.PLM_LOCALE_SOURCE_REF;
function read(relative, ref = sourceRef) {
  return ref
    ? execFileSync('git', ['show', `${ref}:${relative}`], {
      cwd: fileURLToPath(root),
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    })
    : fs.readFileSync(new URL(relative, root), 'utf8');
}
const dictionarySource = read('src/locale/en.json',
  process.env.PLM_LOCALE_DICTIONARY_REF || null);
const dictionary = JSON.parse(dictionarySource);
const plain = value => JSON.parse(JSON.stringify(value));
const cache = new Map();

function execute(relative) {
  const compiled = ts.transpileModule(read(relative), {
    fileName: relative,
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
  }, { filename: relative });
  return exports;
}

const { displayKeys, localizePlmModel, translatePlmLabel } =
  execute('src/locale/model-locale.ts');
const dateFormatKeys = new Set(['valueFormat', 'dateTimeFormat', 'format', 'TIMEFMT']);
const englishDateFormats = new Map([
  ['YYYY年MM月DD日', 'YYYY-MM-DD'],
  ['YYYY年MM月DD日 HH:mm', 'YYYY-MM-DD HH:mm'],
  ['YYYY年MM月DD日 HH:mm:ss', 'YYYY-MM-DD HH:mm:ss'],
  ['YYYY年MM月DD日 HH时mm分', 'YYYY-MM-DD HH:mm'],
  ['YYYY年MM月DD日 HH时mm分ss秒', 'YYYY-MM-DD HH:mm:ss'],
]);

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

function objects(value) {
  return value && typeof value === 'object'
    ? [value, ...Object.values(value).flatMap(objects)] : [];
}

function displayOnly(source, translated) {
  assert.deepEqual(Object.keys(translated), Object.keys(source));
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === 'object') {
      displayOnly(value, translated[key]);
    } else {
      const expected = displayKeys.has(key) && typeof value === 'string'
        ? translatePlmLabel(value, 'en')
        : dateFormatKeys.has(key) && typeof value === 'string'
          ? englishDateFormats.get(value) || value
          : value;
      assert.equal(translated[key], expected, `Unexpected change to ${key}`);
    }
  }
}

function actual(relative, property, original, expected) {
  const matches = objects(model(relative)).filter(item => item[property] === original);
  assert.ok(matches.length, `Missing actual ${property} in ${relative}: ${original}`);
  for (const source of matches) {
    const before = plain(source);
    for (const language of ['en', 'en-US', 'en_GB']) {
      const english = localizePlmModel(source, language);
      assert.equal(english[property], expected);
      displayOnly(source, english);
    }
    for (const language of ['zh-CN', 'zh', 'zh_TW']) {
      assert.deepEqual(plain(localizePlmModel(source, language)), before);
    }
    assert.deepEqual(plain(source), before);
  }
  return matches;
}

test('attention descriptions preserve mention-only, important and all notification modes', () => {
  const relative = 'code-list/base-attention-type';
  for (const [value, original, expected] of [
    ['10', '不关注，只有当评论中有人@提及时接收通知',
      'Do not follow; receive notifications only when mentioned in comments'],
    ['20', '保持关注，只有当评论中有人@提及时接收通知',
      'Keep following; receive notifications only when mentioned in comments'],
    ['30', '保持关注，接收重要的操作通知，如@我，状态变更',
      'Keep following; receive important notifications such as mentions and status changes'],
    ['40', '保持关注并接收所有的通知',
      'Keep following and receive all notifications'],
  ]) {
    const [item] = actual(relative, 'tooltip', original, expected);
    assert.equal(item.value, value);
    assert.equal(item.id, `item_${value}`);
  }
  const source = model(relative);
  const english = localizePlmModel(source, 'en');
  displayOnly(source, english);
  assert.deepEqual(plain(english.codeItems.map(item => item.value)), ['10', '20', '30', '40']);
  assert.equal(english.appDataEntityId, 'plmweb.attention');
});

test('visibility descriptions retain organization scope and stable public/private values', () => {
  const relative = 'code-list/visibility';
  actual(relative, 'tooltip', '仅成员可见及编辑', 'Only members can view and edit');
  actual(relative, 'tooltip', '组织全部成员可见，仅成员可编辑',
    'All organization members can view; only members can edit');
  const source = model(relative);
  const english = localizePlmModel(source, 'en');
  displayOnly(source, english);
  assert.deepEqual(plain(english.codeItems.map(item => item.value)), ['private', 'public']);
  assert.equal(english.id, 'plmweb.visibility');
});

test('password validation and prompts localize without changing field IDs or accepted passwords', () => {
  const relative = 'views/user-account-view';
  const rules = actual(relative, 'ruleInfo',
    '密码格式不正确：长度为 6 至 18 位，至少包含字母和数字',
    'Invalid password: use 6 to 18 characters, including at least one letter and one number');
  assert.equal(rules.length, 2);
  for (const [id, original, expected] of [
    ['old_password', '请输入旧密码', 'Enter your current password'],
    ['new_password', '请输入新密码', 'Enter a new password'],
    ['sure_password', '请再次输入新密码', 'Enter the new password again'],
  ]) {
    const [editor] = actual(relative, 'placeHolder', original, expected);
    assert.equal(editor.id, id);
    assert.equal(editor.editorType, 'PASSWORD');
  }
  for (const source of rules) {
    const english = localizePlmModel(source, 'en');
    assert.equal(english.regExCode, source.regExCode);
    assert.equal(english.enableBackend, true);
    assert.equal(english.enableFront, true);
    for (const [password, accepted] of [
      ['abc123', true], ['a1!@#$', true], ['a1'.repeat(9), true],
      ['abc12', false], ['a1'.repeat(10), false],
      ['abcdef', false], ['123456', false], ['ab 123', false],
    ]) {
      assert.equal(new RegExp(source.regExCode).test(password), accepted);
      assert.equal(new RegExp(english.regExCode).test(password), accepted);
    }
  }
});

test('notification reset copy preserves native remove action and confirmation requirement', () => {
  const relative = 'entities/notify-setting';
  const [action] = actual(relative, 'confirmMsg', '确认还原默认设置?',
    'Restore the default settings?');
  actual(relative, 'caption', '还原默认设置', 'Restore Default Settings');
  actual('views/notify-setting-config-view', 'tooltip',
    '还原默认设置', 'Restore Default Settings');
  assert.equal(action.id, 'reset@notify_setting');
  assert.equal(action.appDEMethodId, 'remove');
  assert.equal(action.enableConfirm, true);
  assert.equal(action.reloadData, true);
});

test('member position and resource result messages retain action and privilege bindings', () => {
  for (const [entity, original, expected, method] of [
    ['discuss-member', '成功变更职位', 'Position updated', 'choose_position'],
    ['library-member', '职位变更成功', 'Position updated', 'change_position'],
    ['insight-member', '职位成功变更', 'Position updated', 'choose_position'],
    ['portfolio', '资源成员设置成功', 'Resource members updated', 'resource_setting'],
  ]) {
    for (const action of actual(`entities/${entity}`, 'successMsg', original, expected)) {
      assert.equal(action.appDEMethodId, method);
      assert.equal(action.uiactionMode, 'BACKEND');
    }
  }
  actual('entities/discuss-member', 'tooltip', '变更选中成员的职位',
    "Change the selected members' positions");
  actual('entities/library-member', 'tooltip', '变更选中成员职位',
    "Change Selected Members' Positions");
  const memberMethods = {
    'add_member@member': 'create_member',
    'add_member_position@member': 'add_member_position',
  };
  for (const action of actual('entities/member', 'successMsg',
    '添加成员成功！', 'Members added successfully')) {
    assert.equal(action.appDEMethodId, memberMethods[action.id]);
  }
  const [editor] = actual('views/member-all-resource-mpick-up-grid-view', 'placeHolder',
    '请输入查询姓名', 'Search by name');
  assert.equal(editor.id, 'n_name_like');
});

test('document job messages distinguish created tasks and parsing in progress from completion', () => {
  for (const [original, expected, method] of [
    ['已建立文档重新切片任务', 'Document rechunking task created', 'async_rechunk'],
    ['已建立文档重新索引任务', 'Document reindexing task created', 'async_reindex'],
    ['已建立文档解析任务', 'Document parsing task created', 'reparse'],
  ]) {
    const [action] = actual('entities/ai-kb-document', 'successMsg', original, expected);
    assert.equal(action.appDEMethodId, method);
    assert.equal(action.uiactionMode, 'BACKEND');
  }
  const [parsing] = actual('entities/ai-kb-document-sync', 'successMsg',
    '空间文档解析中...', 'Parsing space documents...');
  assert.equal(parsing.appDEMethodId, 'async_space_parse');
  assert.equal(parsing.asyncAction, true);
});

test('test execution and irreversible deletion messages preserve lifecycle and history semantics', () => {
  const [reset] = actual('entities/run', 'confirmMsg',
    '确认将该执行用例重置为未测吗？', 'Reset this test execution to untested?');
  actual('entities/run', 'successMsg', '重置完成', 'Reset complete');
  actual('entities/run', 'successMsg', '设置执行人成功', 'Executor assigned');
  actual('entities/run', 'successMsg', '设置执行结果成功', 'Execution result updated');
  assert.equal(reset.appDEMethodId, 'reset_not_test');
  assert.equal(reset.enableConfirm, true);
  assert.equal(reset.deopprivId, 'update');
  actual('entities/insight-report', 'confirmMsg',
    '确认删除选中报表吗？ 报表一旦删除无法找回。',
    'Delete the selected reports? Deleted reports cannot be recovered.');
  const [review] = actual('entities/review', 'confirmMsg',
    '确认删除评审吗？ 评审删除后不可恢复，用例会保留评审记录。',
    'Delete this review? It cannot be recovered. Test cases will retain their review records.');
  assert.equal(review.appDEMethodId, 'remove');
  assert.equal(review.deopprivId, 'update');
  assert.equal(review.enableConfirm, true);
});

test('export headings localize while preserving field bindings, units and format masks', () => {
  for (const [view, original, expected, field, format] of [
    ['login-log-grid-view', '登录时间', 'Login Time', 'auth_time', 'YYYY-MM-DD HH:mm:ss'],
    ['login-log-grid-view', 'IP地址', 'IP Address', 'ip'],
    ['login-log-grid-view', '客户端', 'Client', 'user_agent'],
    ['login-log-grid-view', '认证结果', 'Authentication Result', 'auth_code'],
    ['psde-notify-event-hook-grid-view', '通知方式', 'Notification Method', 'msgtype'],
    ['resource-member-binding-grid-view', '天容量', 'Daily Capacity', 'day_capacity'],
    ['workload-group-member-grid-view', '时长', 'Duration', 'duration', '#0.0'],
    ['work-item-bug-state-statement', '百分比', 'Percentage', 'rep_percent_value'],
    ['article-page-my-favorite-page-grid-view', '发布主题', 'Published Title', 'publish_name'],
    ['article-page-my-favorite-page-grid-view', '收藏时间', 'Favorited Time', 'update_time',
      'YYYY年MM月DD日'],
    ['article-page-shared-grid-view', '有效期', 'Validity Period', 'expiration_date', 'YYYY-MM-DD'],
  ]) {
    for (const source of actual(`views/${view}`, 'excelCaption', original, expected)) {
      assert.equal(source.appDEFieldId, field);
      if (format) assert.equal(source.valueFormat, format);
    }
  }
});

test('knowledge and AI labels retain native fields, actions and navigation', () => {
  for (const [view, original, expected, field] of [
    ['ai-kb-tag-nested-grid-view', '标签值', 'Tag Value', 'value'],
    ['ai-tool-grid-view', '工具标记', 'Tool Tag', 'tool_tag'],
    ['ai-tool-grid-view', '超时时间', 'Timeout', 'timeout'],
    ['ai-tool-grid-view', 'HTTP 方法', 'HTTP Method', 'api_method'],
    ['ai-agent-conversation-grid-view', '会话标题', 'Conversation Title', 'title'],
  ]) {
    for (const source of actual(`views/${view}`, 'excelCaption', original, expected)) {
      assert.equal(source.appDEFieldId, field);
    }
  }
  const [knowledge] = actual('views/ai-knowledge-base-index-view', 'tooltip',
    '知识库信息', 'Knowledge Base Information');
  assert.equal(knowledge.uiactionId, 'open_kb_doc_info_view@ai_knowledge_base');
  assert.equal(knowledge.uiactionTarget, 'SINGLEKEY');
  const [newWindow] = actual('entities/insight-view', 'tooltip',
    ' 新窗口打开', ' Open in New Window');
  assert.equal(newWindow.id, 'open_new@insight_view');
  assert.equal(newWindow.frontProcessType, 'OPENHTMLPAGE');
  assert.equal(newWindow.htmlPageUrl, model('entities/insight-view').appDEUIActions
    .find(action => action.id === newWindow.id).htmlPageUrl);
});

test('published-version filter and restore labels preserve version selection and action IDs', () => {
  const [filter] = actual('views/page-version-list-exp-view', 'placeHolder',
    '仅显示已发布版本', 'Show published versions only');
  assert.equal(filter.id, 'field_switch');
  const [restore] = actual('views/article-page-show-version-view', 'tooltip',
    '恢复此版本', 'Restore This Version');
  assert.equal(restore.uiactionId, 'recover_version_refresh@article_page');
});

test('real entity API routes, request methods, payloads and response types stay identical', () => {
  for (const entity of ['notify-setting', 'run', 'review', 'portfolio',
    'ai-kb-document', 'ai-kb-document-sync']) {
    const methods = model(`entities/${entity}`).appDEMethods;
    assert.ok(methods.length > 0);
    assert.ok(methods.some(method => method.requestPath));
    for (const language of ['zh-CN', 'en', 'en-US']) {
      assert.deepEqual(plain(localizePlmModel(methods, language)), plain(methods));
    }
  }
});

test('Unicode data, stored keys and unknown dynamic messages are not rewritten', () => {
  const unicode = '中文 \u{1f642} e\u0301 "引号" \'单引号\' \\路径\n下一行';
  const source = freeze({
    caption: '认证结果',
    id: '认证结果',
    codeName: '有效期',
    value: '还原默认设置',
    key: '通知方式',
    state: '重置完成',
    requestPath: '/spaces/组织/article_pages/认证结果/comments',
    scriptCode: `return ${JSON.stringify(unicode)};`,
    body: unicode,
    records: [{ name: '登录时间', id: unicode, content: unicode }],
  });
  const before = plain(source);
  const english = plain(localizePlmModel(source, 'en'));
  assert.deepEqual(english, { ...before, caption: 'Authentication Result' });
  assert.deepEqual(plain(localizePlmModel(source, 'zh-CN')), before);
  assert.deepEqual(plain(source), before);
  for (const value of [unicode, '无法载入记录：自有🙂', 'Custom API error: 自有🙂',
    '用户自定义的状态', '登录时间 ', '/spaces/组织/article_pages']) {
    assert.equal(translatePlmLabel(value, 'en'), value);
    assert.equal(translatePlmLabel(value, 'zh-CN'), value);
  }
});

test('the locale dictionary has unique exact keys and nonempty translations', () => {
  const tree = ts.createSourceFile('dictionary.ts', `const labels = ${dictionarySource}`,
    ts.ScriptTarget.Latest, true);
  assert.equal(tree.parseDiagnostics.length, 0);
  const properties = tree.statements[0].declarationList.declarations[0].initializer.properties;
  const keys = properties.map(property => property.name.text);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(keys, Object.keys(dictionary));
  for (const value of Object.values(dictionary)) {
    assert.equal(typeof value, 'string');
    assert.ok(value.trim().length > 0);
  }
});
