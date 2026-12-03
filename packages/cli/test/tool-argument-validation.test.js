import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { validateArguments } from '../src/command-specs/helpers.js';

const schemas = (name) => JSON.parse(readFileSync(new URL(`../../../server/lib/tools/schemas/${name}.json`, import.meta.url)));
const database = schemas('database').find((tool) => tool.name === 'LOCAL_NOTIS_DATABASE_UPSERT_DATABASE').input_schema;
const threads = schemas('threads').find((tool) => tool.name === 'LOCAL_NOTIS_CONTROL_THREADS').input_schema;

test('database main-view dry run rejects reserved nested parameters before a write', () => {
  for (const param of ['record', 'assistantThread', 'authToken', 'JWT', 'api_Key']) {
    assert.ok(validateArguments(database, { operation: 'create', main_view: { space_id: '00000000-0000-4000-8000-000000000001', param } }).length, param);
  }
  assert.deepEqual(validateArguments(database, { operation: 'create', main_view: { space_id: '00000000-0000-4000-8000-000000000001', param: 'entry' } }), []);
});

test('thread dry run refuses fields belonging to a different operation', () => {
  const send = { action: 'send', row_id: '00000000-0000-4000-8000-000000000001', instructions: 'Continue the same work.', request_id: 'validation-fixture' };
  assert.deepEqual(validateArguments(threads, send), []);
  assert.ok(validateArguments(threads, { ...send, agent_id: 'saved-owner' }).length);
  assert.ok(validateArguments(threads, { action: 'send' }).length);
  assert.deepEqual(validateArguments(threads, { action: 'create', instructions: 'Run a scoped check.' }), []); // Runtime may derive a write request key.
});

test('nested unions, required values and formats are validated without changing arguments', () => {
  const schema = { type: 'object', properties: { target: { anyOf: [{ type: 'null' }, { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, limit: { type: 'integer', minimum: 1 } }, required: ['id'], additionalProperties: false }] } }, required: ['target'] };
  for (const target of [{}, { id: 'not-a-uuid' }, { id: '00000000-0000-4000-8000-000000000001', limit: 0 }, { id: '00000000-0000-4000-8000-000000000001', extra: true }]) {
    const args = { target }; const snapshot = structuredClone(args);
    assert.ok(validateArguments(schema, args).length, JSON.stringify(args));
    assert.deepEqual(args, snapshot);
  }
  assert.deepEqual(validateArguments(schema, { target: null }), []);
  assert.deepEqual(validateArguments(schema, { target: { id: '00000000-0000-4000-8000-000000000001', limit: 2 } }), []);
});

test('an unsupported schema is not labelled valid by a dry run', () => {
  for (const constraint of [{ $ref: '#/$defs/absent' }, { type: 'string', format: 'unregistered-format' }, { type: 'string', inventedKeyword: true }]) {
    assert.ok(validateArguments({ type: 'object', properties: { value: constraint } }, { value: 'fixture' }).length);
  }
});

test('every editable tool schema compiles with supported native annotations', () => {
  const directory = new URL('../../../server/lib/tools/schemas/', import.meta.url);
  let checked = 0;
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.json'))) {
    for (const tool of JSON.parse(readFileSync(new URL(file, directory)))) {
      assert.ok(Object.hasOwn(tool, 'input_schema'), `${file}: ${tool.name} has no input schema`);
      assert.ok(typeof tool.input_schema === 'boolean' || (tool.input_schema !== null
        && typeof tool.input_schema === 'object' && !Array.isArray(tool.input_schema)),
      `${file}: ${tool.name} has an invalid input schema`);
      const errors = validateArguments(tool.input_schema, {});
      assert.ok(!errors.some((error) => error.includes('Tool schema could not be validated')),
        `${file}: ${tool.name} could not compile`);
      checked += 1;
    }
  }
  assert.ok(checked > 0, 'No editable tool schemas were checked');
});

// Captured public GitHub PR tool schema: optional head_repo uses repo.nwo.
const githubPullRequest = JSON.parse(readFileSync(new URL('./fixtures/github-create-pull-request-schema.json', import.meta.url)));
const githubPullRequestArgs = { owner: 'octocat', repo: 'Hello-World', head: 'fix', base: 'beta', title: 'Fixture only', draft: true };

test('GitHub PR dry run validates its current schema when head_repo is omitted or supplied', () => {
  for (const headRepo of [undefined, 'octocat/Hello-World', 'Owner.Name/repo_name-1.2', 'a/b', '..owner/repo..']) {
    const args = { ...githubPullRequestArgs, ...(headRepo === undefined ? {} : { head_repo: headRepo }) };
    const snapshot = structuredClone(args);
    assert.deepEqual(validateArguments(githubPullRequest, args), [], String(headRepo));
    assert.deepEqual(args, snapshot);
  }
});

test('GitHub PR dry run refuses malformed repository locators and wrong value types', () => {
  for (const headRepo of ['', 'owner', '/repo', 'owner/', 'owner/repo/extra', './repo', '../repo', 'owner/.', 'owner/..',
    'owner/repo ', ' owner/repo', 'owner/repo\n', 'owner/repo\r', 'owner/repo\t', 'owner/repo\0',
    'owner\\repo', 'https://github.com/owner/repo', 'owner/répo', 'owner/repo?ref=main', null, 123, [], {}]) {
    const args = { ...githubPullRequestArgs, head_repo: headRepo };
    const snapshot = structuredClone(args);
    const errors = validateArguments(githubPullRequest, args);
    assert.ok(errors.some((error) => error.includes('/head_repo')), JSON.stringify({ headRepo, errors }));
    assert.ok(!errors.some((error) => error.includes('Tool schema could not be validated')));
    assert.deepEqual(args, snapshot);
  }
});

test('supporting repo.nwo preserves other PR schema constraints without coercing arguments', () => {
  for (const change of [{ draft: 'true' }, { issue: '42' }, { owner: 1 }]) {
    const args = { ...githubPullRequestArgs, ...change };
    const snapshot = structuredClone(args);
    assert.ok(validateArguments(githubPullRequest, args).length, JSON.stringify(change));
    assert.deepEqual(args, snapshot);
  }
  const { base, ...missingBase } = githubPullRequestArgs;
  assert.ok(validateArguments(githubPullRequest, missingBase).some((error) => error.includes('base')));
});

test('unsupported optional schema constraints still fail compilation even when omitted', () => {
  for (const constraint of [{ $ref: '#/$defs/absent' }, { type: 'string', format: 'unregistered-format' }, { type: 'string', inventedKeyword: true }]) {
    assert.deepEqual(validateArguments({ type: 'object', properties: { value: constraint } }, {}),
      ['Tool schema could not be validated; inspect the current schema.']);
  }
});
