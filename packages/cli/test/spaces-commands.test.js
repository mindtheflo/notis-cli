import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spacesCommandSpecs } from '../src/command-specs/spaces.js';
import { appFilesDigest, spacePublicationIntent } from '../src/runtime/app-platform.js';
import { buildSpaceArtifact } from '../src/runtime/space-platform.js';
import * as renderer from '../../view-renderer/src/index.js';

function context(path, options = {}, args = {}) {
  const spec = spacesCommandSpecs.find(value => value.command_path.join(' ') === path);
  assert.ok(spec);
  return { spec, options, args, globalOptions: {}, runtime: { credentialKind: 'env', profileName: 'spaces-unit-only',
    jwt: 'fixture-not-a-real-credential', apiBase: 'https://fixture.invalid', timeoutMs: 1000, cliVersion: 'fixture' },
    output: { emitSuccess: value => value } };
}

test('navigation binding is a source-revision edit, and null removes only the draft binding', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => { calls.push({ url, body: JSON.parse(request.body) }); return new Response('{"valid":true}'); });
  for (const target of ['{"space_id":"destination","document_id":"exact-record"}', 'null']) {
    const ctx = context('spaces navigation bind', { alias: 'history', target, revision: '2', dryRun: true }, { spaceId: 'source' });
    const result = await ctx.spec.handler(ctx);
    assert.deepEqual(calls.at(-1), { url: 'https://fixture.invalid/portal_spaces/navigation-binding',
      body: { space_id: 'source', alias: 'history', target: JSON.parse(target), revision: 2, dry_run: true } });
    assert.equal(result.meta.mutating, false);
  }
  assert.equal(calls.length, 2);
});

test('Space-side resource inclusion is gone without an alias; links belong to each resource', () => {
  const paths = spacesCommandSpecs.map(spec => spec.command_path.join(' '));
  assert.equal(paths.includes('spaces resources include'), false);
  assert.equal(spacesCommandSpecs.some(spec => spec.deprecated_alias_for === 'spaces resources include'), false);
  assert.equal(spacesCommandSpecs.some(spec => spec.backend_call?.path === '/portal_spaces/resource-include'), false);
  assert.ok(paths.includes('spaces resources name'));
});

test('pre-source resource names use exact bindings with dry-run write boundaries', async t => {
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,request)=>{calls.push({url,body:JSON.parse(request.body)});return new Response('{"valid":true}');});
  const naming=context('spaces resources name',{alias:'weekly-report',revision:'4',dryRun:true},{spaceId:'destination',bindingId:'exact-binding'});
  const result=await naming.spec.handler(naming);
  assert.deepEqual(calls[0],{url:'https://fixture.invalid/portal_spaces/resource-name',body:{space_id:'destination',binding_id:'exact-binding',alias:'weekly-report',revision:4,dry_run:true}});
  assert.equal(result.meta.mutating,false);
  for(const patch of [{revision:'-1'},{alias:'../private'},{revision:undefined}]) {
    const bad=context('spaces resources name',{...naming.options,...patch},naming.args);
    assert.throws(()=>bad.spec.handler(bad));
  }
  assert.equal(calls.length,1);
});

test('named CLI action sends only declared inputs, exact revision/context and stable key through versioned transport', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    calls.push({ url, request });
    return new Response(JSON.stringify({ receipt_id: 'receipt', status: 'succeeded' }), { status: 200 });
  });
  const ctx = context('spaces action', { revision: '3', inputs: '{"text":"hello"}', requestId: 'stable-intent', record: 'record-1', dryRun: true },
    { spaceId: 'space-1', actionId: 'send' });
  const result = await ctx.spec.handler(ctx);
  assert.equal(calls[0].url, 'https://fixture.invalid/portal_spaces/action');
  assert.equal(calls[0].request.headers['X-Notis-Spaces-Protocol'], '2');
  assert.deepEqual(JSON.parse(calls[0].request.body), { space_id: 'space-1', action_id: 'send', revision: 3,
    inputs: { text: 'hello' }, request_id: 'stable-intent', document_id: 'record-1', dry_run: true });
  assert.equal(result.meta.mutating, false);
});

test('execution requires a retained intent key, a revision and object inputs before any request', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Must not request'); });
  for (const options of [{ revision: '1' }, { revision: 'nan', requestId: 'x' }, { revision: '1', inputs: '[]', requestId: 'x' },
    { revision: '1', schemaRevision: '-1', requestId: 'x' }]) {
    const ctx = context('spaces action', options, { spaceId: 'space-1', actionId: 'run' });
    assert.throws(() => ctx.spec.handler(ctx));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('native writes carry schema revision separately from the declared template inputs', async t => {
  let request;
  t.mock.method(globalThis, 'fetch', async (_url, value) => { request = JSON.parse(value.body); return new Response('{}'); });
  const ctx = context('spaces action', { revision: '4', schemaRevision: '7', inputs: '{"request":{"columns":{"title":"New"}}}', requestId: 'insert-1' },
    { spaceId: 'space-1', actionId: 'insert' });
  await ctx.spec.handler(ctx);
  assert.equal(request.revision, 4); assert.equal(request.schema_revision, 7);
  assert.deepEqual(request.inputs, { request: { columns: { title: 'New' } } });
});

test('Space and grant discovery stay on their scoped read routes', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    calls.push({ url, method: request.method });
    return new Response('{}', { status: 200 });
  });
  for (const name of ['spaces list', 'spaces get', 'spaces grants list']) {
    const ctx = context(name, { record: 'record-1' }, { spaceId: 'space-1' });
    await ctx.spec.handler(ctx);
  }
  assert.deepEqual(calls, [
    { url: 'https://fixture.invalid/portal_spaces/list', method: 'GET' },
    { url: 'https://fixture.invalid/portal_spaces/get?space_id=space-1&document_id=record-1', method: 'GET' },
    { url: 'https://fixture.invalid/portal_spaces/grants?space_id=space-1&document_id=record-1', method: 'GET' },
  ]);
});

async function sourceFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'notis-space-publish-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  mkdirSync(join(root, 'node_modules'));
  symlinkSync(join(repo, 'packages/sdk/node_modules/typescript'), join(root, 'node_modules/typescript'), 'dir');
  writeFileSync(join(root, 'package.json'), '{"name":"source-fixture","type":"module"}');
  writeFileSync(join(root, 'notis.config.ts'), "export default {spaces:{one:{definition:'one.ts'}}};");
  writeFileSync(join(root, 'one.ts'), "export default {name:'One',icon:'phosphor:cube'};");
  await buildSpaceArtifact(root, 'one', { stdio: 'pipe', refreshSdk: false });
  return root;
}

test('a deploy whose server step got no answer says the network cause and resumes under the same request ID', async t => {
  // Nov 2026: dashboard agents saw a bare "fetch failed" from verify and deploy, with nothing saying what to do next.
  const root = await sourceFixture(t), calls = [];
  let dropped = true;
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body); calls.push({ url, body, dispatcher: request.dispatcher });
    if (url.endsWith('/source-verify')) return new Response(JSON.stringify({ valid: true, actor_id: 'fixture-user',
      space_id: body.space_id, revision: 0, bindings: {}, reuse_grants: body.reuse_grants,
      source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files) }));
    if (dropped) throw new TypeError('fetch failed', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) });
    return new Response('{"published_revision":1,"replayed":true}');
  });
  const progress = [];
  const ctx = context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'intent' }, { dir: root });
  ctx.output.emitProgress = value => progress.push(value.phase);
  ctx.runtime.retry = false;
  await assert.rejects(ctx.spec.handler(ctx), error => {
    assert.equal(error.code, 'network_error');
    assert.match(error.message, /\/portal_spaces\/source-publish failed before https:\/\/fixture\.invalid answered: fetch failed \(UND_ERR_SOCKET\)/);
    assert.match(error.message, /run the same notis spaces deploy command again \(same folder and options\) with --request-id intent; it resumes this release and never publishes it twice\./);
    assert.equal(error.details.cause_code, 'UND_ERR_SOCKET');
    assert.equal(error.details.request_id_to_reuse, 'intent');
    assert.deepEqual(error.hints[0], { command: '--request-id intent', reason: 'Add to the same notis spaces deploy command to resume this release' });
    return true;
  });
  assert.deepEqual(progress, ['source-verify', 'render', 'source-publish'], 'each step is announced before it starts');
  assert.ok(calls.every(call => call.dispatcher), 'every request carries the dispatcher without the hidden 300 s limits');
  dropped = false;
  const result = await ctx.spec.handler(ctx);
  assert.equal(result.data.replayed, true);
  assert.equal(calls.filter(call => call.url.endsWith('/source-verify')).length, 1, 'the retry resumes, it does not verify again');
  const verify = context('spaces verify', { space: 'one', spaceId: 'fixture-space' }, { dir: root });
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }) }); });
  await assert.rejects(verify.spec.handler(verify), /\(ENOTFOUND\).* Nothing was published: run the same notis spaces verify command again\./);
});

test('interrupted source deployment keeps the original verification CAS and exact bytes on retry', async t => {
  const root = await sourceFixture(t), calls = [];
  let lost = true;
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body); calls.push({ url, body, headers: request.headers });
    if (url.endsWith('/source-verify')) return new Response(JSON.stringify({ valid: true, actor_id: 'fixture-user',
      space_id: body.space_id, revision: 0, bindings: {}, reuse_grants: body.reuse_grants,
      source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files) }));
    if (lost) return new Response('{"message":"reply lost"}', { status: 503 });
    return new Response('{"published_revision":1,"replayed":true}');
  });
  const ctx = context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'intent' }, { dir: root });
  await assert.rejects(ctx.spec.handler(ctx));
  lost = false;
  const result = await ctx.spec.handler(ctx);
  assert.equal(result.data.replayed, true);
  assert.equal(calls.filter(call => call.url.endsWith('/source-verify')).length, 1);
  for (const call of calls.filter(call => call.url.endsWith('/source-publish'))) {
    assert.equal(call.body.verification.revision, 0);
    assert.equal(call.body.request_id, 'intent');
    assert.equal(call.headers['X-Notis-Spaces-Protocol'], '2');
  }
  const before = calls.length;
  writeFileSync(join(root, 'one.ts'), "export default {name:'New intent',icon:'phosphor:cube'};");
  await buildSpaceArtifact(root, 'one', { stdio: 'pipe', refreshSdk: false });
  await assert.rejects(ctx.spec.handler(ctx), /different source/);
  assert.equal(calls.length, before);
});

test('source verification and deploy dry-run never upload or publish', async t => {
  const root = await sourceFixture(t), calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body); calls.push(url);
    return new Response(JSON.stringify({ valid: true, actor_id: 'fixture-user', space_id: body.space_id, revision: 0,
      bindings: {}, reuse_grants: {}, source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files) }));
  });
  for (const name of ['spaces verify', 'spaces deploy']) {
    const ctx = context(name, { space: 'one', spaceId: 'fixture-space', requestId: 'dry-intent', dryRun: true }, { dir: root });
    const result = await ctx.spec.handler(ctx);
    assert.equal(result.meta.mutating, false);
  }
  assert.ok(calls.every(url => url.endsWith('/source-verify')));
});

test('reuse-grants-only is carried by verify/preview/deploy and pinned on request-id replay', async t => {
  const root = await sourceFixture(t), calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body); calls.push({ url, body });
    if (url.endsWith('/source-verify')) return new Response(JSON.stringify({ ...verificationFor(body),
      authorization_mode: 'reuse_only', unavailable_actions: [] }));
    return new Response(JSON.stringify({ release_id: 'sealed', space_id: body.space_id, published_revision: 1,
      candidate_revision: 1, status: 'ready' }));
  });
  const options = { space: 'one', spaceId: 'fixture-space', requestId: 'reuse-intent', reuseGrantsOnly: true };
  for (const command of ['spaces verify', 'spaces preview', 'spaces deploy']) {
    await context(command, options, { dir: root }).spec.handler(context(command, options, { dir: root }));
  }
  assert.ok(calls.every(call => call.body.authorization_mode === 'reuse_only'));
  for (const call of calls.filter(call => !call.url.endsWith('/source-verify'))) {
    assert.equal(call.body.verification.authorization_mode, 'reuse_only');
    assert.equal(call.body.verification.revision, 0);
  }
  const before = calls.length;
  const changed = context('spaces deploy', { ...options, reuseGrantsOnly: false }, { dir: root });
  await assert.rejects(changed.spec.handler(changed), /different source or grant choices/);
  assert.equal(calls.length, before, 'A mode change cannot reverify or publish under the retained request ID');
});

test('publication intent is first-writer-wins and rejects symlinked private state', async t => {
  const root = await sourceFixture(t), identity = ['fixture', 'one', 'request'];
  const original = { revision: 0, source_digest: 'a' };
  assert.deepEqual(spacePublicationIntent(root, identity, original), original);
  assert.deepEqual(spacePublicationIntent(root, identity, { revision: 9 }), original);
  const other = mkdtempSync(join(tmpdir(), 'notis-unsafe-intent-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  symlinkSync(join(root, '.notis'), join(other, '.notis'), 'dir');
  assert.throws(() => spacePublicationIntent(other, identity, { changed: true }), /symlink|real directory|unsafe/i);
  assert.deepEqual(spacePublicationIntent(root, identity), original);
});

test('preview stages one checked source and a later deployment retains its original CAS', async t => {
  const root = await sourceFixture(t), calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body); calls.push({ url, body });
    if (url.endsWith('/source-verify')) return new Response(JSON.stringify({ valid: true, actor_id: 'fixture-user',
      space_id: body.space_id, revision: 0, bindings: {}, reuse_grants: {},
      source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files) }));
    return new Response(JSON.stringify(url.endsWith('/source-stage')
      ? { release_id: 'sealed', space_id: 'fixture-space', candidate_revision: 1, status: 'ready' }
      : { release_id: 'sealed', published_revision: 1 }));
  });
  const options = { space: 'one', spaceId: 'fixture-space', requestId: 'preview-intent' };
  const preview = context('spaces preview', options, { dir: root });
  const ready = await preview.spec.handler(preview);
  assert.equal(ready.data.status, 'ready');
  assert.equal(calls.filter(call => call.url.endsWith('/source-publish')).length, 0);
  const deploy = context('spaces deploy', options, { dir: root });
  await deploy.spec.handler(deploy);
  assert.equal(calls.filter(call => call.url.endsWith('/source-verify')).length, 1);
  assert.equal(calls.at(-1).body.verification.revision, 0);
  assert.equal(calls.at(-1).body.request_id, 'preview-intent');
});

test('promote and abandon choose an immutable release, not new bytes or replacement actor', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => { calls.push({ url, body: JSON.parse(request.body) }); return new Response('{}'); });
  for (const command of ['promote', 'abandon']) {
    const ctx = context(`spaces ${command}`, {}, { releaseId: 'sealed' });
    await ctx.spec.handler(ctx);
  }
  assert.deepEqual(calls, ['promote', 'abandon'].map(operation => ({
    url: `https://fixture.invalid/portal_spaces/source-${operation}`, body: { release_id: 'sealed' },
  })));
});

test('preview actions retain the candidate identity independently of their positive source revision', async t => {
  let body;
  t.mock.method(globalThis, 'fetch', async (_url, request) => { body = JSON.parse(request.body); return new Response('{}'); });
  const ctx = context('spaces action', { revision: '3', previewRelease: 'candidate', requestId: 'preview-click', dryRun: true },
    { spaceId: 'space', actionId: 'read' });
  await ctx.spec.handler(ctx);
  assert.equal(body.preview_release_id, 'candidate'); assert.equal(body.revision, 3);
  assert.equal(body.request_id, 'preview-click'); assert.equal(body.dry_run, true);
});

// --- R5: a pulled Space deploys only what changed since the pull ---

import { readFileSync } from 'node:fs';
import { readSpaceLock, writeSpaceLock } from '../src/runtime/space-lock.js';

const b64 = (value) => Buffer.from(value).toString('base64');

function pulledFixture(root) {
  writeSpaceLock(root, { version: 1, space_id: 'fixture-space', api_base: 'https://fixture.invalid', source_revision: 1, pulled_at: 'now',
    links: [{ kind: 'skill', id: 'skill-guide', alias: 'guide', binding_id: 'b-guide', binding_revision: 1, available: true },
      { kind: 'database', id: 'db-rows', alias: 'rows', binding_id: 'b-rows', binding_revision: 2, available: true }],
    skills: { guide: { skill_id: 'skill-guide', binding_id: 'b-guide', binding_revision: 1, version: { revision: 3, digest: 'a'.repeat(64) }, folder_hash: 'pulled-hash' } } });
  mkdirSync(join(root, 'skills/guide'), { recursive: true }); writeFileSync(join(root, 'skills/guide/SKILL.md'), '# Guide\nEdited locally.');
  mkdirSync(join(root, 'skills/weekly-digest'), { recursive: true }); writeFileSync(join(root, 'skills/weekly-digest/SKILL.md'), '# Weekly digest');
  writeFileSync(join(root, 'resources.json'), JSON.stringify([{ kind: 'skill', id: 'skill-guide', alias: 'guide' },
    { kind: 'database', id: 'db-rows', alias: 'rows' }, { kind: 'automation', id: 'auto-1', alias: 'weekly' }]));
}

function applied() {
  return { skills: {
    guide: { operation: 'update', skill_id: 'skill-guide', version: { revision: 4, digest: 'b'.repeat(64) }, binding_id: 'b-guide', binding_revision: 1 },
    'weekly-digest': { operation: 'create', skill_id: 'skill-new', version: { revision: 1, digest: 'c'.repeat(64) }, binding_id: 'b-new', binding_revision: 1 } },
  links: [{ kind: 'automation', resource_id: 'auto-1', added: [{ alias: 'weekly', binding_id: 'b-weekly' }], removed: [] }],
  space_links: [
    { binding_id: 'b-guide', alias: 'guide', revision: 1, kind: 'skill', resource_id: 'skill-guide', available: true },
    { binding_id: 'b-rows', alias: 'rows', revision: 2, kind: 'database', resource_id: 'db-rows', available: true },
    { binding_id: 'b-weekly', alias: 'weekly', revision: 1, kind: 'automation', resource_id: 'auto-1', available: true },
    { binding_id: 'b-new', alias: 'weekly-digest', revision: 1, kind: 'skill', resource_id: 'skill-new', available: true },
    { binding_id: 'b-else', alias: 'elsewhere', revision: 1, kind: 'database', resource_id: 'db-else', available: true }] };
}

function verificationFor(body) {
  return { valid: true, actor_id: 'fixture-user', space_id: body.space_id, revision: 0, bindings: {}, reuse_grants: body.reuse_grants,
    source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files),
    ...(body.changes ? { changes_digest: 'd'.repeat(64), changes: { skills: { edited: ['guide'], created: ['weekly-digest'] }, links: { added: [], removed: [] } } } : {}) };
}

test('deploy sends only what changed since the pull, then records the applied versions and the server list', async t => {
  const root = await sourceFixture(t), calls = [];
  pulledFixture(root);
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body); calls.push({ url, body });
    if (url.endsWith('/source-verify')) return new Response(JSON.stringify(verificationFor(body)));
    return new Response(JSON.stringify({ release_id: 'release', space_id: 'fixture-space', published_revision: 2, space_revision: 6, replayed: false,
      applied: applied() }));
  });
  const ctx = context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'pulled-intent' }, { dir: root });
  const result = await ctx.spec.handler(ctx);
  const verify = calls.find(call => call.url.endsWith('/source-verify')).body;
  assert.deepEqual(verify.changes, {
    skills: { edits: { guide: { skill_id: 'skill-guide', binding_id: 'b-guide', binding_revision: 1, version: { revision: 3, digest: 'a'.repeat(64) },
      files: { 'SKILL.md': b64('# Guide\nEdited locally.') } } }, creations: { 'weekly-digest': { files: { 'SKILL.md': b64('# Weekly digest') } } } },
    links: { add: [{ kind: 'automation', resource_id: 'auto-1', alias: 'weekly' }] } });
  const publish = calls.find(call => call.url.endsWith('/source-publish')).body;
  assert.deepEqual(publish.changes, verify.changes);
  assert.equal(publish.verification.changes_digest, 'd'.repeat(64));
  assert.equal('local_changes_fingerprint' in publish.verification, false, 'The local fingerprint never leaves the workspace');
  assert.match(result.humanSummary, /Published one as revision 2\. Skills updated: guide\. Skills created: weekly-digest\. Links added: weekly \(automation\)\.$/);
  const lock = readSpaceLock(root);
  assert.equal(lock.skills.guide.version.revision, 4);
  assert.equal(lock.skills.guide.folder_hash, appFilesDigest({ 'SKILL.md': b64('# Guide\nEdited locally.') }));
  assert.equal(lock.skills['weekly-digest'].skill_id, 'skill-new');
  assert.deepEqual(lock.links.map(link => link.alias), ['elsewhere', 'guide', 'rows', 'weekly', 'weekly-digest']);
  assert.equal(lock.source_revision, 2);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'resources.json'), 'utf8')).map(entry => entry.alias), ['elsewhere', 'guide', 'rows', 'weekly', 'weekly-digest']);
  // The next deploy of the untouched workspace carries no change.
  calls.length = 0;
  const again = context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'second-intent', dryRun: true }, { dir: root });
  await again.spec.handler(again);
  assert.equal('changes' in calls[0].body, false);
});

test('inconsistent pulled state and changed local changes on a retry are refused before any request', async t => {
  const root = await sourceFixture(t);
  pulledFixture(root);
  const fetch = t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body);
    if (url.endsWith('/source-verify')) return new Response(JSON.stringify(verificationFor(body)));
    return new Response('{"message":"reply lost"}', { status: 503 });
  });
  const ctx = context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'lost-intent' }, { dir: root });
  await assert.rejects(ctx.spec.handler(ctx));
  const before = fetch.mock.callCount();
  writeFileSync(join(root, 'skills/guide/SKILL.md'), '# Guide\nChanged again after the lost reply.');
  await assert.rejects(ctx.spec.handler(ctx), /different Skill folders or list entries/);
  assert.equal(fetch.mock.callCount(), before);
  rmSync(join(root, 'skills/guide'), { recursive: true });
  await assert.rejects(ctx.spec.handler(ctx), /different Skill folders or list entries/);
  assert.equal(fetch.mock.callCount(), before);
  const other = context('spaces deploy', { space: 'one', spaceId: 'another-space', requestId: 'x' }, { dir: root });
  await assert.rejects(other.spec.handler(other), /pulled from Space fixture-space/);
  assert.equal(fetch.mock.callCount(), before);
});

test('rv3-enfr D2: repeating a successful deploy in the pulled folder replays the same release', async t => {
  const root = await sourceFixture(t), calls = [];
  pulledFixture(root);
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body); calls.push({ url, body });
    if (url.endsWith('/source-verify')) return new Response(JSON.stringify(verificationFor(body)));
    const replayed = calls.filter(call => call.url.endsWith('/source-publish')).length > 1;
    return new Response(JSON.stringify({ release_id: 'release-4290', space_id: 'fixture-space', published_revision: 2, space_revision: 6,
      replayed, applied: applied() }));
  });
  const ctx = context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'repeat-intent' }, { dir: root });
  const first = await ctx.spec.handler(ctx);
  assert.equal(first.data.replayed, false);
  const lock = readSpaceLock(root), list = readFileSync(join(root, 'resources.json'), 'utf8');
  assert.equal(lock.source_revision, 2, 'The success rewrote the lock and the list');
  // The identical command in the same folder: no usage error, the same release.
  const again = await ctx.spec.handler(ctx);
  assert.equal(again.data.replayed, true);
  assert.equal(again.data.release_id, 'release-4290');
  assert.match(again.humanSummary, /Published one as revision 2 \(confirmed retry\)\..*Links added: weekly \(automation\)\.$/);
  const publishes = calls.filter(call => call.url.endsWith('/source-publish')).map(call => call.body);
  assert.equal(publishes.length, 2);
  assert.equal(calls.filter(call => call.url.endsWith('/source-verify')).length, 1, 'The retained verification is reused');
  // The server receives the first request again: the same changes, verification and request ID.
  assert.deepEqual(publishes[1], publishes[0]);
  assert.equal('local_state' in publishes[1].verification, false, 'The pulled lock never leaves the workspace');
  const replayedLock = readSpaceLock(root);
  assert.deepEqual({ ...replayedLock, updated_at: null }, { ...lock, updated_at: null });
  assert.equal(readFileSync(join(root, 'resources.json'), 'utf8'), list);
  // An edit made after the success is a new intent, never a silent replay of the old one.
  const before = calls.length;
  writeFileSync(join(root, 'skills/guide/SKILL.md'), '# Guide\nEdited after the deploy.');
  await assert.rejects(ctx.spec.handler(ctx), /different Skill folders or list entries/);
  writeFileSync(join(root, 'skills/guide/SKILL.md'), '# Guide\nEdited locally.');
  writeFileSync(join(root, 'resources.json'), JSON.stringify(JSON.parse(list).filter(entry => entry.alias !== 'elsewhere')));
  await assert.rejects(ctx.spec.handler(ctx), /different Skill folders or list entries/);
  assert.equal(calls.length, before);
});

test('a workspace that was not pulled deploys without Skill or list changes and says why', async t => {
  const root = await sourceFixture(t), calls = [];
  mkdirSync(join(root, 'skills/guide'), { recursive: true }); writeFileSync(join(root, 'skills/guide/SKILL.md'), '# Guide');
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body); calls.push(body);
    return new Response(JSON.stringify(verificationFor(body)));
  });
  const ctx = context('spaces verify', { space: 'one', spaceId: 'fixture-space' }, { dir: root });
  const result = await ctx.spec.handler(ctx);
  assert.equal('changes' in calls[0], false);
  assert.match(result.warnings[0], /notis spaces pull/);
});

test('promote with the pulled workspace records what went live in the lock and the list', async t => {
  const root = await sourceFixture(t);
  pulledFixture(root);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ release_id: 'sealed', space_id: 'fixture-space', published_revision: 3,
    space_revision: 7, replayed: false, applied: applied() })));
  const ctx = context('spaces promote', {}, { releaseId: 'sealed', dir: root });
  const result = await ctx.spec.handler(ctx);
  assert.match(result.humanSummary, /Published revision 3\. Skills updated: guide/);
  assert.equal(readSpaceLock(root).skills.guide.version.revision, 4);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'resources.json'), 'utf8')).map(entry => entry.alias), ['elsewhere', 'guide', 'rows', 'weekly', 'weekly-digest']);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ release_id: 'sealed', space_id: 'other-space', published_revision: 1 })));
  await assert.rejects(ctx.spec.handler(ctx), /not from the promoted Space/);
});

test('viewer-read runs one read as the signed-in caller, with no request key, grant or link credential', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    calls.push({ url, request });
    return new Response(JSON.stringify({ databases: [] }), { status: 200 });
  });
  const ctx = context('spaces viewer-read', { revision: '3', input: '{"database_id":"db-1","request":{"page_size":5}}', record: 'record-1' },
    { spaceId: 'space-1', operation: 'query_database' });
  const result = await ctx.spec.handler(ctx);
  assert.equal(calls[0].url, 'https://fixture.invalid/portal_spaces/viewer-read');
  assert.deepEqual(JSON.parse(calls[0].request.body), { space_id: 'space-1', operation: 'query_database', revision: 3,
    input: { database_id: 'db-1', request: { page_size: 5 } }, document_id: 'record-1' });
  assert.equal(ctx.spec.mutates, false);
  assert.equal(result.meta.mutating, false);
  for (const options of [{ revision: 'nan' }, { revision: '3', input: '[]' }]) {
    const bad = context('spaces viewer-read', options, { spaceId: 'space-1', operation: 'list_databases' });
    assert.throws(() => bad.spec.handler(bad));
  }
  assert.equal(calls.length, 1);
});

test('store publish forwards only the request and shows server refusals for findings and the Owner check as plain messages', async t => {
  const refusals = [
    { status: 409, code: 'conflict', payload: { error: 'store_findings_open',
      message: 'Fix the open safety findings and answer the privacy questions on the submission page before publishing.' } },
    { status: 403, code: 'forbidden', payload: { error: 'store_owner_required',
      message: 'Only the owner of this Space can publish it to the Store.' } },
  ];
  const calls = [];
  let next = 0;
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    calls.push({ url, body: JSON.parse(request.body) });
    const refusal = refusals[next++];
    return new Response(JSON.stringify(refusal.payload), { status: refusal.status, headers: { 'content-type': 'application/json' } });
  });
  for (const refusal of refusals) {
    const ctx = context('spaces store publish', { channel: 'team', requestId: 'publish-1' }, { spaceId: 'root-space' });
    await assert.rejects(() => ctx.spec.handler(ctx), error => {
      assert.equal(error.code, refusal.code);
      assert.equal(error.message, refusal.payload.message);
      assert.equal(error.details.error, refusal.payload.error);
      return true;
    });
  }
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.url, 'https://fixture.invalid/portal_spaces/store-publish');
    assert.deepEqual(call.body, { space_id: 'root-space', channel: 'team', request_id: 'publish-1', dry_run: false });
  }
});

test("store publish says what ships, and refuses with the server's words until the source lists it (SPC-150, SPC-151)", async t => {
  const ships = { shipped: { spaces: [{ key: 'coding', name: 'Coding' }], items: [{ space_key: 'coding', space: 'Coding', alias: 'repositories',
    kind: 'database', name: 'Repositories' }] }, private: { spaces: [{ key: 'servers', name: 'Servers' }], items: [] } };
  const answers = [
    { status: 409, payload: { error: 'store_ships_undeclared', message: 'List what ships before you publish: add store: { ships: { ... } } to this Space\'s defineSpace.' } },
    { status: 200, payload: { version: 1, package_digest: 'a'.repeat(64), ships, findings: [] } },
  ];
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    calls.push(JSON.parse(request.body));
    const answer = answers[calls.length - 1];
    return new Response(JSON.stringify(answer.payload), { status: answer.status, headers: { 'content-type': 'application/json' } });
  });
  const refused = context('spaces store publish', { channel: 'team', requestId: 'publish-1', dryRun: true }, { spaceId: 'root-space' });
  await assert.rejects(() => refused.spec.handler(refused), error => {
    assert.equal(error.details.error, 'store_ships_undeclared');
    assert.match(error.message, /List what ships before you publish/);
    return true;
  });
  const dry = context('spaces store publish', { channel: 'team', requestId: 'publish-1', dryRun: true }, { spaceId: 'root-space' });
  const result = await dry.spec.handler(dry);
  assert.deepEqual(result.data.ships, ships);
  assert.equal(result.meta.mutating, false);
  assert.deepEqual(calls[1], { space_id: 'root-space', channel: 'team', request_id: 'publish-1', dry_run: true });
  assert.match(dry.spec.when_to_use, /store: \{ ships: \{ <source key>: \[<alias>, \.\.\.\] \} \}/);
  assert.match(dry.spec.when_to_use, /stays private/);
  assert.match(dry.spec.summary, /store\.ships/);
});

test('store publish shares by link, and store list keeps to the listed channels', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    calls.push({ url, body: request.body ? JSON.parse(request.body) : null });
    return new Response(JSON.stringify({ listing_id: 'link-listing', status: 'published' }), { headers: { 'content-type': 'application/json' } });
  });
  const ctx = context('spaces store publish', { channel: 'link', requestId: 'share-1' }, { spaceId: 'root-space' });
  await ctx.spec.handler(ctx);
  assert.deepEqual(calls[0].body, { space_id: 'root-space', channel: 'link', request_id: 'share-1', dry_run: false });
  const other = context('spaces store publish', { channel: 'everyone', requestId: 'share-2' }, { spaceId: 'root-space' });
  assert.throws(() => other.spec.handler(other), /--channel link, --channel team or --channel public/);
  assert.equal(calls.length, 1);
  const list = context('spaces store list');
  assert.match(list.spec.args_schema.options[0].flags, /<team\|public>/);
});

test('deploy and preview refuse a Space whose icon is still empty, before any request', async t => {
  const root = await sourceFixture(t), calls = [];
  writeFileSync(join(root, 'one.ts'), "export default {name:'One',icon:''};");
  await buildSpaceArtifact(root, 'one', { stdio: 'pipe', refreshSdk: false });
  t.mock.method(globalThis, 'fetch', async url => { calls.push(url); return new Response('{}'); });
  for (const name of ['spaces deploy', 'spaces preview']) {
    const ctx = context(name, { space: 'one', spaceId: 'fixture-space', requestId: 'no-icon' }, { dir: root });
    await assert.rejects(ctx.spec.handler(ctx), /Set icon in the one Space's space\.config\.ts/);
  }
  assert.deepEqual(calls, []);
});

test('a workspace with one Space needs no --space, and a pulled one deploys to the Space it was pulled from', async t => {
  const { writeSpaceLock, lockAfterPull } = await import('../src/runtime/space-lock.js');
  const root = await sourceFixture(t), calls = [];
  const inspect = context('spaces inspect', {}, { dir: root });
  assert.equal((await inspect.spec.handler(inspect)).data.key, 'one');
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    calls.push({ url, body: JSON.parse(request.body) });
    return new Response('{"error":"fixture_stop","message":"stop"}', { status: 409 });
  });
  // Authored, not pulled: the destination is still asked for, before any request.
  const authored = context('spaces deploy', { requestId: 'intent' }, { dir: root });
  await assert.rejects(authored.spec.handler(authored), /--space-id/);
  assert.equal(calls.length, 0);
  // Pulled on another API: still asked for.
  writeSpaceLock(root, lockAfterPull({ spaceId: 'pulled-space', apiBase: 'https://other.invalid', sourceRevision: 1, links: [], skills: {} }));
  await assert.rejects(authored.spec.handler(authored), /--space-id/);
  assert.equal(calls.length, 0);
  writeSpaceLock(root, lockAfterPull({ spaceId: 'pulled-space', apiBase: 'https://fixture.invalid', sourceRevision: 1, links: [], skills: {} }));
  await assert.rejects(authored.spec.handler(authored));
  assert.equal(calls[0].url, 'https://fixture.invalid/portal_spaces/source-verify');
  assert.equal(calls[0].body.space_id, 'pulled-space');
  // Two Spaces: the command names them.
  writeFileSync(join(root, 'notis.config.ts'), "export default {spaces:{one:{definition:'one.ts'},two:{definition:'one.ts'}}};");
  const both = context('spaces inspect', {}, { dir: root });
  await assert.rejects(both.spec.handler(both), /--space <key>: this workspace declares one, two\./);
});

test('verify compiles each SQL read with the server and verifies the compiled bytes', async t => {
  const root = await sourceFixture(t), calls = [];
  const plain = '/* notis-postgres-read-v4 */\nselect count(*) from public.a';
  const read = { tool: 'CUSTOM_DB_EXECUTE_SQL', inputs: { type: 'object', properties: {}, additionalProperties: false }, arguments: { query: plain } };
  const other = { tool: 'CUSTOM_DB_LIST_TABLES', inputs: { type: 'object', properties: {}, additionalProperties: false }, arguments: { schemas: ['public'] } };
  writeFileSync(join(root, 'one.ts'), `export default {name:'One',icon:'phosphor:cube',actions:${JSON.stringify({ read, other })}};`);
  await buildSpaceArtifact(root, 'one', { stdio: 'pipe', refreshSdk: false });
  const compiled = { ...read, arguments: { query: '/* notis-postgres-read-v4 */\n/* guarded-relations:[["public","a"]] */\ncompiled' } };
  let refuse = false, missing = false;
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body); calls.push({ url, body });
    if (url.endsWith('/sql-reads') && missing) return new Response(JSON.stringify({ error: 'not_found', message: 'This Space action is unavailable.' }), { status: 404 });
    if (url.endsWith('/sql-reads')) return refuse
      ? new Response(JSON.stringify({ error: 'sql_read_refused', message: 'These SQL reads were refused. read: Unreviewed function: pg_sleep.' }), { status: 400 })
      : new Response(JSON.stringify({ actions: { read: compiled } }));
    return new Response(JSON.stringify({ valid: true, actor_id: 'fixture-user', space_id: body.space_id, revision: 0, bindings: {},
      reuse_grants: {}, source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files) }));
  });
  const ctx = context('spaces verify', { space: 'one', spaceId: 'fixture-space' }, { dir: root });
  const result = await ctx.spec.handler(ctx);
  assert.deepEqual(calls[0].body, { actions: { read } });
  const verify = calls.find(call => call.url.endsWith('/source-verify')).body;
  assert.deepEqual(verify.manifest.actions, { read: compiled, other });
  assert.deepEqual(JSON.parse(Buffer.from(verify.artifact_files['manifest.json'], 'base64').toString('utf8')), verify.manifest);
  assert.deepEqual(result.data.compiled_sql_reads, ['read']);
  assert.match(result.humanSummary, /Compiled the SQL read read\./);
  calls.length = 0; refuse = true;
  await assert.rejects(ctx.spec.handler(ctx), /read: Unreviewed function: pg_sleep/);
  assert.deepEqual(calls.map(call => call.url), ['https://fixture.invalid/portal_spaces/sql-reads']);
  // A server without the check: a plain read cannot verify, a compiled one goes on to verification.
  refuse = false; missing = true;
  await assert.rejects(ctx.spec.handler(ctx), /cannot compile SQL reads yet/);
  writeFileSync(join(root, 'one.ts'), `export default {name:'One',icon:'phosphor:cube',actions:${JSON.stringify({ read: compiled, other })}};`);
  await buildSpaceArtifact(root, 'one', { stdio: 'pipe', refreshSdk: false });
  calls.length = 0;
  assert.equal((await ctx.spec.handler(ctx)).data.compiled_sql_reads, undefined);
  assert.deepEqual(calls.find(call => call.url.endsWith('/source-verify')).body.manifest.actions, { read: compiled, other });
});

test('verify without a browser prints the command that installs one', async t => {
  const root = await sourceFixture(t);
  mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
  writeFileSync(join(root, 'one.ts'), "export default {name:'One',icon:'phosphor:cube',path:'one',description:'One fixture.',memory:{markdown:false,attachments:false,screenshot:false,snapshots:[]},entry:'./view.tsx'};");
  writeFileSync(join(root, 'view.tsx'), 'export default function View(){return null;}\n');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'source-fixture', type: 'module', scripts: { build: 'fixture-build' } }));
  writeFileSync(join(root, 'node_modules/.bin/fixture-build'), `#!/usr/bin/env node
const fs = require('node:fs');
fs.mkdirSync('.notis/output/bundle', { recursive: true });
fs.writeFileSync('.notis/output/bundle/app.js', 'export default function SpaceView() { return null; }');
`, { mode: 0o755 });
  await buildSpaceArtifact(root, 'one', { stdio: 'pipe', refreshSdk: false });
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.ok(url.endsWith('/source-verify'), `unexpected ${url}`);
    const body = JSON.parse(Buffer.isBuffer(request.body) ? gunzipSync(request.body).toString('utf8') : request.body);
    return new Response(JSON.stringify({ valid: true, actor_id: 'fixture-user', space_id: body.space_id, revision: 0,
      bindings: {}, reuse_grants: {}, capabilities: { actions: {}, bindings: {} },
      source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files) }));
  });
  const chromium = { launch: async () => { throw new Error("browserType.launch: Executable doesn't exist at /cache"); } };
  const loadSpaceRenderer = async () => ({ ...renderer, rendererDigest: 'fixture-renderer',
    createBrowserPool: options => renderer.createBrowserPool({ ...options, chromium, findInstalled: () => undefined }) });
  const ctx = { ...context('spaces verify', { space: 'one', spaceId: 'fixture-space' }, { dir: root }), loadSpaceRenderer };
  await assert.rejects(ctx.spec.handler(ctx), /Nothing was published\. Install the pinned Chromium browser with npx playwright-core@[\d.]+ install chromium\./);
});

test('spaces verify -> spaces deploy reuses cached render and invalidates on capabilities, screenshot, or source changes (PRF-212)', async t => {
  const root = await sourceFixture(t);
  mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
  const viewMeta = "path:'one',description:'One fixture.',memory:{markdown:false,attachments:false,screenshot:false,snapshots:[]}";
  writeFileSync(join(root, 'one.ts'), `export default {name:'One',icon:'phosphor:cube',${viewMeta},entry:'./view.tsx'};`);
  writeFileSync(join(root, 'view.tsx'), 'export default function View(){return null;}\n');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'source-fixture', type: 'module', scripts: { build: 'fixture-build' } }));
  writeFileSync(join(root, 'node_modules/.bin/fixture-build'), `#!/usr/bin/env node
const fs = require('node:fs');
fs.mkdirSync('.notis/output/bundle', { recursive: true });
fs.writeFileSync('.notis/output/bundle/app.js', 'export default function SpaceView() { return null; }');
fs.writeFileSync('.notis/output/bundle/app.css', '[data-notis-app-root]{}');
`, { mode: 0o755 });
  await buildSpaceArtifact(root, 'one', { stdio: 'pipe', refreshSdk: false });

  let capabilities = { actions: {}, bindings: {} };
  let renderCalls = 0;
  const loadSpaceRenderer = async () => ({
    rendererDigest: 'fixture-renderer-digest-v1',
    createBrowserPool: () => ({ close: async () => {} }),
    renderView: async ({ width }) => {
      renderCalls += 1;
      return { markdown: '# One', screenshot: { data_base64: 'iVBORw0KGgo=', width, height: 900 } };
    },
  });
  const calls = [];
  const decodeBody = request => {
    const raw = Buffer.isBuffer(request.body) ? gunzipSync(request.body).toString('utf8') : request.body;
    return JSON.parse(raw);
  };
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = decodeBody(request);
    calls.push({ url, body });
    if (url.endsWith('/source-verify')) {
      return new Response(JSON.stringify({
        valid: true, actor_id: 'fixture-user', space_id: body.space_id, revision: 0,
        bindings: {}, reuse_grants: body.reuse_grants || {}, capabilities,
        source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files),
      }));
    }
    if (url.endsWith('/source-publish')) {
      return new Response(JSON.stringify({ published_revision: 1, release_id: 'rel-1' }));
    }
    throw new Error(`unexpected ${url}`);
  });

  // 1. Run `spaces verify` (produces render verification cache + saved screenshots).
  const verifyCtx = { ...context('spaces verify', { space: 'one', spaceId: 'fixture-space' }, { dir: root }), loadSpaceRenderer };
  const verifyPhases = [];
  verifyCtx.output.emitProgress = value => verifyPhases.push(value.phase);
  const verified = await verifyCtx.spec.handler(verifyCtx);
  assert.deepEqual(verifyPhases, ['source-verify', 'render']);
  assert.equal(renderCalls, 4, 'verify renders 2 widths x 2 locales');
  assert.equal(verified.data.render.renders.length, 4);

  // 2. Immediate `spaces deploy` with identical build & capabilities skips duplicate render.
  calls.length = 0;
  renderCalls = 0;
  const deployCtx = { ...context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'reuse-1' }, { dir: root }), loadSpaceRenderer };
  const deployPhases = [];
  deployCtx.output.emitProgress = value => deployPhases.push(value.phase);
  const deployed = await deployCtx.spec.handler(deployCtx);
  assert.equal(deployed.data.published_revision, 1);
  assert.deepEqual(deployPhases, ['source-verify', 'source-publish'], 'matching verify cache must skip duplicate Chromium render');
  assert.equal(renderCalls, 0, 'cached deploy must invoke zero browser renders');
  assert.equal(calls.filter(c => c.url.endsWith('/source-verify')).length, 1);

  // 3. Server capabilities change invalidates the verify cache -> deploy must re-render (without double source-verify).
  capabilities = { actions: {}, bindings: {}, cloudComputer: 'read' };
  calls.length = 0;
  renderCalls = 0;
  const deployChangedCaps = { ...context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'reuse-2' }, { dir: root }), loadSpaceRenderer };
  const capPhases = [];
  deployChangedCaps.output.emitProgress = value => capPhases.push(value.phase);
  await deployChangedCaps.spec.handler(deployChangedCaps);
  assert.deepEqual(capPhases, ['source-verify', 'render', 'source-publish'], 'changed server capabilities must force fresh render');
  assert.equal(renderCalls, 4);

  // 4. Deleting a cached screenshot invalidates cache -> deploy must re-render.
  const verifyAgain = { ...context('spaces verify', { space: 'one', spaceId: 'fixture-space' }, { dir: root }), loadSpaceRenderer };
  const verified2 = await verifyAgain.spec.handler(verifyAgain);
  const shotPath = verified2.data.render.renders[0].screenshot_path;
  assert.ok(shotPath, 'verify saves screenshot path');
  unlinkSync(shotPath);
  renderCalls = 0;
  const deployMissingShot = { ...context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'reuse-3' }, { dir: root }), loadSpaceRenderer };
  const shotPhases = [];
  deployMissingShot.output.emitProgress = value => shotPhases.push(value.phase);
  await deployMissingShot.spec.handler(deployMissingShot);
  assert.deepEqual(shotPhases, ['source-verify', 'render', 'source-publish']);
  assert.equal(renderCalls, 4);

  // 5. Rebuilding source invalidates cache -> deploy must re-render.
  await verifyAgain.spec.handler(verifyAgain);
  writeFileSync(join(root, 'one.ts'), `export default {name:'One Updated',icon:'phosphor:cube',${viewMeta},entry:'./view.tsx'};`);
  await buildSpaceArtifact(root, 'one', { stdio: 'pipe', refreshSdk: false });
  renderCalls = 0;
  const deployRebuilt = { ...context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'reuse-4' }, { dir: root }), loadSpaceRenderer };
  const rebuiltPhases = [];
  deployRebuilt.output.emitProgress = value => rebuiltPhases.push(value.phase);
  await deployRebuilt.spec.handler(deployRebuilt);
  assert.deepEqual(rebuiltPhases, ['source-verify', 'render', 'source-publish']);
  assert.equal(renderCalls, 4);

  // 6. Corrupt verify cache (non-string skeleton_json or non-array render.renders) falls back cleanly to fresh render.
  await verifyAgain.spec.handler(verifyAgain);
  const notisDir = join(root, '.notis');
  const cacheFile = readdirSync(notisDir).find(name => name.startsWith('space-verify-') && name.endsWith('.json'));
  assert.ok(cacheFile, 'verify cache file written');
  const cachePath = join(notisDir, cacheFile);
  const savedCache = JSON.parse(readFileSync(cachePath, 'utf8'));
  for (const mutate of [
    c => ({ ...c, skeleton_json: { bad: true } }),
    c => ({ ...c, render: { ...c.render, renders: { bad: true } } }),
  ]) {
    writeFileSync(cachePath, JSON.stringify(mutate(savedCache)));
    renderCalls = 0;
    const deployCorrupt = { ...context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: `reuse-corrupt-${Math.random()}` }, { dir: root }), loadSpaceRenderer };
    const corruptPhases = [];
    deployCorrupt.output.emitProgress = value => corruptPhases.push(value.phase);
    await deployCorrupt.spec.handler(deployCorrupt);
    assert.deepEqual(corruptPhases, ['source-verify', 'render', 'source-publish'], 'corrupt verify cache must fall back cleanly');
    assert.equal(renderCalls, 4);
  }
});

test('large source-verify payload compresses with gzip on the wire and falls back uncompressed on older server refusal (PRF-212)', async t => {
  const root = await sourceFixture(t);
  // Make the source payload > 16 KiB so gzip compression engages.
  const bigComment = '// ' + 'x'.repeat(24 * 1024);
  writeFileSync(join(root, 'one.ts'), `${bigComment}\nexport default {name:'Big',icon:'phosphor:cube'};`);
  await buildSpaceArtifact(root, 'one', { stdio: 'pipe', refreshSdk: false });

  const wireCalls = [];
  let rejectGzip = false;
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const encoding = request.headers['Content-Encoding'] || request.headers['content-encoding'] || null;
    wireCalls.push({ url, encoding, isBuffer: Buffer.isBuffer(request.body), byteLength: Buffer.byteLength(request.body) });
    if (rejectGzip && encoding === 'gzip') {
      return new Response(JSON.stringify({ error: 'invalid_space_release', message: 'Use the current single-Space manifest.' }), { status: 400 });
    }
    const text = encoding === 'gzip' ? gunzipSync(request.body).toString('utf8') : request.body;
    const body = JSON.parse(text);
    return new Response(JSON.stringify({
      valid: true, actor_id: 'fixture-user', space_id: body.space_id, revision: 0,
      bindings: {}, reuse_grants: {},
      source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files),
    }));
  });

  const ctx = context('spaces verify', { space: 'one', spaceId: 'fixture-space' }, { dir: root });
  await ctx.spec.handler(ctx);
  assert.equal(wireCalls.length, 1);
  assert.equal(wireCalls[0].encoding, 'gzip');
  assert.equal(wireCalls[0].isBuffer, true);
  assert.ok(wireCalls[0].byteLength < 8192, `expected gzipped body < 8 KiB, got ${wireCalls[0].byteLength}`);

  // Older server rejecting gzip on source-verify triggers transparent uncompressed fallback.
  wireCalls.length = 0;
  rejectGzip = true;
  await ctx.spec.handler(ctx);
  assert.equal(wireCalls.length, 2);
  assert.equal(wireCalls[0].encoding, 'gzip');
  assert.equal(wireCalls[1].encoding, null);
  assert.ok(wireCalls[1].byteLength > 24 * 1024);

  // Older server rejecting gzip on source-publish with 400 space_icon_required also falls back uncompressed.
  const publishCalls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const encoding = request.headers['Content-Encoding'] || request.headers['content-encoding'] || null;
    publishCalls.push({ url, encoding });
    if (url.endsWith('/source-publish') && encoding === 'gzip') {
      return new Response(JSON.stringify({ error: 'space_icon_required', message: 'Set icon in this Space\'s space.config.ts before publishing.' }), { status: 400 });
    }
    const text = encoding === 'gzip' ? gunzipSync(request.body).toString('utf8') : request.body;
    const body = JSON.parse(text);
    if (url.endsWith('/source-verify')) {
      return new Response(JSON.stringify({
        valid: true, actor_id: 'fixture-user', space_id: body.space_id, revision: 0,
        bindings: {}, reuse_grants: {},
        source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files),
      }));
    }
    return new Response(JSON.stringify({ published_revision: 1, release_id: 'rel-gzip-fallback' }));
  });
  const deployCtx = context('spaces deploy', { space: 'one', spaceId: 'fixture-space', requestId: 'gzip-pub-fallback' }, { dir: root });
  const deployResult = await deployCtx.spec.handler(deployCtx);
  assert.equal(deployResult.data.published_revision, 1);
  const pubOnly = publishCalls.filter(c => c.url.endsWith('/source-publish'));
  assert.deepEqual(pubOnly.map(c => c.encoding), ['gzip', null]);

  // 415 Unsupported Media Type also falls back uncompressed.
  const calls415 = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const encoding = request.headers['Content-Encoding'] || request.headers['content-encoding'] || null;
    calls415.push(encoding);
    if (encoding === 'gzip') return new Response(JSON.stringify({ error: 'unsupported_media_type' }), { status: 415 });
    const body = JSON.parse(request.body);
    return new Response(JSON.stringify({
      valid: true, actor_id: 'fixture-user', space_id: body.space_id, revision: 0,
      bindings: {}, reuse_grants: {},
      source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files),
    }));
  });
  await ctx.spec.handler(ctx);
  assert.deepEqual(calls415, ['gzip', null], '415 on gzipped payload retries uncompressed');

  // 401 -> token refresh -> legacy 400 invalid_space_release also falls back uncompressed.
  const cfgDir = mkdtempSync(join(tmpdir(), 'notis-cli-401-gzip-'));
  const cfgPath = join(cfgDir, 'config.json');
  const prevCfg = process.env.NOTIS_CLI_CONFIG_FILE;
  const freshJwt = `header.${Buffer.from(JSON.stringify({ sub: 'fixture-user', exp: 4102444800 })).toString('base64url')}.sig`;
  const staleJwt = `header.${Buffer.from(JSON.stringify({ sub: 'fixture-user', exp: 4102444700 })).toString('base64url')}.sig`;
  const writeConfig = jwtValue => writeFileSync(cfgPath, JSON.stringify({
    current_profile: 'spaces-unit-only',
    profiles: {
      'spaces-unit-only': {
        api_base: 'https://fixture.invalid',
        dev_access_token: jwtValue,
        dev_access_expires_at: 4102444800,
      },
    },
  }));
  writeConfig(staleJwt);
  process.env.NOTIS_CLI_CONFIG_FILE = cfgPath;
  try {
    const refreshCalls = [];
    t.mock.method(globalThis, 'fetch', async (_url, request) => {
      const encoding = request.headers['Content-Encoding'] || request.headers['content-encoding'] || null;
      const auth = request.headers.Authorization;
      refreshCalls.push({ auth, encoding });
      if (auth === `Bearer ${staleJwt}`) {
        writeConfig(freshJwt);
        return new Response(JSON.stringify({ error: 'unauthorized', message: 'Expired' }), { status: 401 });
      }
      if (encoding === 'gzip') {
        return new Response(JSON.stringify({ error: 'invalid_space_release', message: 'Use the current single-Space manifest.' }), { status: 400 });
      }
      const body = JSON.parse(request.body);
      return new Response(JSON.stringify({
        valid: true, actor_id: 'fixture-user', space_id: body.space_id, revision: 0,
        bindings: {}, reuse_grants: {},
        source_digest: appFilesDigest(body.source_files), artifact_digest: appFilesDigest(body.artifact_files),
      }));
    });
    const refreshCtx = context('spaces verify', { space: 'one', spaceId: 'fixture-space' }, { dir: root });
    refreshCtx.runtime.credentialKind = 'worktree';
    refreshCtx.runtime.jwt = staleJwt;
    await refreshCtx.spec.handler(refreshCtx);
    assert.deepEqual(refreshCalls, [
      { auth: `Bearer ${staleJwt}`, encoding: 'gzip' },
      { auth: `Bearer ${freshJwt}`, encoding: 'gzip' },
      { auth: `Bearer ${freshJwt}`, encoding: null },
    ], 'post-401 refresh must still fall back uncompressed on legacy gzip refusal');
  } finally {
    if (prevCfg === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = prevCfg;
    rmSync(cfgDir, { recursive: true, force: true });
  }
});
