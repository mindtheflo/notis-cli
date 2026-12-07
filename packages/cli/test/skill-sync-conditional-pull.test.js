import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile, readFile, lstat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runSkillSync, pullSkills } from '../dist/skill-sync/index.js';

const USER = 'user-cond-1';
const SCOPE = 'c'.repeat(64);
const JWT = `h.${Buffer.from(JSON.stringify({ sub: USER })).toString('base64url')}.s`;

function legacyRow(name = 'notes', md = '# Notes\nhello\n', updatedAt = '2026-12-01T00:00:00Z') {
  return {
    id: `skill-${name}`,
    name,
    description: `Skill ${name}`,
    skill_md: md,
    source: 'local',
    status: 'active',
    updated_at: updatedAt,
    skill_folder_hash: createHash('sha256').update(md).digest('hex'),
    agent_targets: { notis: true, claude_code: true, codex: true, cursor: false },
  };
}

async function setupFixture(t, initialRows = [legacyRow()], initialVersion = 'a'.repeat(64)) {
  const home = await mkdtemp(join(tmpdir(), 'notis-cond-pull-'));
  t.after(() => rm(home, { recursive: true, force: true }));

  let cloudRows = structuredClone(initialRows);
  let snapshotVersion = initialVersion;
  const pullCalls = [];
  const pushCalls = [];
  const targetUpdates = [];

  const deps = {
    fetchSyncSettings: async () => ({
      user_id: USER,
      sync_enabled: true,
      last_synced_at: null,
      skill_sync_protocol: 2,
      sync_scope: SCOPE,
      agent_targets_conditional_updates: true,
    }),
    pullSkills: async (_serverUrl, _jwt, options) => {
      pullCalls.push(options ?? null);
      if (options?.knownSnapshotVersion && options.knownSnapshotVersion === snapshotVersion) {
        return {
          unchanged: true,
          snapshot_version: snapshotVersion,
          skills: [],
          sync_enabled: true,
          last_synced_at: '2026-12-07T21:00:00Z',
          skill_sync_protocol: 2,
          sync_scope: SCOPE,
        };
      }
      return {
        unchanged: false,
        snapshot_version: snapshotVersion,
        skills: structuredClone(cloudRows),
        sync_enabled: true,
        last_synced_at: '2026-12-07T21:00:00Z',
        skill_sync_protocol: 2,
        sync_scope: SCOPE,
      };
    },
    pushChangedSkills: async (_serverUrl, _jwt, skills) => {
      pushCalls.push(skills.map((s) => s.name));
      for (const local of skills) {
        const idx = cloudRows.findIndex((r) => r.name === local.name);
        const updated = legacyRow(local.name, local.skillMd, '2026-12-07T21:05:00Z');
        if (idx >= 0) cloudRows[idx] = updated;
        else cloudRows.push(updated);
      }
      snapshotVersion = 'b'.repeat(64);
      return { skills: skills.map((s) => ({ id: `skill-${s.name}`, name: s.name, action: 'updated' })) };
    },
    updateAgentTargets: async (_serverUrl, _jwt, skillId, patch) => {
      targetUpdates.push({ skillId, patch });
      const row = cloudRows.find((r) => r.id === skillId);
      row.agent_targets = { ...row.agent_targets, ...patch };
      row.updated_at = '2026-12-07T21:06:00Z';
      snapshotVersion = 'd'.repeat(64);
      return { success: true, agent_targets: row.agent_targets, updated_at: row.updated_at };
    },
  };

  return {
    home,
    deps,
    pullCalls,
    pushCalls,
    targetUpdates,
    setCloud(nextRows, nextVersion) {
      cloudRows = structuredClone(nextRows);
      snapshotVersion = nextVersion;
    },
    run: (options = {}, depOverrides = {}) =>
      runSkillSync('https://fixture.invalid', JWT, { ...deps, ...depOverrides }, { syncHome: home, ...options }),
  };
}

test('steady-state sync sends knownSnapshotVersion and short-circuits on unchanged without deleting local skills', async (t) => {
  const f = await setupFixture(t);
  const first = await f.run();
  assert.equal(first.downloaded, 1);
  assert.equal(f.pullCalls.length, 1);
  assert.equal(f.pullCalls[0], null);

  const second = await f.run();
  assert.equal(second.pulled, 1);
  assert.equal(second.downloaded, 0);
  assert.equal(second.deleted, 0);
  assert.equal(f.pullCalls.length, 2);
  assert.deepEqual(f.pullCalls[1], { knownSnapshotVersion: 'a'.repeat(64) });

  const skillFile = join(f.home, '.notis', 'skills', 'users', USER, 'skills', 'notes', 'SKILL.md');
  assert.equal(await readFile(skillFile, 'utf8'), '# Notes\nhello\n');
  const claudeLink = join(f.home, '.claude', 'skills', 'notes');
  assert.equal((await lstat(claudeLink)).isSymbolicLink(), true);
});

test('local edit triggers full pull fallback and push even when cloud snapshot is unchanged', async (t) => {
  const f = await setupFixture(t);
  await f.run();

  const skillFile = join(f.home, '.notis', 'skills', 'users', USER, 'skills', 'notes', 'SKILL.md');
  await writeFile(skillFile, '# Notes\nedited locally\n', 'utf8');

  const second = await f.run();
  assert.equal(second.pushed, 1);
  assert.deepEqual(f.pushCalls, [['notes']]);
  // Conditional pull -> unchanged -> local edit detected -> fallback full pull -> post-push full pull.
  assert.equal(f.pullCalls[1]?.knownSnapshotVersion, 'a'.repeat(64));
  assert.equal(f.pullCalls[2], null);
  assert.equal(await readFile(skillFile, 'utf8'), '# Notes\nedited locally\n');

  // Next poll uses the new post-push snapshot version and short-circuits cleanly.
  const third = await f.run();
  assert.equal(third.pushed, 0);
  assert.equal(f.pullCalls.at(-1)?.knownSnapshotVersion, 'b'.repeat(64));
});

test('deleting an external agent symlink falls back to full pull and deactivates that agent target', async (t) => {
  const f = await setupFixture(t);
  await f.run();

  const claudeLink = join(f.home, '.claude', 'skills', 'notes');
  await unlink(claudeLink);

  const second = await f.run();
  assert.equal(second.deactivated, 1);
  assert.deepEqual(f.targetUpdates, [{ skillId: 'skill-notes', patch: { claude_code: false } }]);
});

test('cloud update invalidates knownSnapshotVersion in one round trip and updates local disk', async (t) => {
  const f = await setupFixture(t);
  await f.run();

  f.setCloud([legacyRow('notes', '# Notes\nfrom cloud v2\n', '2026-12-07T21:10:00Z')], 'e'.repeat(64));
  const second = await f.run();
  assert.equal(second.downloaded, 1);
  assert.equal(f.pullCalls.length, 2);
  assert.deepEqual(f.pullCalls[1], { knownSnapshotVersion: 'a'.repeat(64) });

  const skillFile = join(f.home, '.notis', 'skills', 'users', USER, 'skills', 'notes', 'SKILL.md');
  assert.equal(await readFile(skillFile, 'utf8'), '# Notes\nfrom cloud v2\n');
});

test('switching linkAgentFolders mode forces a full unconditional pull', async (t) => {
  const f = await setupFixture(t);
  await f.run({ linkAgentFolders: false });
  await f.run({ linkAgentFolders: true });
  assert.equal(f.pullCalls.length, 2);
  assert.equal(f.pullCalls[1], null);
});

test('a new loose skill in an agent folder triggers fallback full pull and gets pushed', async (t) => {
  const f = await setupFixture(t);
  await f.run();

  const looseDir = join(f.home, '.claude', 'skills', 'brand-new');
  await mkdir(looseDir, { recursive: true });
  await writeFile(join(looseDir, 'SKILL.md'), '---\ndescription: Brand new\n---\n# Brand new\n', 'utf8');

  const second = await f.run();
  assert.equal(second.pushed, 1);
  assert.deepEqual(f.pushCalls, [['brand-new']]);
});

test('pullSkills sends known_snapshot_version only when supplied', async (t) => {
  const originalFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      skills: [],
      sync_enabled: true,
      last_synced_at: null,
      skill_sync_protocol: 2,
      unchanged: false,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await pullSkills('https://api.example.invalid', JWT);
  await pullSkills('https://api.example.invalid', JWT, { knownSnapshotVersion: 'f'.repeat(64) });
  assert.deepEqual(bodies[0], { skill_sync_protocol: 2 });
  assert.deepEqual(bodies[1], { skill_sync_protocol: 2, known_snapshot_version: 'f'.repeat(64) });
});
