import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { fetchSyncSettings, pullSkills, pushChangedSkills } from '../dist/skill-sync/index.js';

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'nsg-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function makeSkill(root, name, skillMd, extraFiles = {}) {
  const directoryPath = join(root, name);
  mkdirSync(directoryPath, { recursive: true });
  writeFileSync(join(directoryPath, 'SKILL.md'), skillMd);
  for (const [relPath, content] of Object.entries(extraFiles)) {
    const full = join(directoryPath, relPath);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
  return { name, description: `${name} skill`, skillMd, folderHash: `${name}-hash`, directoryPath };
}

function captureFetch(t, handler) {
  const original = globalThis.fetch;
  const captured = [];
  globalThis.fetch = async (url, init) => {
    const headers = Object.fromEntries(
      Object.entries(init?.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
    );
    const rawBody = init?.body;
    captured.push({ url: String(url), method: init?.method || 'POST', headers, rawBody });
    return handler({ url: String(url), headers, rawBody });
  };
  t.after(() => { globalThis.fetch = original; });
  return captured;
}

test('pushChangedSkills leaves payloads under 4 KiB uncompressed', async t => {
  const root = tempRoot(t);
  const smallMd = '---\nname: tiny\ndescription: tiny skill\n---\n\n# Tiny\nHello world.';
  const skill = makeSkill(root, 'tiny', smallMd);

  const requests = captureFetch(t, ({ rawBody }) => {
    const parsed = JSON.parse(String(rawBody));
    return Response.json({ skills: parsed.skills.map(s => ({ id: `id-${s.name}`, name: s.name })) });
  });

  const result = await pushChangedSkills('https://api.fixture.invalid', 'jwt-token', [skill]);
  assert.equal(result.skills.length, 1);
  assert.equal(requests.length, 1);

  const [req] = requests;
  assert.equal(req.headers['content-encoding'], undefined);
  assert.equal(req.headers['content-type'], 'application/json');
  assert.equal(typeof req.rawBody, 'string');
  assert.ok(Buffer.byteLength(req.rawBody, 'utf8') < 4096);

  const parsed = JSON.parse(req.rawBody);
  assert.equal(parsed.skill_sync_protocol, 2);
  assert.equal(parsed.skills[0].name, 'tiny');
  assert.equal(parsed.skills[0].skill_md, smallMd);
});

test('pushChangedSkills gzip-compresses payloads >= 4 KiB and decompresses to exact JSON', async t => {
  const root = tempRoot(t);
  const repeatedDocs = Array.from({ length: 120 }, (_, i) =>
    `## Step ${i}\nRun the Notis workflow validation script and verify schema revision integrity.\n`,
  ).join('\n');
  const largeMd = `---\nname: large-doc\ndescription: large skill\n---\n\n# Large Skill\n${repeatedDocs}`;
  const skill = makeSkill(root, 'large-doc', largeMd, {
    'references/guide.md': repeatedDocs,
  });

  const requests = captureFetch(t, ({ headers, rawBody }) => {
    assert.equal(headers['content-encoding'], 'gzip');
    const parsed = JSON.parse(gunzipSync(rawBody).toString('utf8'));
    return Response.json({ skills: parsed.skills.map(s => ({ id: `id-${s.name}`, name: s.name })) });
  });

  const result = await pushChangedSkills('https://api.fixture.invalid', 'jwt-token', [skill]);
  assert.equal(result.skills.length, 1);
  assert.equal(requests.length, 1);

  const [req] = requests;
  assert.equal(req.headers['content-encoding'], 'gzip');
  assert.equal(req.headers['content-type'], 'application/json');
  assert.ok(req.rawBody instanceof Uint8Array);

  const decompressed = gunzipSync(req.rawBody);
  assert.ok(decompressed.length >= 4096, `expected uncompressed >= 4096, got ${decompressed.length}`);
  assert.ok(req.rawBody.byteLength < decompressed.length,
    `expected gzip (${req.rawBody.byteLength}) < uncompressed (${decompressed.length})`);

  const parsed = JSON.parse(decompressed.toString('utf8'));
  assert.equal(parsed.skill_sync_protocol, 2);
  assert.equal(parsed.skills.length, 1);
  assert.equal(parsed.skills[0].name, 'large-doc');
  assert.equal(parsed.skills[0].skill_md, largeMd);
  assert.ok(typeof parsed.skills[0].bundle_base64 === 'string' && parsed.skills[0].bundle_base64.length > 0);
});

test('fetchSyncSettings and pullSkills stay uncompressed', async t => {
  const requests = captureFetch(t, () => Response.json({
    user_id: 'u1', sync_enabled: true, last_synced_at: null, sync_scope: 'a'.repeat(64), skills: [],
  }));

  await fetchSyncSettings('https://api.fixture.invalid', 'jwt-token');
  await pullSkills('https://api.fixture.invalid', 'jwt-token', { knownSnapshotVersion: 'v1' });

  assert.equal(requests.length, 2);
  for (const req of requests) {
    assert.equal(req.headers['content-encoding'], undefined);
    assert.equal(typeof req.rawBody, 'string');
  }
});

test('pushChangedSkills retries uncompressed when older server rejects gzip with 415 or 400', async t => {
  const root = tempRoot(t);
  const repeatedDocs = Array.from({ length: 120 }, (_, i) =>
    `## Step ${i}\nRun the Notis workflow validation script and verify schema revision integrity.\n`,
  ).join('\n');
  const skill = makeSkill(root, 'fallback-doc', `---\nname: fallback-doc\ndescription: fallback\n---\n\n${repeatedDocs}`);

  for (const [status, body] of [[415, '{"error":"Unsupported Media Type"}'], [400, '{"error":"skills must be a list"}']]) {
    const requests = captureFetch(t, ({ headers, rawBody }) => {
      if (headers['content-encoding'] === 'gzip') {
        return new Response(body, { status, headers: { 'content-type': 'application/json' } });
      }
      const parsed = JSON.parse(String(rawBody));
      return Response.json({ skills: parsed.skills.map(s => ({ id: `id-${s.name}`, name: s.name })) });
    });

    const result = await pushChangedSkills('https://api.fixture.invalid', 'jwt-token', [skill]);
    assert.equal(result.skills.length, 1);
    assert.equal(requests.length, 2, `expected gzip attempt + uncompressed retry for status ${status}`);
    assert.equal(requests[0].headers['content-encoding'], 'gzip');
    assert.equal(requests[1].headers['content-encoding'], undefined);
    assert.equal(typeof requests[1].rawBody, 'string');
  }
});
