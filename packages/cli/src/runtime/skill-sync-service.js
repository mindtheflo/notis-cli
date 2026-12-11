import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIVE_API_ORIGINS } from './api-hosts.js';
import { isValidProfileName, loadConfig } from './profiles.js';
import { withSkillSyncLock } from './sync-skills.js';


export const SKILL_SYNC_SERVICE_LABEL = 'ai.notis.skills-sync';
export const SYNC_SETTINGS_NEGATIVE_TTL_MS = 12 * 60 * 60 * 1000;
const bundlePath = fileURLToPath(new URL('../../dist/skill-sync-worker.mjs', import.meta.url));

function atomicWrite(target, value, mode = 0o600) {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, value, { mode });
  renameSync(temporary, target);
}

function xml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

export function syncSettingsCachePath(home = homedir()) {
  return join(home, '.notis', 'skills', 'sync-settings-cache.json');
}

function syncSettingsCacheKey(runtime, config = null) {
  const apiBase = typeof runtime?.apiBase === 'string' ? runtime.apiBase : '';
  const userId = typeof runtime?.oauthUserId === 'string' ? runtime.oauthUserId : '';
  const profileName = typeof runtime?.profileName === 'string' ? runtime.profileName : '';
  if (!apiBase || (!userId && !profileName)) return null;
  const profile = profileName && config?.profiles && typeof config.profiles === 'object'
    ? config.profiles[profileName]
    : null;
  const refreshToken = typeof profile?.oauth_refresh_token === 'string' && profile.oauth_refresh_token
    ? profile.oauth_refresh_token
    : (typeof runtime?.oauthRefreshToken === 'string' ? runtime.oauthRefreshToken : '');
  const grantTag = refreshToken ? createHash('sha256').update(refreshToken).digest('hex').slice(0, 12) : '';
  return grantTag ? `${apiBase}|${userId}|${profileName}|${grantTag}` : `${apiBase}|${userId}|${profileName}`;
}

function readSyncSettingsCache(cacheFile) {
  try {
    if (!existsSync(cacheFile)) return {};
    const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'));
    const entries = parsed?.entries;
    return entries && typeof entries === 'object' && !Array.isArray(entries) ? entries : {};
  } catch {
    return {};
  }
}

function isFreshNegativeEntry(entry, nowMs) {
  if (!entry || entry.sync_enabled !== false || typeof entry.checked_at !== 'number') return false;
  const ageMs = nowMs - entry.checked_at;
  return ageMs >= 0 && ageMs < SYNC_SETTINGS_NEGATIVE_TTL_MS;
}

export function isSkillSyncDisabledCached(runtime, { home = homedir(), now = Date.now, config = null } = {}) {
  const key = syncSettingsCacheKey(runtime, config);
  if (!key) return false;
  const entries = readSyncSettingsCache(syncSettingsCachePath(home));
  return isFreshNegativeEntry(entries[key], now());
}

export function recordSkillSyncDisabled(runtime, { home = homedir(), now = Date.now, config = null } = {}) {
  const key = syncSettingsCacheKey(runtime, config);
  if (!key) return;
  const cacheFile = syncSettingsCachePath(home);
  const nowMs = now();
  try {
    const existing = readSyncSettingsCache(cacheFile);
    const pruned = {};
    for (const [entryKey, entry] of Object.entries(existing)) {
      if (isFreshNegativeEntry(entry, nowMs)) pruned[entryKey] = entry;
    }
    pruned[key] = { sync_enabled: false, checked_at: nowMs };
    atomicWrite(cacheFile, JSON.stringify({ entries: pruned }, null, 2));
  } catch {
    // Best-effort local cache; never break CLI commands on read-only homes.
  }
}

export function invalidateSkillSyncSettingsCache({ home = homedir(), apiBase, userId, profileName } = {}) {
  const cacheFile = syncSettingsCachePath(home);
  if (!existsSync(cacheFile)) return;
  try {
    if (!apiBase && !userId && !profileName) {
      rmSync(cacheFile, { force: true });
      return;
    }
    const existing = readSyncSettingsCache(cacheFile);
    const remaining = {};
    let changed = false;
    for (const [entryKey, entry] of Object.entries(existing)) {
      const [entryApiBase = '', entryUserId = '', entryProfileName = ''] = entryKey.split('|');
      const matches = (!apiBase || entryApiBase === apiBase)
        && (!userId || entryUserId === userId)
        && (!profileName || entryProfileName === profileName);
      if (matches) {
        changed = true;
      } else {
        remaining[entryKey] = entry;
      }
    }
    if (!changed) return;
    if (Object.keys(remaining).length === 0) {
      rmSync(cacheFile, { force: true });
    } else {
      atomicWrite(cacheFile, JSON.stringify({ entries: remaining }, null, 2));
    }
  } catch {
    // Best-effort cache invalidation.
  }
}

export async function maybeInstallSkillSyncService(runtime, {
  config = loadConfig(), install = installSkillSyncService,
  fetchSettings, refresh, lockOptions, home = homedir(), platform = process.platform,
  now = Date.now,
} = {}) {
  const installOptions = lockOptions ? { lockOptions } : undefined;
  if (platform !== 'darwin' || runtime.credentialKind !== 'oauth'
    || config.current_profile !== runtime.profileName
    || !LIVE_API_ORIGINS.includes(runtime.apiBase)) return;
  // Ordinary commands must not steal another explicitly bound account's job.
  const plist = join(home, 'Library', 'LaunchAgents', `${SKILL_SYNC_SERVICE_LABEL}.plist`);
  if (existsSync(plist)) {
    const saved = readFileSync(plist, 'utf8');
    if (runtime.oauthUserId && [runtime.profileName, runtime.apiBase, runtime.oauthUserId]
      .every(value => saved.includes(`<string>${xml(value)}</string>`))) {
      return installOptions ? install(runtime, installOptions) : install(runtime);
    }
    return;
  }
  if (isSkillSyncDisabledCached(runtime, { home, now, config })) return;
  const refreshCredential = refresh || (await import('./oauth.js')).ensureFreshOAuthCredential;
  await refreshCredential(runtime);
  const getSettings = fetchSettings || (await import('../../dist/skill-sync/index.js')).fetchSyncSettings;
  const settings = await getSettings(runtime.apiBase, runtime.jwt);
  if (settings.sync_enabled && settings.user_id === runtime.oauthUserId) {
    invalidateSkillSyncSettingsCache({
      home,
      apiBase: runtime.apiBase,
      userId: runtime.oauthUserId,
      profileName: runtime.profileName,
    });
    return installOptions ? install(runtime, installOptions) : install(runtime);
  }
  if (settings.sync_enabled === false
    && (!settings.user_id || !runtime.oauthUserId || settings.user_id === runtime.oauthUserId)) {
    recordSkillSyncDisabled(runtime, { home, now, config });
  }
}

export async function installSkillSyncService(runtime, options = {}) {
  if ((options.platform || process.platform) !== 'darwin') return { status: 'unsupported_platform' };
  if (runtime.credentialKind !== 'oauth' || !runtime.oauthUserId
    || !LIVE_API_ORIGINS.includes(runtime.apiBase)) {
    return { status: 'skipped_non_personal_profile' };
  }
  // Registration upgrades must not kill a worker holding the filesystem lock,
  // nor race another CLI registering the same LaunchAgent.
  return withSkillSyncLock(() => installSkillSyncServiceLocked(runtime, options), {
    ...(options.lockOptions || {}),
    ...(options.home ? { home: options.home } : {}),
  });
}

async function installSkillSyncServiceLocked(runtime, {
  home = homedir(), platform = process.platform, nodePath = process.execPath,
  source = bundlePath, run = spawnSync, uid = process.getuid?.(),
} = {}) {
  // A single explicitly selected personal account owns global agent folders.
  // Development and hosted credentials must never enroll a machine-wide job.
  if (platform !== 'darwin') return { status: 'unsupported_platform' };
  if (runtime.credentialKind !== 'oauth' || runtime.envCredentialOverride
    || !isValidProfileName(runtime.profileName)
    || !LIVE_API_ORIGINS.includes(runtime.apiBase)) {
    return { status: 'skipped_non_personal_profile' };
  }
  const root = join(home, '.notis', 'skills', 'service');
  const bundle = readFileSync(source);
  const digest = createHash('sha256').update(bundle).digest('hex');
  const installedBundle = join(root, 'runtime', digest, 'worker.mjs');
  if (!existsSync(installedBundle)
    || !readFileSync(installedBundle).equals(bundle)) atomicWrite(installedBundle, bundle, 0o500);
  const args = [nodePath, installedBundle, runtime.profileName, runtime.apiBase, runtime.oauthUserId];
  if (!runtime.oauthUserId) return { status: 'skipped_missing_account' };
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${SKILL_SYNC_SERVICE_LABEL}</string>
<key>ProgramArguments</key><array>${args.map(value => `<string>${xml(value)}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${xml(root)}</string>
<key>StartInterval</key><integer>60</integer>
<key>ProcessType</key><string>Background</string>
</dict></plist>
`;
  const plistPath = join(home, 'Library', 'LaunchAgents', `${SKILL_SYNC_SERVICE_LABEL}.plist`);
  const domain = `gui/${uid}`;
  const target = `${domain}/${SKILL_SYNC_SERVICE_LABEL}`;
  const unchanged = existsSync(plistPath) && readFileSync(plistPath, 'utf8') === plist;
  const loaded = run('/bin/launchctl', ['print', target], { encoding: 'utf8', timeout: 5000 });
  if (unchanged && loaded.status === 0) return { status: 'installed', intervalSeconds: 60, profile: runtime.profileName };
  if (loaded.status === 0) {
    const stopped = run('/bin/launchctl', ['bootout', target], { encoding: 'utf8', timeout: 5000 });
    if (stopped.status !== 0) throw new Error('Could not update the existing automatic skill sync job');
  }
  atomicWrite(plistPath, plist);
  let started;
  // launchd may finish tearing down an old registration after bootout returns.
  for (let attempt = 0; attempt < 10; attempt++) {
    started = run('/bin/launchctl', ['bootstrap', domain, plistPath], { encoding: 'utf8', timeout: 5000 });
    if (started.status === 0) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (started?.status !== 0) throw new Error('Could not register automatic skill sync with macOS');
  return { status: 'installed', intervalSeconds: 60, profile: runtime.profileName };
}
