import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { reconcileAllSkills, withSkillSyncLock } from '../src/runtime/sync-skills.js';

test('shared skill orchestration keeps base skills current when account sync is disabled', async (t) => {
  const fixtureHome = mkdtempSync(join(tmpdir(), 'notis-base-skill-lock-'));
  t.after(() => rmSync(fixtureHome, { recursive: true, force: true }));
  const calls = [];
  const result = await reconcileAllSkills({
    serverUrl: 'http://127.0.0.1:8000',
    jwt: 'header.payload.signature',
    honorSyncEnabled: true,
    home: fixtureHome,
    userId: 'canonical-user',
    runAccountSync: async (...args) => {
      calls.push(['account', ...args]);
      return { syncEnabled: false };
    },
    reconcileBase: (options) => {
      calls.push(['base', options]);
      return {
        installed: 4,
        linked: 16,
        unchanged: 0,
        backups: [],
        skills: ['notis-spaces', 'notis-query', 'notis-cli', 'notis-work-in-comment'],
      };
    },
  });

  assert.equal(calls[0][0], 'base');
  assert.equal(calls[0][1].userId, 'canonical-user');
  assert.equal(calls[1][0], 'account');
  assert.equal(result.syncEnabled, false);
  assert.deepEqual(result.baseSkills, ['notis-spaces', 'notis-query', 'notis-cli', 'notis-work-in-comment']);
  assert.equal(result.baseInstalled, 4);
});

test('shared skill orchestration serializes independent callers through a filesystem lock', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'notis-skill-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let releaseFirst;
  const firstBlocked = new Promise((resolve) => { releaseFirst = resolve; });
  let firstEntered;
  const entered = new Promise((resolve) => { firstEntered = resolve; });
  let baseCalls = 0;
  const options = {
    serverUrl: 'http://127.0.0.1:8000',
    jwt: 'header.payload.signature',
    honorSyncEnabled: false,
    home,
    lockOptions: { staleMs: 20, pollMs: 5, timeoutMs: 1_000 },
    reconcileBase: () => {
      baseCalls += 1;
      return { installed: 3, linked: 12, unchanged: 0, backups: [], skills: [] };
    },
  };

  const first = reconcileAllSkills({
    ...options,
    runAccountSync: async () => {
      firstEntered();
      await firstBlocked;
      return { syncEnabled: true };
    },
  });
  await entered;
  const second = reconcileAllSkills({
    ...options,
    runAccountSync: async () => ({ syncEnabled: true }),
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(baseCalls, 1);
  releaseFirst();
  await Promise.all([first, second]);
  assert.equal(baseCalls, 2);
});

test('shared skill orchestration reclaims a stale abandoned lock', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'notis-stale-skill-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lockDirectory = join(home, '.notis', 'skills', '.operation-lock');
  mkdirSync(lockDirectory, { recursive: true });
  writeFileSync(join(lockDirectory, 'owner'), JSON.stringify({ id: 'dead', at: 1 }));

  const result = await reconcileAllSkills({
    serverUrl: 'http://127.0.0.1:8000',
    jwt: 'header.payload.signature',
    honorSyncEnabled: false,
    home,
    lockOptions: { staleMs: 1 },
    reconcileBase: () => ({ installed: 3, linked: 12, unchanged: 0, backups: [], skills: [] }),
    runAccountSync: async () => ({ syncEnabled: true }),
  });

  assert.equal(result.syncEnabled, true);
});

test('shared skill orchestration reclaims a stale malformed owner file', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'notis-malformed-skill-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lockDirectory = join(home, '.notis', 'skills', '.operation-lock');
  mkdirSync(lockDirectory, { recursive: true });
  writeFileSync(join(lockDirectory, 'owner'), '{ truncated');
  const old = new Date(1_000);
  utimesSync(lockDirectory, old, old);

  const result = await reconcileAllSkills({
    serverUrl: 'http://127.0.0.1:8000',
    jwt: 'header.payload.signature',
    honorSyncEnabled: false,
    home,
    lockOptions: { staleMs: 1, pollMs: 5 },
    reconcileBase: () => ({ installed: 3, linked: 12, unchanged: 0, backups: [], skills: [] }),
    runAccountSync: async () => ({ syncEnabled: true }),
  });

  assert.equal(result.syncEnabled, true);
});

test('concurrent stale-lock reclaimers never overlap callbacks or delete the new owner', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'notis-concurrent-stale-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lockDirectory = join(home, '.notis', 'skills', '.operation-lock');
  mkdirSync(lockDirectory, { recursive: true });
  writeFileSync(join(lockDirectory, 'owner'), JSON.stringify({ id: 'one-dead-owner', at: 1 }));

  let active = 0;
  let maximumActive = 0;
  const entered = [];
  const callers = Array.from({ length: 5 }, (_, index) => reconcileAllSkills({
    serverUrl: 'http://127.0.0.1:8000',
    jwt: 'header.payload.signature',
    honorSyncEnabled: false,
    home,
    lockOptions: { staleMs: 1, pollMs: 2, timeoutMs: 2_000 },
    reconcileBase: () => ({ installed: 3, linked: 12, unchanged: 0, backups: [], skills: [] }),
    runAccountSync: async () => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      entered.push(index);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return { syncEnabled: true };
    },
  }));

  await Promise.all(callers);
  assert.equal(maximumActive, 1);
  assert.deepEqual([...entered].sort((a, b) => a - b), [0, 1, 2, 3, 4]);
});

test('an acquirer that finds a live lock leaves its owner in place and no staging folder behind', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'notis-held-skill-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const skills = join(home, '.notis', 'skills');
  const lockDirectory = join(skills, '.operation-lock');
  mkdirSync(lockDirectory, { recursive: true });
  const holder = JSON.stringify({ id: 'live-holder', pid: process.pid, at: Date.now() });
  writeFileSync(join(lockDirectory, 'owner'), holder);

  await assert.rejects(reconcileAllSkills({
    serverUrl: 'http://127.0.0.1:8000',
    jwt: 'header.payload.signature',
    honorSyncEnabled: false,
    home,
    lockOptions: { staleMs: 60_000, pollMs: 5, timeoutMs: 60 },
    reconcileBase: () => assert.fail('the held lock must keep the callback out'),
    runAccountSync: async () => ({ syncEnabled: true }),
  }));

  assert.equal(readFileSync(join(lockDirectory, 'owner'), 'utf8'), holder);
  const staging = existsSync(join(skills, '.stale-operation-locks'))
    ? readdirSync(join(skills, '.stale-operation-locks')).filter((name) => name.startsWith('staging.')) : [];
  assert.deepEqual(staging, []);
});

test('reclaims a dead-PID lock in the same PID namespace after deadPidGraceMs without waiting staleMs', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'notis-dead-pid-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lockDirectory = join(home, '.notis', 'skills', '.operation-lock');
  mkdirSync(lockDirectory, { recursive: true });
  const nowMs = 1_000_000;
  writeFileSync(
    join(lockDirectory, 'owner'),
    JSON.stringify({ id: 'dead-87533', pid: 87533, at: nowMs - 3_000 }),
  );

  let entered = false;
  await withSkillSyncLock(async () => {
    entered = true;
  }, {
    home,
    staleMs: 10 * 60_000,
    deadPidGraceMs: 2_000,
    pollMs: 5,
    timeoutMs: 1_000,
    now: () => nowMs,
    pidNamespace: null,
    isProcessAlive: () => false,
  });

  assert.equal(entered, true);
});

test('does not reclaim a lock from another PID namespace before staleMs even if its PID is absent here', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'notis-other-ns-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lockDirectory = join(home, '.notis', 'skills', '.operation-lock');
  mkdirSync(lockDirectory, { recursive: true });
  const nowMs = 1_000_000;
  const holder = JSON.stringify({ id: 'other-ns', pid: 42, pidNs: 'pid:[111]', at: nowMs - 5_000 });
  writeFileSync(join(lockDirectory, 'owner'), holder);

  let tick = nowMs;
  await assert.rejects(withSkillSyncLock(() => assert.fail('must not steal cross-namespace lock early'), {
    home,
    staleMs: 10 * 60_000,
    deadPidGraceMs: 2_000,
    pollMs: 5,
    timeoutMs: 40,
    now: () => {
      tick += 20;
      return tick;
    },
    pidNamespace: 'pid:[222]',
    isProcessAlive: () => false,
  }));

  assert.equal(readFileSync(join(lockDirectory, 'owner'), 'utf8'), holder);
});

test('reclaims a same-PID-namespace Linux dead-PID lock promptly after deadPidGraceMs', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'notis-same-ns-dead-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lockDirectory = join(home, '.notis', 'skills', '.operation-lock');
  mkdirSync(lockDirectory, { recursive: true });
  const nowMs = 1_000_000;
  writeFileSync(
    join(lockDirectory, 'owner'),
    JSON.stringify({ id: 'same-ns-dead', pid: 4242, pidNs: 'pid:[111]', at: nowMs - 3_000 }),
  );

  let entered = false;
  await withSkillSyncLock(async () => {
    entered = true;
  }, {
    home,
    staleMs: 10 * 60_000,
    deadPidGraceMs: 2_000,
    pollMs: 5,
    timeoutMs: 1_000,
    now: () => nowMs,
    pidNamespace: 'pid:[111]',
    isProcessAlive: () => false,
  });

  assert.equal(entered, true);
});

test('preserves staleMs for ownerless/invalid-PID locks and reclaims non-object owner files without staging churn', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'notis-ownerless-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const skillsDir = join(home, '.notis', 'skills');
  const lockDirectory = join(skillsDir, '.operation-lock');
  mkdirSync(lockDirectory, { recursive: true });
  const nowMs = 1_000_000;

  for (const rawPid of [null, 0, -1, '', false, true]) {
    const holder = JSON.stringify({ id: 'ownerless', pid: rawPid, at: nowMs - 5_000 });
    writeFileSync(join(lockDirectory, 'owner'), holder);
    let tick = nowMs;
    await assert.rejects(withSkillSyncLock(() => assert.fail(`pid=${String(rawPid)} must wait staleMs`), {
      home,
      staleMs: 10 * 60_000,
      deadPidGraceMs: 2_000,
      pollMs: 5,
      timeoutMs: 30,
      now: () => {
        tick += 15;
        return tick;
      },
      pidNamespace: null,
      isProcessAlive: () => false,
    }));
    assert.equal(readFileSync(join(lockDirectory, 'owner'), 'utf8'), holder);
  }
  assert.equal(existsSync(join(skillsDir, '.stale-operation-locks')), false);

  // Non-object JSON (`null`) still produces a valid ownerless snapshot and reclaims after staleMs.
  writeFileSync(join(lockDirectory, 'owner'), 'null');
  let entered = false;
  await withSkillSyncLock(async () => {
    entered = true;
  }, {
    home,
    staleMs: 10,
    deadPidGraceMs: 2_000,
    pollMs: 5,
    timeoutMs: 1_000,
    now: () => Date.now() + 60_000,
    pidNamespace: '',
    isProcessAlive: () => false,
  });
  assert.equal(entered, true);

  // Explicit deadPidGraceMs larger than staleMs still clamps to staleMs.
  mkdirSync(lockDirectory, { recursive: true });
  writeFileSync(join(lockDirectory, 'owner'), JSON.stringify({ id: 'clamped', pid: 87533, at: nowMs - 1_000 }));
  let clampedEntered = false;
  await withSkillSyncLock(async () => {
    clampedEntered = true;
  }, {
    home,
    staleMs: 500,
    deadPidGraceMs: 2_000,
    pollMs: 5,
    timeoutMs: 1_000,
    now: () => nowMs,
    pidNamespace: null,
    isProcessAlive: () => false,
  });
  assert.equal(clampedEntered, true);
});
