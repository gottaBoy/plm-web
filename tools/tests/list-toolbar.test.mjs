import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import postcss from 'postcss';

test('existing list toolbar declarations stay intact and new sizing is customer-only on mobile', () => {
  const source = readFileSync(new URL('../../src/runtime/list-toolbar.css', import.meta.url), 'utf8');
  const style = postcss.parse(source);
  assert.equal(style.nodes.length, 1);
  assert.equal(style.nodes[0].type, 'atrule');
  assert.equal(style.nodes[0].name, 'media');
  assert.equal(style.nodes[0].params, '(max-width: 767px)');
  const coreViews = ['product', 'project', 'library', 'space'];
  const sharedRules = [];
  const customerRules = [];
  style.walkRules(rule => {
    if (coreViews.every(name => rule.selector.includes(`.ibiz-view--${name}_all_grid_view`))) {
      assert.ok(rule.selector.includes('.ibiz-view--customer_all_grid_view'));
      sharedRules.push(Object.fromEntries(
        rule.nodes.map(declaration => [declaration.prop, declaration.value]),
      ));
    } else {
      assert.match(rule.selector, /^\.ibiz-view--customer_all_grid_view\s/);
      for (const name of coreViews) {
        assert.equal(rule.selector.includes(`.ibiz-view--${name}_all_grid_view`), false);
      }
      customerRules.push(rule);
    }
  });
  assert.deepEqual(sharedRules, [
    { height: 'auto', 'min-height': '64px', padding: '8px 0' },
    { height: 'auto', 'flex-wrap': 'wrap', gap: '8px' },
    { flex: '0 0 100%', 'min-width': '0', height: 'auto' },
    { height: 'auto', 'flex-wrap': 'wrap', gap: '8px', overflow: 'visible' },
    { flex: '1 0 100%', 'min-width': '0', height: 'auto' },
    { height: 'auto', overflow: 'visible' },
    { 'flex-shrink': '0' },
  ]);
  assert.ok(customerRules.length > 0);
  style.walkDecls(declaration => assert.equal(Boolean(declaration.important), false));
  assert.doesNotMatch(source, /position\s*:|font-size\s*:|100(?:d|s|l)?vh/);
  const main = readFileSync(new URL('../../src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /import '\.\/runtime\/list-toolbar\.css';/);
});
