import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';
import { CliError, EXIT_CODES } from './errors.js';
import { withConfigFileWriteLock } from './config-lock.js';
import { getAuthRecovery, quoteShellArgument } from './auth-recovery.js';
import { channelFromProfile, cliCommandForChannel, pinnedReleaseChannel } from './channel.js';
import { resolveRetryEnabled } from './retry.js';
import { readAgentIdentity, readAgentRuntime } from './agent-identity.js';
import { selectAgentCredential } from './agent-credential.js';
import {
  LIVE_API_HOSTS,
  currentApiOrigin,
  isOnRetiredApiHost,
  renamedRetiredApiOrigin,
} from './api-hosts.js';

export const CONFIG_DIR = join(homedir(), '.notis');
export const CONFIG_FILE = join(CONFIG_DIR, 'config.json');
export const WORKSPACE_DIR = join(CONFIG_DIR, 'workspace');
export const DEFAULT_API_BASE = currentApiOrigin('stable');
export const NIGHTLY_API_BASE = currentApiOrigin('nightly');
export const DEFAULT_PROFILE = 'default';
const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LEGACY_DESKTOP_PROFILE_KEYS = [
  'jwt',
  'auth_mode',
  'refresh_token',
  'access_expires_at',
  'refresh_expires_at',
  'desktop_app_name',
  'desktop_pid',
];
const WORKTREE_RUNTIME_FILENAME = join('.context', 'notis-runtime.json');
// dev.sh keeps the lease's session tokens beside it in a mode-0600 file whose name says
// it holds secrets; notis-runtime.json itself holds none.
const WORKTREE_RUNTIME_SECRETS_FILENAME = 'notis-runtime-secrets.json';
const WORKTREE_ROUTING_FILENAME = join('.context', 'notis-routing.json');
// WHATWG URL keeps the brackets of an IPv6 hostname: `new URL('http://[::1]:8123').hostname` is '[::1]'.
const LOCAL_API_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function isValidProfileName(profileName) {
  return typeof profileName === 'string'
    && PROFILE_NAME_PATTERN.test(profileName)
    && !Object.hasOwn(Object.prototype, profileName);
}

function isSafeStoredProfileName(profileName) {
  return typeof profileName === 'string'
    && profileName.length > 0
    && !Object.hasOwn(Object.prototype, profileName);
}

export function profileExists(config, profileName) {
  const normalized = normalizeConfig(config);
  return isSafeStoredProfileName(profileName)
    && Object.hasOwn(normalized.profiles, profileName);
}

function assertValidProfileName(profileName) {
  if (isValidProfileName(profileName)) {
    return;
  }
  throw new CliError({
    code: 'profile_name_invalid',
    message: 'CLI profile names must start with a letter or number and contain only letters, numbers, dots, underscores, or hyphens (maximum 64 characters)',
    exitCode: EXIT_CODES.usage,
    hints: [
      { command: 'notis profile list', reason: 'See the valid profiles already on this machine' },
    ],
  });
}

/**
 * A profile is one account paired with one API endpoint.
 *
 * Only two credential shapes survive normalization: the browser-authorized
 * OAuth grant (`oauth_*`) that owns every real account, and the loopback
 * credential `./dev.sh` mints for its worktree test user (`dev_*`). Notis
 * Desktop used to write a Supabase access token here as `jwt`, plus the
 * `desktop_*` liveness hints the CLI used to tell people which app to reopen.
 * Dropping those keys on read is what actually retires that path: a config
 * left behind by an older Desktop build cannot silently keep authenticating
 * the CLI with a credential nothing renews anymore.
 */
function normalizeProfile(rawProfile = {}) {
  const raw = rawProfile && typeof rawProfile === 'object' ? rawProfile : {};
  return {
    api_base: typeof raw.api_base === 'string' ? raw.api_base : undefined,
    // Which published CLI build this profile runs (`stable` | `nightly`), as
    // the account reported it at login. Unknown values are dropped rather
    // than trusted: this key decides which code executes on the next run.
    release_channel: pinnedReleaseChannel(raw) || undefined,
    label: typeof raw.label === 'string' ? raw.label : undefined,
    dev_access_token:
      typeof raw.dev_access_token === 'string' ? raw.dev_access_token : undefined,
    dev_access_expires_at:
      typeof raw.dev_access_expires_at === 'number' ? raw.dev_access_expires_at : undefined,
    dev_user_id: typeof raw.dev_user_id === 'string' ? raw.dev_user_id : undefined,
    dev_workspace_root:
      typeof raw.dev_workspace_root === 'string' ? raw.dev_workspace_root : undefined,
    oauth_access_token:
      typeof raw.oauth_access_token === 'string' ? raw.oauth_access_token : undefined,
    oauth_refresh_token:
      typeof raw.oauth_refresh_token === 'string' ? raw.oauth_refresh_token : undefined,
    oauth_access_expires_at:
      typeof raw.oauth_access_expires_at === 'number' ? raw.oauth_access_expires_at : undefined,
    oauth_refresh_expires_at:
      typeof raw.oauth_refresh_expires_at === 'number' ? raw.oauth_refresh_expires_at : undefined,
    // True only when the token answer carried `refresh_expires_in`; otherwise
    // oauth_refresh_expires_at is the CLI's own guess and proves nothing.
    oauth_refresh_expiry_from_server:
      raw.oauth_refresh_expiry_from_server === true ? true : undefined,
    // A fingerprint of the refresh token the sign-in server refused with
    // `invalid_grant` (oauthGrantIsDead).
    oauth_refresh_rejected_for:
      typeof raw.oauth_refresh_rejected_for === 'string' ? raw.oauth_refresh_rejected_for : undefined,
    oauth_client_id:
      typeof raw.oauth_client_id === 'string' ? raw.oauth_client_id : undefined,
    oauth_issuer: typeof raw.oauth_issuer === 'string' ? raw.oauth_issuer : undefined,
    oauth_api_base: typeof raw.oauth_api_base === 'string' ? raw.oauth_api_base : undefined,
    oauth_resource: typeof raw.oauth_resource === 'string' ? raw.oauth_resource : undefined,
    oauth_scopes:
      Array.isArray(raw.oauth_scopes)
        ? raw.oauth_scopes.filter((scope) => typeof scope === 'string')
        : undefined,
    oauth_user_id: typeof raw.oauth_user_id === 'string' ? raw.oauth_user_id : undefined,
  };
}

export function normalizeConfig(rawConfig = {}) {
  const raw = rawConfig && typeof rawConfig === 'object' ? clone(rawConfig) : {};

  if (raw.profiles && typeof raw.profiles === 'object') {
    const profiles = {};
    for (const [name, profile] of Object.entries(raw.profiles)) {
      // Older CLI releases accepted arbitrary profile names. Keep every safe
      // own-property name readable; the stricter grammar applies only when a
      // command creates a new profile.
      if (!isSafeStoredProfileName(name) || !profile || typeof profile !== 'object') {
        continue;
      }
      profiles[name] = normalizeProfile(profile);
    }

    if (!Object.hasOwn(profiles, DEFAULT_PROFILE)) {
      profiles[DEFAULT_PROFILE] = {};
    }

    return {
      current_profile:
        typeof raw.current_profile === 'string'
        && Object.hasOwn(profiles, raw.current_profile)
          ? raw.current_profile
          : DEFAULT_PROFILE,
      profiles,
    };
  }

  return {
    current_profile: DEFAULT_PROFILE,
    profiles: { [DEFAULT_PROFILE]: normalizeProfile(raw) },
  };
}

export function profileHasCredential(profile = {}) {
  return Boolean(profile.oauth_access_token || profile.dev_access_token);
}

/**
 * Signed in as `notis profile list` and `profile use` report it. An OAuth
 * grant is used ahead of a dev token outside its lease, so it decides: one the
 * sign-in server proved dead (CLI-035) routes like a signed-out profile and
 * reads as one. Without a grant, a dev token is a sign-in.
 */
export function profileIsSignedIn(profile = {}, grantIsDead = oauthGrantIsDead(profile)) {
  if (profile.oauth_access_token) return !grantIsDead;
  return Boolean(profile.dev_access_token);
}

/**
 * Names every profile a switch can land on, newest config order preserved.
 * `notis profile use` and `--profile` both validate against this.
 */
export function listProfiles(config) {
  const normalized = normalizeConfig(config);
  return Object.entries(normalized.profiles).map(([name, profile]) => {
    // The stored profile alone: a NOTIS_JWT in this shell is not part of it.
    const routed = routingProfile(profile, {});
    const grantIsDead = oauthGrantIsDead(profile);
    const liveGrant = Boolean(profile.oauth_access_token) && !grantIsDead;
    return {
      name,
      active: name === normalized.current_profile,
      // Report the endpoint the stored profile routes to (CLI-036).
      // - A live OAuth grant: its recorded OAuth server, which commands use
      //   over any api_base an older Desktop release left behind; with none
      //   recorded, where getApiBase sends it (storedApiBase).
      // - Otherwise, where the next login starts (routingProfile), keeping the
      //   loopback address of a `./dev.sh` profile: getApiBase resolves a
      //   stale loopback value to the live API for routing, and showing that
      //   here would claim a dev profile targets production.
      api_base: liveGrant
        ? getOAuthApiBase(profile) || storedApiBase(profile)
        : isLocalApiBase(routed.api_base) ? routed.api_base : storedApiBase(routed),
      label: profile.label || null,
      credential_kind: profile.oauth_access_token
        ? 'oauth'
        : profile.dev_access_token
          ? 'dev'
          : null,
      user_id: profile.oauth_user_id || profile.dev_user_id || null,
      authenticated: profileIsSignedIn(profile, grantIsDead),
    };
  });
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
}

function findUp(filename, startDir = process.cwd(), boundary = null) {
  let current = resolve(startDir);
  const root = parse(current).root;
  while (true) {
    const candidate = join(current, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
    if (current === root || current === boundary) {
      return null;
    }
    current = dirname(current);
  }
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Sandboxed children may be allowed to observe the worktree lease but not
    // signal its dev.sh supervisor. POSIX EPERM proves that the PID exists;
    // ESRCH (and every other probe failure) does not.
    return error?.code === 'EPERM';
  }
}

// A dev.sh started inside another pid namespace (a preview stack) has a
// dev_pid this process cannot see at all: process.kill answers ESRCH exactly
// as for a dead supervisor. Its loopback backend still answers, so the lease
// counts as live when the lease's own API serves its schema, the readiness
// probe dev.sh itself waits on. Nothing answering (or an error status) keeps
// the refusal. The CLI resolves runtimes synchronously, so the probe runs in a
// short child process. One answer is not enough evidence of a dead stack: right
// after a Space create the backend can be busy for a moment, so the probe tries
// up to RUNTIME_API_PROBE_ATTEMPTS times within RUNTIME_API_PROBE_BUDGET_MS
// with a short backoff. Only a 2xx answer counts; redirects are never followed.
const RUNTIME_API_PROBE_TIMEOUT_MS = 1500;
const RUNTIME_API_PROBE_ATTEMPTS = 3;
const RUNTIME_API_PROBE_BUDGET_MS = 5000;
const RUNTIME_API_PROBE_BACKOFF_MS = [250, 750];
const RUNTIME_API_PROBE_SOURCE = `
const target = process.argv[1].replace(/\\/+$/, '') + '/openapi.json';
const deadline = Date.now() + ${RUNTIME_API_PROBE_BUDGET_MS};
const backoff = ${JSON.stringify(RUNTIME_API_PROBE_BACKOFF_MS)};
async function attempt(timeoutMs) {
  try {
    const response = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    response.body?.cancel().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}
(async () => {
  for (let index = 0; index < ${RUNTIME_API_PROBE_ATTEMPTS}; index += 1) {
    if (index > 0) {
      const pause = backoff[Math.min(index - 1, backoff.length - 1)];
      if (Date.now() + pause >= deadline) break;
      await new Promise((done) => setTimeout(done, pause));
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    if (await attempt(Math.min(${RUNTIME_API_PROBE_TIMEOUT_MS}, remaining))) process.exit(0);
  }
  process.exit(1);
})();
`;
const runtimeApiProbeResults = new Map();

function localRuntimeApiAnswers(apiBase) {
  if (runtimeApiProbeResults.has(apiBase)) {
    return runtimeApiProbeResults.get(apiBase);
  }
  let answered = false;
  try {
    const probe = spawnSync(process.execPath, ['-e', RUNTIME_API_PROBE_SOURCE, apiBase], {
      env: { PATH: process.env.PATH || '' },
      stdio: 'ignore',
      timeout: RUNTIME_API_PROBE_BUDGET_MS + 2500,
    });
    answered = probe.status === 0;
  } catch {
    answered = false;
  }
  runtimeApiProbeResults.set(apiBase, answered);
  return answered;
}

function devRuntimeIsAlive(pid, apiBase) {
  if (processIsAlive(pid)) {
    return true;
  }
  // A lease without a real supervisor pid was never written by dev.sh.
  return Number.isInteger(pid) && pid > 0 && localRuntimeApiAnswers(apiBase);
}

export function resolveWorktreeRuntime(startDir = process.cwd()) {
  if (
    process.env.NODE_ENV === 'test' &&
    process.env.NOTIS_TEST_DISABLE_WORKTREE_ROUTING === '1'
  ) {
    return null;
  }
  const routingPath = findUp(WORKTREE_ROUTING_FILENAME, startDir);
  // A nested worktree's persistent policy survives its lease. Never cross that
  // boundary and borrow a still-running ancestor worktree's credential/route.
  const boundary = routingPath ? dirname(dirname(routingPath)) : null;
  const runtimePath = findUp(WORKTREE_RUNTIME_FILENAME, startDir, boundary);
  const routing = routingPath ? readJsonFile(routingPath) : null;

  if (!runtimePath) {
    if (routing?.mode === 'local-only') {
      return {
        unavailable: new CliError({
          code: 'dev_runtime_unavailable',
          message: 'This worktree is local-only, but its dev.sh runtime is not active',
          exitCode: EXIT_CODES.network,
          hints: [
            { message: 'Start ./dev.sh in this worktree, then retry the command.' },
            { command: 'notis profile list', reason: 'Run against a live account profile instead' },
            { message: `Routing policy: ${routingPath}` },
          ],
        }),
      };
    }
    return null;
  }

  const runtime = readJsonFile(runtimePath);
  const secrets = readJsonFile(join(dirname(runtimePath), WORKTREE_RUNTIME_SECRETS_FILENAME));
  // The secrets of this same dev session win; a lease from an older dev.sh still carries
  // its token itself (kept as a fallback for one release).
  const sessionSecrets =
    secrets && runtime && secrets.dev_session_id === runtime.dev_session_id ? secrets : null;
  const apiBase = typeof runtime?.api_base === 'string' ? runtime.api_base.replace(/\/+$/, '') : '';
  const profile = typeof runtime?.profile === 'string' ? runtime.profile.trim() : '';
  const devAccessToken =
    typeof sessionSecrets?.dev_access_token === 'string' && sessionSecrets.dev_access_token.trim()
      ? sessionSecrets.dev_access_token.trim()
      : typeof runtime?.dev_access_token === 'string' ? runtime.dev_access_token.trim() : '';
  const desktopDeepLinkScheme =
    typeof runtime?.desktop_deep_link_scheme === 'string'
      ? runtime.desktop_deep_link_scheme.trim()
      : '';
  const pid = Number(runtime?.dev_pid);
  if (
    runtime?.mode !== 'local-only' ||
    !isLocalApiBase(apiBase) ||
    !profile ||
    !devAccessToken ||
    !devRuntimeIsAlive(pid, apiBase)
  ) {
    // Reported rather than thrown: an unusable lease must not stop someone
    // from listing profiles or switching to a live account from inside the
    // same checkout. resolveRuntimeProfile raises it only when a command is
    // about to route through the dead local backend.
    return {
      unavailable: new CliError({
        code: 'dev_runtime_unavailable',
        message: 'The local-only worktree runtime is stale or invalid',
        exitCode: EXIT_CODES.network,
        hints: [
          { message: 'Restart ./dev.sh in this worktree, then retry the command.' },
          { command: 'notis profile list', reason: 'Run against a live account profile instead' },
          { message: `Runtime lease: ${runtimePath}` },
        ],
      }),
    };
  }

  return {
    ...runtime,
    api_base: apiBase,
    profile,
    dev_access_token: devAccessToken,
    desktop_deep_link_scheme: desktopDeepLinkScheme || undefined,
    runtime_path: runtimePath,
    routing_path: routingPath,
  };
}

/**
 * Real account profiles live in one shared file. A `./dev.sh` worktree keeps
 * its synthetic profile credential in the worktree-owned runtime lease, so an
 * older CLI process cannot normalize it away while rewriting this file.
 */
export function resolveConfigFile() {
  const envConfigFile = process.env.NOTIS_CLI_CONFIG_FILE;
  if (envConfigFile) {
    return resolve(envConfigFile);
  }
  return CONFIG_FILE;
}

export function loadConfig() {
  const configFile = resolveConfigFile();
  if (!existsSync(configFile)) {
    return normalizeConfig({});
  }

  // Concurrent `notis` processes rewrite this file while others read it, so a
  // torn or corrupt read is expected rather than exceptional. Degrade to
  // "unauthenticated", which surfaces the actionable auth_missing error instead
  // of a raw SyntaxError from deep inside the runtime.
  try {
    return normalizeConfig(JSON.parse(readFileSync(configFile, 'utf-8')));
  } catch {
    return normalizeConfig({});
  }
}

function writeConfig(configFile, config) {
  let rawConfig = null;
  try {
    rawConfig = JSON.parse(readFileSync(configFile, 'utf-8'));
  } catch {
    // A missing or corrupt file has no upgrade fields to preserve.
  }
  const normalized = normalizeConfig(config);
  const persisted = clone(normalized);
  const rawProfiles = rawConfig?.profiles && typeof rawConfig.profiles === 'object'
    ? rawConfig.profiles
    : { [DEFAULT_PROFILE]: rawConfig };
  for (const [name, profile] of Object.entries(persisted.profiles)) {
    const rawProfile = Object.hasOwn(rawProfiles || {}, name) ? rawProfiles[name] : null;
    if (!rawProfile || typeof rawProfile !== 'object') continue;
    for (const key of LEGACY_DESKTOP_PROFILE_KEYS) {
      if (Object.hasOwn(rawProfile, key)) {
        profile[key] = rawProfile[key];
      }
    }
  }
  writeRawConfig(configFile, persisted);
}

function writeRawConfig(configFile, config) {
  mkdirSync(dirname(configFile), { recursive: true });
  const temporaryFile = `${configFile}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporaryFile, JSON.stringify(config, null, 2), { mode: 0o600 });
  renameSync(temporaryFile, configFile);
}

// Independent `notis` processes and Desktop all rewrite this file. The lock
// protocol lives in config-lock.js, shared with computer.json and mirrored by
// Desktop.
function withConfigWriteLock(callback) {
  return withConfigFileWriteLock(resolveConfigFile(), callback);
}

export function saveConfig(config) {
  return withConfigWriteLock((configFile) => {
    writeConfig(configFile, config);
  });
}

export function updateConfig(updater) {
  return withConfigWriteLock((configFile) => {
    const current = loadConfig();
    const updated = updater(normalizeConfig(current));
    const next = normalizeConfig(updated ?? current);
    writeConfig(configFile, next);
    return next;
  });
}

/**
 * Remove every profile owned by one worktree, plus stale localhost stubs that
 * use one of that worktree's generated profile names. Older builds sometimes
 * lost `dev_workspace_root`, so requiring the ownership marker alone leaves a
 * dead local profile behind after archive.
 *
 * Called by archive.sh, never by the CLI itself.
 *
 * Do this without normalizing the rest of the shared file. Archive cleanup can
 * run before a packaged Desktop upgrade has migrated its legacy `jwt`;
 * preserving unknown/raw fields here keeps that migrate-then-strip handoff
 * intact.
 */
export function removeOwnedDevProfiles(profileNames, workspaceRoot) {
  return withConfigWriteLock((configFile) => {
    let raw;
    try {
      raw = JSON.parse(readFileSync(configFile, 'utf-8'));
    } catch {
      return [];
    }
    if (!raw || typeof raw !== 'object' || !raw.profiles || typeof raw.profiles !== 'object') {
      return [];
    }

    const generatedNames = new Set(profileNames);
    const removed = [];
    for (const [name, profile] of Object.entries(raw.profiles)) {
      if (!profile || typeof profile !== 'object') {
        continue;
      }

      const ownedByWorkspace = profile.dev_workspace_root === workspaceRoot;
      const staleGeneratedLocalProfile = generatedNames.has(name)
        && !profile.dev_workspace_root
        && isLocalApiBase(profile.api_base);
      if (!ownedByWorkspace && !staleGeneratedLocalProfile) continue;

      delete raw.profiles[name];
      removed.push(name);
      if (raw.current_profile === name) raw.current_profile = DEFAULT_PROFILE;
    }
    if (removed.length > 0) writeRawConfig(configFile, raw);
    return removed;
  });
}

export function getProfile(config, profileName) {
  const normalized = normalizeConfig(config);
  return Object.hasOwn(normalized.profiles, profileName)
    ? normalized.profiles[profileName]
    : {};
}

export function getCurrentProfileName(config, preferredName) {
  const normalized = normalizeConfig(config);
  if (preferredName && Object.hasOwn(normalized.profiles, preferredName)) {
    return preferredName;
  }
  return normalized.current_profile || DEFAULT_PROFILE;
}

/**
 * Resolve which profile this invocation runs as.
 *
 * An explicit `--profile` / `NOTIS_PROFILE` always wins, including inside a
 * `./dev.sh` worktree: naming another account is the documented way to reach
 * production from a checkout whose local backend is wedged. With nothing
 * explicit, a live worktree lease selects its own dev profile, and otherwise
 * the switch persisted by `notis profile use` applies.
 */
export function resolveProfileSelection(
  globalOptions = {},
  worktreeRuntime = null,
  config,
  { allowUnknownProfile = false } = {},
) {
  const normalized = normalizeConfig(config);
  const requested = globalOptions.profile || process.env.NOTIS_PROFILE || '';
  if (requested) {
    const existingProfile = Object.hasOwn(normalized.profiles, requested);
    if (!existingProfile) {
      // Existing profiles may have names accepted by earlier releases. Only a
      // new profile created by login/start must satisfy today's grammar.
      assertValidProfileName(requested);
    }
    if (!existingProfile && !allowUnknownProfile) {
      throw new CliError({
        code: 'profile_unknown',
        message: `No CLI profile named "${requested}"`,
        exitCode: EXIT_CODES.usage,
        details: { known_profiles: Object.keys(normalized.profiles) },
        hints: [
          { command: 'notis profile list', reason: 'See which profiles this machine has' },
          {
            command: `notis login --profile ${quoteShellArgument(requested)}`,
            reason: 'Authorize a new account under this profile name',
          },
        ],
      });
    }
    return { profileName: requested, source: 'explicit' };
  }
  if (worktreeRuntime?.profile) {
    return { profileName: worktreeRuntime.profile, source: 'worktree' };
  }
  return {
    profileName: normalized.current_profile || DEFAULT_PROFILE,
    source: 'current',
  };
}

export function ensureProfile(config, profileName) {
  const normalized = normalizeConfig(config);
  if (!Object.hasOwn(normalized.profiles, profileName)) {
    assertValidProfileName(profileName);
    normalized.profiles[profileName] = {};
  }
  return normalized;
}

function isLocalApiBase(value) {
  if (typeof value !== 'string' || !value) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol) && LOCAL_API_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

export function isLiveApiBase(value) {
  if (typeof value !== 'string' || !value) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && LIVE_API_HOSTS.includes(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * What a logout or a Desktop sign-out keeps of a profile's route (CLI-034).
 *
 * The channel pin and a live API address were learned from the account being
 * signed out; the next sign-in learns them again. A loopback address stays
 * without a pin, and a custom endpoint, chosen on purpose, keeps its address
 * and pin, as routingProfile reads them.
 */
export function signedOutRoute(profile = {}) {
  const apiBase = profile.api_base;
  if (!apiBase || isLiveApiBase(apiBase)) return {};
  if (isLocalApiBase(apiBase)) return { api_base: apiBase };
  const releaseChannel = pinnedReleaseChannel(profile);
  return releaseChannel ? { api_base: apiBase, release_channel: releaseChannel } : { api_base: apiBase };
}

/**
 * The fields of a profile that may decide where it routes.
 *
 * A profile with no credential, or whose OAuth grant the sign-in server proved
 * dead (oauthGrantIsDead), has no account behind it: its channel pin
 * (`release_channel`, which normalization also fills from the older `beta`
 * and `channel` keys) and its live `api_base` are leftovers of an earlier
 * sign-in, which logouts and Desktop sign-outs before CLI-034 kept. The account may have
 * changed channel since, so a signed-out profile starts on stable, and the
 * login that follows moves a nightly account to its own API
 * (followAccountReleaseChannel). A custom endpoint keeps its pin: it was
 * chosen on purpose, not learned from an account. A loopback address stays
 * for inspection (getApiBase never routes to it without a lease) but loses
 * the pin. NOTIS_JWT supplies a credential without a route, so the profile
 * keeps routing it.
 */
export function routingProfile(profile = {}, env = process.env) {
  if (holdsAccount(profile) || env.NOTIS_JWT) return profile;
  const apiBase = profile.api_base;
  const local = isLocalApiBase(apiBase);
  if (apiBase && !local && !isLiveApiBase(apiBase)) return profile;
  const { api_base: _apiBase, oauth_api_base: _oauthApiBase, release_channel: _releaseChannel, ...rest } = profile;
  return local ? { ...rest, api_base: apiBase } : rest;
}

/**
 * A dev credential or a live OAuth grant, a refresh token alone included
 * (Desktop reads it so too). A grant the server proved dead is a leftover too.
 */
function holdsAccount(profile = {}) {
  if (profile.dev_access_token) return true;
  return Boolean(profile.oauth_access_token || profile.oauth_refresh_token)
    && !oauthGrantIsDead(profile);
}

/**
 * Whether an OAuth grant was minted while the nightly service answered as
 * `api-beta.notis.ai` (CLI-038): its issuer or the resource its tokens are for
 * names a retired API host. The service now checks issuer and audience
 * against its current names exactly (server/lib/cli_oauth_credentials.py
 * verify_cli_access_token) and keys refresh tokens by its current issuer, so
 * such a grant is refused everywhere, and its refresh endpoint is the domain
 * being removed. It counts as dead without asking the server: no request is
 * sent with it, and the next sign-in starts on stable (CLI-035).
 * A grant recorded only through a retired `oauth_api_base` but minted for the
 * current names is live and routes to the current name (getOAuthApiBase).
 */
export function oauthGrantOnRetiredAddress(profile = {}) {
  if (!profile.oauth_access_token && !profile.oauth_refresh_token) return false;
  return isOnRetiredApiHost(profile.oauth_issuer) || isOnRetiredApiHost(getOAuthResource(profile));
}

/** A fingerprint of a refresh token that holds no part of it. */
export function refreshTokenFingerprint(refreshToken) {
  return createHash('sha256').update(String(refreshToken)).digest('hex').slice(0, 32);
}

/**
 * Whether the stored OAuth grant can never be renewed, on evidence from the
 * sign-in server only:
 * - the server refused this very refresh token with `invalid_grant`
 *   (`oauth_refresh_rejected_for`, written by refreshOAuthCredential), or
 * - the access token lapsed and the refresh expiry the server itself sent
 *   (`oauth_refresh_expiry_from_server`) has passed.
 * An expiry the CLI filled in by default, or none at all, is unknown and never
 * makes a grant dead: such a profile keeps its route until a refresh answers.
 */
export function oauthGrantIsDead(profile = {}, nowSeconds = Math.floor(Date.now() / 1000)) {
  // A grant minted for a retired API name can never be used again (CLI-038).
  if (oauthGrantOnRetiredAddress(profile)) return true;
  const refreshToken = profile.oauth_refresh_token;
  if (!refreshToken) return false;
  if (
    typeof profile.oauth_refresh_rejected_for === 'string'
    && profile.oauth_refresh_rejected_for === refreshTokenFingerprint(refreshToken)
  ) {
    return true;
  }
  if (profile.oauth_refresh_expiry_from_server !== true) return false;
  const refreshExpiry = Number(profile.oauth_refresh_expires_at);
  const accessExpiry = getOAuthAccessExpiration(profile);
  return Number.isFinite(refreshExpiry) && refreshExpiry <= nowSeconds
    && accessExpiry !== null && accessExpiry <= nowSeconds;
}

/**
 * Pick the live Notis API for this profile.
 *
 * Nightly accounts (`users.release_channel = 'nightly'`, pinned on the profile
 * at login) hit the nightly API; everyone else hits api.notis.ai. Localhost is
 * never a default: only a `./dev.sh` profile backed by a live worktree lease
 * may retarget the CLI at loopback.
 */
export function resolveDefaultLiveApiBase(profile = {}) {
  const channel = pinnedReleaseChannel(profile)
    || (isLiveApiBase(profile.api_base) ? channelFromProfile({ api_base: profile.api_base }) : null);
  return channel === 'nightly' ? NIGHTLY_API_BASE : DEFAULT_API_BASE;
}

export function getApiBase(config, profileName, override) {
  if (override) {
    return override;
  }
  const env = process.env.NOTIS_API_BASE;
  if (env) {
    return env;
  }
  return storedApiBase(routingProfile(getProfile(config, profileName)));
}

/**
 * The address a profile's stored api_base routes to. A loopback api_base is
 * only meaningful while the `./dev.sh` that wrote it is still running, and
 * resolveRuntimeProfile checks that lease before it routes anywhere. Here —
 * with no lease in hand — a leftover localhost value resolves to the live API
 * rather than to a port nothing is listening on.
 */
function storedApiBase(profile = {}) {
  const profileApiBase = profile.api_base;
  if (typeof profileApiBase === 'string' && profileApiBase && !isLocalApiBase(profileApiBase)) {
    // api-beta.notis.ai is the retired name of the nightly API and is being
    // removed (docs/operations/release-channels-rollout.md): a profile that
    // still stores it reaches the same API under its current name (CLI-037).
    // Only the bare origin: an address with a port, path or query stays as stored.
    return renamedRetiredApiOrigin(profileApiBase) || profileApiBase.replace(/\/+$/, '');
  }
  return resolveDefaultLiveApiBase(profile);
}

export function isAgentMode(globalOptions = {}) {
  return process.env.NOTIS_AGENT === '1' || Boolean(globalOptions.agentMode);
}

export function isNonInteractive(globalOptions = {}) {
  if (process.env.NOTIS_NON_INTERACTIVE === '1') {
    return true;
  }
  if (globalOptions.nonInteractive) {
    return true;
  }
  return isAgentMode(globalOptions);
}

export function resolveOutputMode(globalOptions = {}) {
  if (globalOptions.json) {
    return 'json';
  }
  if (globalOptions.output) {
    return globalOptions.output;
  }
  if (process.env.NOTIS_OUTPUT) {
    return process.env.NOTIS_OUTPUT;
  }
  return !process.stdout.isTTY || isAgentMode(globalOptions) ? 'json' : 'table';
}

export function resolveTimeoutMs(globalOptions = {}) {
  const raw = globalOptions.timeoutMs || process.env.NOTIS_TIMEOUT_MS;
  if (!raw) {
    return 30000;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30000;
}

export function parseDebugEntitlementOverride(value = process.env.NOTIS_DEBUG_ENTITLEMENT_OVERRIDE) {
  if (!value) {
    return null;
  }
  const candidates = [value];
  try {
    candidates.push(Buffer.from(value, 'base64url').toString('utf-8'));
  } catch {
    // The plain JSON candidate below will provide the actionable error.
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Try the next supported encoding.
    }
  }
  throw new CliError({
    code: 'debug_entitlement_override_invalid',
    message: 'NOTIS_DEBUG_ENTITLEMENT_OVERRIDE must be a JSON object or base64url-encoded JSON object.',
    exitCode: EXIT_CODES.usage,
  });
}

export function getOAuthResource(profile = {}) {
  if (typeof profile.oauth_resource === 'string' && profile.oauth_resource) {
    return profile.oauth_resource.replace(/\/+$/, '');
  }
  if (typeof profile.oauth_access_token === 'string' && profile.oauth_access_token) {
    try {
      const parts = profile.oauth_access_token.split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
        if (typeof payload.aud === 'string' && payload.aud) {
          return payload.aud.replace(/\/+$/, '');
        }
      }
    } catch {
      // Legacy tokens without a readable audience fall back below.
    }
  }
  return null;
}

export function getOAuthApiBase(profile = {}) {
  if (typeof profile.oauth_api_base === 'string' && profile.oauth_api_base) {
    // A live grant recorded on a retired API name (its token minted for the
    // current one, see oauthGrantOnRetiredAddress) is served by the same
    // service under its current name (CLI-038).
    return renamedRetiredApiOrigin(profile.oauth_api_base)
      || profile.oauth_api_base.replace(/\/+$/, '');
  }
  const resource = getOAuthResource(profile);
  if (resource?.endsWith('/cli')) {
    return resource.slice(0, -'/cli'.length);
  }
  return null;
}

export function resolveRuntimeProfile(
  globalOptions = {},
  {
    requireAuth = true,
    includeDebugEntitlementOverride = true,
    allowUnknownProfile = false,
    allowUnavailableWorktree = false,
  } = {},
) {
  const resolvedWorktree = resolveWorktreeRuntime();
  const worktreeUnavailable = resolvedWorktree?.unavailable || null;
  const worktreeRuntime = worktreeUnavailable ? null : resolvedWorktree;
  const config = loadConfig();
  const { profileName, source: profileSource } = resolveProfileSelection(
    globalOptions,
    worktreeRuntime,
    config,
    { allowUnknownProfile },
  );
  // A dead lease is an error for every command that can leave the machine,
  // including unauthenticated health and OAuth calls. Only command specs that
  // are explicitly local may continue inside a stopped worktree.
  if (worktreeUnavailable && !allowUnavailableWorktree && profileSource !== 'explicit') {
    throw worktreeUnavailable;
  }
  // Only the synthetic profile exposed by `./dev.sh` is pinned to its loopback
  // backend.
  // Naming any other profile opts out of the worktree entirely, which is how a
  // developer reaches production from a checkout whose local API is down.
  const devRuntime =
    worktreeRuntime && worktreeRuntime.profile === profileName ? worktreeRuntime : null;
  const requestedApiBase = globalOptions.apiBase;
  if (
    devRuntime &&
    requestedApiBase &&
    requestedApiBase.replace(/\/+$/, '') !== devRuntime.api_base
  ) {
    throw new CliError({
      code: 'dev_runtime_route_mismatch',
      message: `Profile "${profileName}" is bound to this worktree and cannot route to ${requestedApiBase}`,
      exitCode: EXIT_CODES.usage,
      hints: [
        { message: `Expected local API: ${devRuntime.api_base}` },
        { command: 'notis profile list', reason: 'Switch to a profile that targets that API instead' },
      ],
    });
  }
  let apiBase = devRuntime
    ? devRuntime.api_base
    : getApiBase(config, profileName, globalOptions.apiBase);
  const profile = getProfile(config, profileName);
  const devJwt = devRuntime?.dev_access_token || profile.dev_access_token;
  const oauthJwt = profile.oauth_access_token;
  const envJwt = !devRuntime && !explicitProfileIsAnotherAccount(profileSource, profile, process.env.NOTIS_JWT)
    ? process.env.NOTIS_JWT
    : undefined;
  let jwt;
  let credentialKind;
  let agentEnvJwt = null;

  // A dev credential is a real Supabase token for the worktree's test user. It
  // is only ever spendable against the loopback backend that minted it, so a
  // profile holding one is unusable without its live lease rather than falling
  // through to the live API and authenticating there as the test user.
  if (requireAuth && !devRuntime && devJwt && !oauthJwt && !process.env.NOTIS_JWT) {
    throw new CliError({
      code: 'dev_runtime_unavailable',
      message: `Profile "${profileName}" is a ./dev.sh profile and its local runtime is not active`,
      exitCode: EXIT_CODES.network,
      details: { workspace_root: profile.dev_workspace_root || null },
      hints: [
        profile.dev_workspace_root
          ? { message: `Start ./dev.sh in ${profile.dev_workspace_root}, then retry.` }
          : { message: 'Start ./dev.sh in the worktree that owns this profile, then retry.' },
        { command: 'notis profile list', reason: 'Switch to a live account profile instead' },
      ],
    });
  }

  if (devRuntime && devJwt) {
    jwt = devJwt;
    credentialKind = 'worktree';
  } else if (envJwt) {
    jwt = envJwt;
    credentialKind = 'env';
    // A Cloud Computer command's credential naming its agent: the newest unexpired of it and its renewal
    // (agent-credential.js). Any other environment token is used as is.
    try {
      const selected = selectAgentCredential(envJwt, { configFile: resolveConfigFile() });
      if (selected) {
        jwt = selected.jwt;
        agentEnvJwt = envJwt;
      }
    } catch {
      // An unreadable cache leaves the environment token in use.
    }
  } else if (
    oauthJwt
    && !credentialIsExpired({ credentialKind: 'oauth', jwt: oauthJwt }, profile)
  ) {
    jwt = oauthJwt;
    credentialKind = 'oauth';
  } else if (oauthJwt) {
    // A lapsed access token is still usable through its rotating refresh token,
    // so preserve it and let transport refresh before the first request.
    jwt = oauthJwt;
    credentialKind = 'oauth';
  }
  const oauthApiBase = getOAuthApiBase(profile);
  const oauthResource = getOAuthResource(profile);
  // A requested retired API name is compared under its current name, like the
  // grant's own address (CLI-038).
  const normalizedRequestedApiBase = requestedApiBase
    ? (renamedRetiredApiOrigin(requestedApiBase) || requestedApiBase.replace(/\/+$/, ''))
    : null;
  if (
    requireAuth
    && credentialKind === 'oauth'
    // A retired grant is refused with its own error when it is first used.
    && !oauthGrantOnRetiredAddress(profile)
    && normalizedRequestedApiBase
    && oauthApiBase
    && normalizedRequestedApiBase !== oauthApiBase
  ) {
    throw new CliError({
      code: 'oauth_api_target_mismatch',
      message: (
        `The OAuth credential for profile ${profileName} belongs to ${oauthApiBase}, `
        + `not ${normalizedRequestedApiBase}`
      ),
      exitCode: EXIT_CODES.auth,
      hints: [{
        command: [
          cliCommandForChannel(channelFromProfile({ api_base: normalizedRequestedApiBase })),
          `--profile ${quoteShellArgument(profileName)}`,
          `--api-base ${quoteShellArgument(normalizedRequestedApiBase)}`,
          'login',
        ].join(' '),
        reason: 'Authorize a separate OAuth grant for the requested Notis environment',
      }],
    });
  }
  // A dead grant routes like a signed-out profile (routingProfile); it stays
  // the credential so its refresh still reports the server's refusal.
  if (credentialKind === 'oauth' && oauthApiBase && !requestedApiBase && !oauthGrantIsDead(profile)) {
    apiBase = oauthApiBase;
  }
  const agentMode = isAgentMode(globalOptions);
  const nonInteractive = isNonInteractive(globalOptions);
  const outputMode = resolveOutputMode(globalOptions);
  const timeoutMs = resolveTimeoutMs(globalOptions);
  const debugEntitlementOverride = includeDebugEntitlementOverride
    ? parseDebugEntitlementOverride()
    : null;

  if (requireAuth && !jwt) {
    throw new CliError({
      code: 'auth_missing',
      message: `Profile "${profileName}" has no Notis credential`,
      exitCode: EXIT_CODES.auth,
      hints: getAuthRecovery({ profileName, apiBase }, { mode: 'missing' }).hints,
    });
  }
  if (
    devRuntime?.expected_user_id &&
    (
      credentialKind === 'oauth'
        ? profile.oauth_user_id
        : getJwtSubject(jwt)
    ) !== devRuntime.expected_user_id
  ) {
    throw new CliError({
      code: 'dev_runtime_identity_mismatch',
      message: `Profile "${profileName}" no longer holds this worktree's test identity`,
      exitCode: EXIT_CODES.auth,
      hints: [
        { message: 'Restart ./dev.sh to restore the approved worktree identity.' },
        { message: `Expected user: ${devRuntime.expected_user_id}` },
      ],
    });
  }

  return {
    config,
    profileName,
    profileSource,
    profileLabel: profile.label,
    // Which published build serves this profile. Carried on the runtime so
    // every recovery hint prints the command that will actually run.
    channel: devRuntime
      ? null
      : channelFromProfile(
          (globalOptions.apiBase || process.env.NOTIS_API_BASE)
            // An explicit route owns this invocation even when the stored
            // profile is pinned to the opposite release channel.
            ? { api_base: apiBase }
            : { ...routingProfile(profile), api_base: apiBase },
        ),
    apiBase,
    requestedApiBase: normalizedRequestedApiBase,
    jwt,
    credentialKind,
    credentialSource: credentialKind,
    // The NOTIS_JWT of a managed agent credential, set only when `jwt` may be renewed (agent-credential.js).
    agentEnvJwt,
    oauthAccessToken: profile.oauth_access_token,
    oauthRefreshToken: profile.oauth_refresh_token,
    oauthAccessExpiresAt: profile.oauth_access_expires_at,
    oauthRefreshExpiresAt: profile.oauth_refresh_expires_at,
    oauthClientId: profile.oauth_client_id,
    oauthIssuer: profile.oauth_issuer,
    oauthApiBase,
    oauthResource,
    oauthScopes: profile.oauth_scopes || [],
    oauthUserId: profile.oauth_user_id,
    agentMode,
    nonInteractive,
    outputMode,
    timeoutMs,
    // Automatic retries of interrupted calls that are safe to repeat.
    retry: resolveRetryEnabled(globalOptions),
    // The agent this run declares (--agent-name / NOTIS_AGENT_NAME, ...), checked and sent by httpRequest.
    agentIdentity: readAgentIdentity(globalOptions),
    // Ambient runtime metadata (detected harness, model/effort, sandbox/thread context) sent even without a declaration.
    agentRuntime: readAgentRuntime(),
    debugEntitlementOverride,
    worktreeRuntime: devRuntime,
    detachedWorktreeRuntime: devRuntime ? null : worktreeRuntime,
    worktreeRuntimeUnavailable: worktreeUnavailable,
  };
}

export function getJwtExpiration(jwt) {
  if (typeof jwt !== 'string' || !jwt) {
    return null;
  }
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
}

/**
 * Whether `--profile <name>` names a signed-in account other than the inherited NOTIS_JWT's.
 *
 * NOTIS_JWT overrides every stored profile, so an agent's shell keeps acting as its user.
 * A profile named on the command line for another account is the caller choosing that
 * account: acting as the NOTIS_JWT user instead would send a test user's command to
 * the real account. The same account keeps NOTIS_JWT, which can name the agent.
 */
export function explicitProfileIsAnotherAccount(profileSource, profile, envJwt) {
  if (profileSource !== 'explicit' || !envJwt || !profile?.oauth_access_token) {
    return false;
  }
  const account = profile.oauth_user_id || getJwtSubject(profile.oauth_access_token);
  const inherited = getJwtSubject(envJwt);
  return Boolean(account && inherited && account !== inherited);
}

export function getJwtSubject(jwt) {
  if (typeof jwt !== 'string' || !jwt) {
    return null;
  }
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    return typeof payload.sub === 'string' && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

export function isJwtExpired(jwt, nowSeconds = Math.floor(Date.now() / 1000)) {
  const expiration = getJwtExpiration(jwt);
  return expiration !== null && expiration <= nowSeconds;
}

// Renew rotating OAuth access tokens before their server-side JWT `exp`
// boundary so network transit and sub-second clock skew never send a lapsed
// bearer token into an authenticated route.
export const OAUTH_PROACTIVE_REFRESH_LEAD_SECONDS = 60;

export function getOAuthAccessExpiration(profile = {}) {
  const rawStored = profile.oauth_access_expires_at;
  if (rawStored === null || rawStored === undefined || rawStored === '') {
    return null;
  }
  const stored = Number(rawStored);
  if (!Number.isFinite(stored)) {
    return null;
  }
  const jwtExp = getJwtExpiration(profile.oauth_access_token);
  return jwtExp !== null ? Math.min(stored, jwtExp) : stored;
}

export function oauthAccessNeedsRefresh(
  profile = {},
  nowSeconds = Math.floor(Date.now() / 1000),
  leadSeconds = OAUTH_PROACTIVE_REFRESH_LEAD_SECONDS,
) {
  if (credentialIsExpired({ credentialKind: 'oauth' }, profile, nowSeconds)) {
    return true;
  }
  const expiration = getOAuthAccessExpiration(profile);
  return expiration === null || expiration <= nowSeconds + leadSeconds;
}

export function credentialIsExpired(
  runtime,
  profile = {},
  nowSeconds = Math.floor(Date.now() / 1000),
) {
  // A credential with no declared kind is not one this CLI knows how to keep
  // alive, so it fails closed rather than defaulting to a permissive shape.
  const credentialKind = runtime?.credentialKind
    || (runtime?.credentialSource === 'env' ? 'env' : null);
  switch (credentialKind) {
    case 'oauth': {
      // A grant the server proved dead (oauthGrantIsDead) is spent even while
      // its access token has time left: the next use refreshes, so the issuer
      // reports the refusal, and its token never reaches the stable route.
      const expiration = getOAuthAccessExpiration(profile);
      return expiration === null || expiration <= nowSeconds
        || oauthGrantIsDead(profile, nowSeconds);
    }
    case 'env':
      // NOTIS_JWT is a complete override. Never combine it with expiry
      // metadata belonging to a different credential in the same profile.
      // A token with no readable `exp` is a personal API key, which never
      // expires, so let the server rather than the CLI reject it.
      {
        const expiration = getJwtExpiration(runtime?.jwt);
        return expiration !== null && expiration <= nowSeconds;
      }
    case 'worktree': {
      const rawExpiration = profile.dev_access_expires_at ?? getJwtExpiration(runtime?.jwt);
      // Every selected credential must carry an independently verifiable
      // expiry. Missing or malformed expiry metadata fails closed.
      if (rawExpiration === null || rawExpiration === undefined || rawExpiration === '') {
        return true;
      }
      const expiration = Number(rawExpiration);
      return !Number.isFinite(expiration) || expiration <= nowSeconds;
    }
    default:
      return true;
  }
}

export function workspacePath(appId) {
  return join(WORKSPACE_DIR, appId);
}
