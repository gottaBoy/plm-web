#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const logicName = 'create_and_relation_customer';

function property(object, name) {
  return object.properties.find(item => ts.isPropertyAssignment(item) &&
    (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === name);
}

function sourceLogic(model) {
  const matches = model.getAllPSAppDEUILogics.filter(item => item.codeName === logicName);
  assert.equal(matches.length, 1);
  const logic = matches[0];
  assert.deepEqual(logic.getPSDEUILogicParams.map(item => item.codeName),
    ['idea', 'view', 'dto', 'Default'], 'Only the reviewed unused form declaration may be removed');
  const nodes = JSON.stringify(logic.getPSDEUILogicNodes);
  assert.doesNotMatch(nodes, /"id":"form"|uiLogic(?:\.form\b|\[['"]form['"]\])/,
    'A referenced form parameter cannot be removed');
  const action = model.getAllPSAppDEUIActions.find(item => item.codeName === 'create_idea_and_relation_customer');
  assert.equal(action.uILogicAttachMode, 'AFTER');
  assert.equal(action.getPSAppDEUILogic.id, logicName);
  return logic;
}

export function syncIdeaCreateLogic(model, text) {
  const logic = sourceLogic(model);
  const source = ts.createSourceFile('idea.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  assert.equal(source.parseDiagnostics.length, 0);
  const matches = [];
  const visit = node => {
    if (ts.isObjectLiteralExpression(node)) {
      const name = property(node, 'codeName')?.initializer;
      if (name && ts.isStringLiteral(name) && name.text === logicName) matches.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.equal(matches.length, 1);
  const params = property(matches[0], 'deuilogicParams')?.initializer;
  assert.ok(params && ts.isArrayLiteralExpression(params));
  const names = params.elements.map(node => {
    assert.ok(ts.isObjectLiteralExpression(node));
    const name = property(node, 'codeName')?.initializer;
    assert.ok(name && ts.isStringLiteral(name));
    return name.text;
  });
  const expected = logic.getPSDEUILogicParams.map(item => item.codeName);
  if (JSON.stringify(names) === JSON.stringify(expected)) return text;
  assert.deepEqual(names, ['idea', 'view', 'dto', 'form', 'Default']);
  const form = params.elements[names.indexOf('form')];
  const end = form.end;
  assert.equal(text[end], ',');
  return text.slice(0, form.getFullStart()) + text.slice(end + 1);
}

export function main(argv = process.argv.slice(2)) {
  assert.ok(argv.length === 0 || (argv.length === 1 && ['--check', '--write'].includes(argv[0])));
  const file = path.join(project, 'src/publish/model/entities/idea.ts');
  const authority = path.resolve(project, '../plm/model/PSSYSAPPS/plmweb/PSAPPDATAENTITIES/idea.json');
  const current = fs.readFileSync(file, 'utf8');
  const generated = syncIdeaCreateLogic(JSON.parse(fs.readFileSync(authority, 'utf8')), current);
  if (argv[0] === '--write') fs.writeFileSync(file, generated);
  else assert.equal(current, generated, 'Run node tools/sync-idea-create-logic.mjs --write after the authority fix');
  console.log(JSON.stringify({ status: 'PASS', logic: logicName, changed: current !== generated }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
