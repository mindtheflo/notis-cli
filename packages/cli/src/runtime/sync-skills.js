import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readlink, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { reconcileBaseSkills } from './base-skills.js';

const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
const DEFAULT_LOCK_STALE_MS = 10 * 60_000;
const DEFAULT_DEAD_PID_GRACE_MS = 2_000;
const DEFAULT_LOCK_POLL_MS = 50;

let cachedPidNamespace;

async function currentPidNamespace() {
  if (cachedPidNamespace !== undefined) return cachedPidNamespace;
  if (process.platform !== 'linux') {
    cachedPidNamespace = null;
    return null;
  }
  try {
    cachedPidNamespace = await readlink('/proc/self/ns/pid');
  } catch {
    cachedPidNamespace = null;
  }
  return cachedPidNamespace;
}

function samePidNamespace(observedPidNs, activePidNs) {
  if (activePidNs === null) return observedPidNs === null;
  return observedPidNs === activePidNs;
}

function canReclaimLock(snapshot, { nowMs, staleMs, deadPidGraceMs, currentPidNs, isProcessAlive }) {
  if (!snapshot) return false;
  const ageMs = nowMs - snapshot.at;
  if (Number.isInteger(snapshot.pid) && snapshot.pid > 0 && samePidNamespace(snapshot.pidNs, currentPidNs)) {
    if (isProcessAlive(snapshot.pid)) return false;
    return ageMs > deadPidGraceMs;
  }
  return ageMs > staleMs;
}

async function lockSnapshot(lockDirectory) {
  try {
    const [raw, metadata] = await Promise.all([
      readFile(join(lockDirectory, 'owner'), 'utf8').catch(() => ''),
      stat(lockDirectory),
    ]);
    let owner = {};
    try {
      const parsed = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        owner = parsed;
      }
    } catch {
      // A lock left by an older CLI can lack its owner. Preserve the
      // directory mtime as a reclaimable ownerless lease.
    }
    const parsedPid = typeof owner.pid === 'number' ? owner.pid : Number.NaN;
    const parsedAt = typeof owner.at === 'number' ? owner.at : Number.NaN;
    return {
      id: typeof owner.id === 'string' ? owner.id : null,
      pid: Number.isInteger(parsedPid) && parsedPid > 0 ? parsedPid : null,
      pidNs: typeof owner.pidNs === 'string' && owner.pidNs ? owner.pidNs : null,
      at: Number.isFinite(parsedAt) ? parsedAt : metadata.mtimeMs,
      mtimeMs: metadata.mtimeMs,
    };
  } catch {
    return null;
  }
}

function sameLockSnapshot(left, right) {
  return Boolean(
    left
    && right
    && left.id === right.id
    && left.pid === right.pid
    && left.pidNs === right.pidNs
    && left.at === right.at
    && left.mtimeMs === right.mtimeMs,
  );
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function quarantineStaleLock(lockDirectory, snapshot) {
  const quarantineRoot = join(dirname(lockDirectory), '.stale-operation-locks');
  const snapshotToken = createHash('sha256')
    .update(JSON.stringify(snapshot))
    .digest('hex');
  await mkdir(quarantineRoot, { recursive: true, mode: 0o700 });
  try {
    // The deterministic destination is the compare-and-swap guard. If two
    // waiters observed the same stale owner, only one can move it here. The
    // retained non-empty tombstone prevents the loser from ever moving a new
    // live lock that appeared at the shared pathname in the meantime.
    await rename(lockDirectory, join(quarantineRoot, snapshotToken));
    return true;
  } catch (error) {
    if (['EEXIST', 'ENOTEMPTY', 'ENOENT'].includes(error?.code)) return false;
    throw error;
  }
}

/**
 * Acquires the lock by publishing a directory that already holds its owner: it is built in a private staging
 * folder and renamed onto the shared path, which fails while another owner's lock is there. The shared path
 * never holds an ownerless lock a reclaimer could take for stale, and a failed attempt only removes its own folder.
 */
async function publishOwnedLock(lockDirectory, owner) {
  const quarantineRoot = join(dirname(lockDirectory), '.stale-operation-locks');
  const staging = join(quarantineRoot, `staging.${owner.id}`);
  await mkdir(quarantineRoot, { recursive: true, mode: 0o700 });
  await mkdir(staging, { mode: 0o700 });
  try {
    await writeFile(join(staging, 'owner'), JSON.stringify(owner), { mode: 0o600 });
    await rename(staging, lockDirectory);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    // Held by another owner: renaming onto a directory that is not empty refuses (Windows says EPERM).
    const held = ['EEXIST', 'ENOTEMPTY'].includes(error?.code)
      || (error?.code === 'EPERM' && await lockSnapshot(lockDirectory) !== null);
    if (held) throw Object.assign(new Error('Lock held.'), { code: 'EEXIST' });
    throw error;
  }
}

async function releaseOwnedLock(lockDirectory, ownerId) {
  const owner = await lockSnapshot(lockDirectory);
  if (owner?.id !== ownerId) return;

  const quarantineRoot = join(dirname(lockDirectory), '.stale-operation-locks');
  const releasedDirectory = join(quarantineRoot, `released.${ownerId}`);
  await mkdir(quarantineRoot, { recursive: true, mode: 0o700 });
  try {
    // Moving the owned directory releases the shared pathname atomically.
    // Delete only the private destination so a waiter can safely acquire a new
    // lock without racing this owner's recursive cleanup.
    await rename(lockDirectory, releasedDirectory);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  await rm(releasedDirectory, { recursive: true, force: true });
}

/** Serialize Desktop and terminal skill sync across processes on one Mac. */
export async function withSkillSyncLock(callback, {
  home = homedir(),
  timeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  staleMs = DEFAULT_LOCK_STALE_MS,
  deadPidGraceMs,
  pollMs = DEFAULT_LOCK_POLL_MS,
  now = () => Date.now(),
  pidNamespace,
  isProcessAlive = processIsAlive,
} = {}) {
  const lockDirectory = join(home, '.notis', 'skills', '.operation-lock');
  const ownerId = `${process.pid}.${randomUUID()}`;
  const rawPidNs = pidNamespace === undefined ? await currentPidNamespace() : pidNamespace;
  const activePidNs = typeof rawPidNs === 'string' && rawPidNs ? rawPidNs : null;
  const effectiveDeadPidGraceMs = Math.min(staleMs, deadPidGraceMs ?? DEFAULT_DEAD_PID_GRACE_MS);
  const deadline = now() + timeoutMs;
  await mkdir(dirname(lockDirectory), { recursive: true, mode: 0o700 });

  for (;;) {
    // Check before staging so waiters polling a live lock do not create and
    // delete staging directories every 50 ms (or leak them if killed by a timeout).
    let observed = await lockSnapshot(lockDirectory);
    if (!observed) {
      try {
        await publishOwnedLock(lockDirectory, {
          id: ownerId,
          pid: process.pid,
          ...(activePidNs ? { pidNs: activePidNs } : {}),
          at: now(),
        });
        break;
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error;
      }
      observed = await lockSnapshot(lockDirectory);
    }

    if (canReclaimLock(observed, {
      nowMs: now(),
      staleMs,
      deadPidGraceMs: effectiveDeadPidGraceMs,
      currentPidNs: activePidNs,
      isProcessAlive,
    })) {
      // Require an unchanged observation interval before stealing. This avoids
      // racing a holder that is publishing or refreshing its owner lease.
      await delay(Math.max(pollMs, 10));
      const current = await lockSnapshot(lockDirectory);
      if (
        sameLockSnapshot(observed, current)
        && canReclaimLock(current, {
          nowMs: now(),
          staleMs,
          deadPidGraceMs: effectiveDeadPidGraceMs,
          currentPidNs: activePidNs,
          isProcessAlive,
        })
      ) {
        if (await quarantineStaleLock(lockDirectory, current)) continue;
      }
    }
    if (now() >= deadline) {
      throw new Error('Timed out waiting for another Notis skill sync to finish.');
    }
    await delay(pollMs);
  }

  const heartbeatMs = Math.max(10, Math.min(30_000, Math.floor(staleMs / 3)));
  let heartbeatStopped = false;
  let heartbeatInFlight = Promise.resolve();
  const refreshHeartbeat = async () => {
      if (heartbeatStopped) return;
      const temporaryOwnerPath = join(lockDirectory, `.owner.${ownerId}.tmp`);
      await writeFile(
        temporaryOwnerPath,
        JSON.stringify({
          id: ownerId,
          pid: process.pid,
          ...(activePidNs ? { pidNs: activePidNs } : {}),
          at: now(),
        }),
        { mode: 0o600 },
      );
      const owner = await lockSnapshot(lockDirectory);
      if (owner?.id !== ownerId) {
        await rm(temporaryOwnerPath, { force: true });
        return;
      }
      // If a stale-lock reclaimer moved this directory after the ownership
      // check, the source path disappears and rename fails instead of
      // overwriting the owner of a newly acquired lock at the shared path.
      await rename(temporaryOwnerPath, join(lockDirectory, 'owner'));
  };
  const heartbeat = setInterval(() => {
    // Serialize refreshes and retain the active promise so cleanup cannot race
    // a temporary owner write that was already in flight when the interval was
    // cleared.
    heartbeatInFlight = heartbeatInFlight
      .then(refreshHeartbeat)
      .catch(() => undefined);
  }, heartbeatMs);
  heartbeat.unref?.();

  try {
    return await callback();
  } finally {
    heartbeatStopped = true;
    clearInterval(heartbeat);
    await heartbeatInFlight;
    await releaseOwnedLock(lockDirectory, ownerId);
  }
}

/**
 * Shared CLI-owned orchestration for base-skill installation plus account sync.
 * Desktop injects the source engine that webpack bundles; the CLI command
 * injects the generated dist engine used by the published package.
 */
export async function reconcileAllSkills({
  serverUrl,
  jwt,
  honorSyncEnabled,
  userId = null,
  home,
  runAccountSync,
  reconcileBase = reconcileBaseSkills,
  lockOptions = {},
  linkAgentFolders = true,
}) {
  return withSkillSyncLock(async () => {
    // Base skills are linked from the account that owns the agent folders.
    const base = linkAgentFolders
      ? reconcileBase({ userId, ...(home ? { home } : {}) })
      : { skills: [], installed: 0, kept: 0, linked: 0, unchanged: 0, backups: [] };
    const account = await runAccountSync(
      serverUrl,
      jwt,
      {},
      {
        honorSyncEnabled,
        ...(home ? { syncHome: home } : {}),
        ...(linkAgentFolders ? {} : { linkAgentFolders: false }),
      },
    );
    return {
      ...account,
      baseSkills: base.skills,
      baseInstalled: base.installed,
      baseKept: base.kept ?? 0,
      baseLinked: base.linked,
      baseBackups: base.backups,
    };
  }, { ...lockOptions, ...(home ? { home } : {}) });
}
