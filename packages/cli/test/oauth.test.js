import test from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { CLOUD_COMPUTER_MARKER } from '../src/runtime/cloud-computer-root.js';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { channel as diagnosticsChannel } from 'node:diagnostics_channel';
import { EventEmitter, once } from 'node:events';
import { createServer, request } from 'node:http';
import { createConnection, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { join } from 'node:path';
import { promisify } from 'node:util';

import {
  OAUTH_PROACTIVE_REFRESH_LEAD_SECONDS,
  credentialIsExpired,
  ensureProfile,
  getApiBase,
  getOAuthAccessExpiration,
  getProfile,
  listProfiles,
  loadConfig,
  normalizeConfig,
  oauthAccessNeedsRefresh,
  refreshTokenFingerprint,
  resolveRuntimeProfile,
  saveConfig,
  updateConfig,
} from '../src/runtime/profiles.js';
import {
  DEFAULT_CLI_OAUTH_SCOPES,
  browserOpenCommand,
  buildAuthorizeUrl,
  canOpenBrowser,
  cliMatchingCode,
  openBrowserForAgent,
  createLoopbackReceiver,
  discoverCliOAuth,
  ensureFreshOAuthCredential,
  acquireListenerGlobalLock,
  clearListenerState,
  listenerProcessIsAlive,
  listenerChildEnvironment,
  loopbackReachesTheUsersBrowser,
  loginWithOAuth,
  logoutOAuth,
  refreshOAuthCredential,
  releaseListenerGlobalLock,
  runDetachedLoginListener,
  stopPendingListener,
} from '../src/runtime/oauth.js';
import {
  authCommandSpecs,
  loginAgentAuthorizationPresentation,
  logoutHumanSummary,
} from '../src/command-specs/auth.js';
import { OutputManager } from '../src/runtime/output.js';
import { activeRuntimeUserId } from '../src/command-specs/meta.js';

const future = 4102444800;
const execFileAsync = promisify(execFile);

// This file exercises direct config writers as well as spawned CLI processes.
// Give the entire test process a scratch config before any test runs so a
// missed per-case override can never rewrite the developer's real
// ~/.notis/config.json.
const suiteConfigHome = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-suite-'));
const suiteConfigFile = join(suiteConfigHome, 'config.json');
const configFileBeforeSuite = process.env.NOTIS_CLI_CONFIG_FILE;
process.env.NOTIS_CLI_CONFIG_FILE = suiteConfigFile;
test.after(() => {
  if (configFileBeforeSuite === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
  else process.env.NOTIS_CLI_CONFIG_FILE = configFileBeforeSuite;
});
// A refresh also takes ~/.notis/oauth.lock in the home folder. Point HOME at
// the scratch folder too, so no test can hold or remove the lock that a real
// CLI on this computer is using.
const homeBeforeSuite = process.env.HOME;
process.env.HOME = suiteConfigHome;
test.after(() => {
  if (homeBeforeSuite === undefined) delete process.env.HOME;
  else process.env.HOME = homeBeforeSuite;
});

// The config path is process-global now that every profile lives in one file,
// so a test that writes to a scratch config has to scope the env var itself.
function withConfigFile(configFile, run) {
  const previous = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previous;
  }
}

function makeJwt(sub = 'oauth-user', exp = future) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'at+jwt' })}.${encode({ sub, exp })}.sig`;
}

function httpGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf-8'),
      }));
    });
    req.once('error', reject);
    req.end();
  });
}

test('machine output can emit the authorization URL on stderr before login waits', async () => {
  assert.equal(typeof OutputManager.prototype.note, 'function');
  assert.equal(typeof OutputManager.prototype.notice, 'function');
  const outputModule = new URL('../src/runtime/output.js', import.meta.url).href;
  const result = await execFileAsync(process.execPath, [
    '--input-type=module',
    '-e',
    `import { OutputManager } from ${JSON.stringify(outputModule)}; new OutputManager({ outputMode: 'json' }).notice('Authorize Notis CLI: https://example.test');`,
  ]);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'Authorize Notis CLI: https://example.test\n');
});

test('a Notis Cloud Computer never sends the user browser to its private loopback', () => {
  if (existsSync(CLOUD_COMPUTER_MARKER) || existsSync('/.dockerenv')) {
    assert.equal(loopbackReachesTheUsersBrowser({}, undefined, 'darwin'), false,
      'the real host markers override even a desktop platform hint outside the fixture');
  }
  assert.equal(
    loopbackReachesTheUsersBrowser(
      {},
      (path) => path === CLOUD_COMPUTER_MARKER,
    ),
    false,
  );
});

test('unknown headless Linux hosts fail closed to the code handoff', () => {
  assert.equal(loopbackReachesTheUsersBrowser({}, () => false, 'linux'), false);
  assert.equal(
    loopbackReachesTheUsersBrowser({ CI: 'true', DISPLAY: ':0' }, () => false, 'linux'),
    false,
  );
  assert.equal(
    loopbackReachesTheUsersBrowser({ WAYLAND_DISPLAY: 'wayland-0' }, () => false, 'linux'),
    true,
  );
  assert.equal(loopbackReachesTheUsersBrowser({}, () => false, 'darwin'), true);
});

test('disabled remote-environment flags do not hide a reachable local loopback', () => {
  const disabledMarkers = {
    CI: 'false',
    GITHUB_ACTIONS: '0',
    VERCEL: 'off',
    RENDER: 'NO',
  };
  assert.equal(loopbackReachesTheUsersBrowser(disabledMarkers, () => false, 'darwin'), true);
  assert.equal(
    loopbackReachesTheUsersBrowser(
      { ...disabledMarkers, DISPLAY: ':0' },
      () => false,
      'linux',
    ),
    true,
  );
  assert.equal(loopbackReachesTheUsersBrowser({ CI: 'true' }, () => false, 'darwin'), false);
  assert.equal(loopbackReachesTheUsersBrowser({ VERCEL: '1' }, () => false, 'darwin'), false);
});

test('the global listener lock stays live through slow work and releases by owner', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-global-lock-')), 'config.json');
  await withConfigFileAsync(configFile, async () => {
    const first = await acquireListenerGlobalLock({
      staleMs: 40,
      waitMs: 500,
      heartbeatMs: 10,
    });
    let secondAcquired = false;
    const secondPromise = acquireListenerGlobalLock({
      staleMs: 40,
      waitMs: 500,
      heartbeatMs: 10,
    }).then((lock) => {
      secondAcquired = true;
      return lock;
    });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(secondAcquired, false, 'a heartbeat must prevent stealing a live lock');
    releaseListenerGlobalLock(first);
    const second = await secondPromise;
    releaseListenerGlobalLock(first);
    assert.equal(existsSync(second.lockDir), true, 'an old owner must not remove its successor');
    releaseListenerGlobalLock(second);
  });
});

test('OAuth profile fields survive normalization in profile and legacy config shapes', () => {
  const fields = {
    oauth_access_token: makeJwt(),
    oauth_refresh_token: 'refresh-token',
    oauth_access_expires_at: future,
    oauth_refresh_expires_at: future + 3600,
    oauth_client_id: 'notis_cli',
    oauth_issuer: 'https://api.notis.ai',
    oauth_api_base: 'https://api.notis.ai',
    oauth_resource: 'https://api.notis.ai/cli',
    oauth_scopes: ['notis:read', 'notis:spaces'],
    oauth_user_id: 'oauth-user',
  };

  const profiled = normalizeConfig({
    current_profile: 'default',
    profiles: { default: fields },
  }).profiles.default;
  const legacy = normalizeConfig(fields).profiles.default;
  for (const [key, value] of Object.entries(fields)) {
    assert.deepEqual(profiled[key], value);
    assert.deepEqual(legacy[key], value);
  }
});

test('credential expiry is kind-specific and fails closed when expiry is missing', () => {
  assert.equal(credentialIsExpired(
    { credentialKind: 'oauth' },
    { oauth_access_expires_at: future },
  ), false);
  assert.equal(credentialIsExpired({ credentialKind: 'oauth' }, {}), true);
  assert.equal(credentialIsExpired(
    { credentialKind: 'worktree', jwt: makeJwt() },
    {},
  ), false);
  assert.equal(credentialIsExpired(
    { credentialKind: 'worktree', jwt: 'opaque-without-expiry' },
    {},
  ), true);
  // A credential shape this CLI does not know how to renew must never be
  // treated as live just because it happens to carry a future `exp`.
  assert.equal(credentialIsExpired({ jwt: makeJwt() }, {}), true);
  assert.equal(credentialIsExpired(
    { credentialKind: 'env', jwt: makeJwt() },
    { oauth_access_expires_at: 1 },
  ), false);
  assert.equal(credentialIsExpired(
    { credentialKind: 'env', jwt: makeJwt('env-user', 1) },
    { oauth_access_expires_at: future },
  ), true);
});

test('active runtime identity follows the credential actually selected', () => {
  assert.equal(activeRuntimeUserId({
    credentialKind: 'worktree',
    jwt: makeJwt('dev-user'),
    oauthUserId: 'stale-oauth-user',
  }), 'dev-user');
  assert.equal(activeRuntimeUserId({
    credentialKind: 'oauth',
    jwt: makeJwt('oauth-token-user'),
    oauthUserId: 'oauth-user',
  }), 'oauth-user');
});

test('Windows browser opening does not pass OAuth query parameters through cmd.exe', () => {
  const url = 'https://api.example.com/oauth/authorize?client_id=notis_cli&state=abc';
  assert.deepEqual(browserOpenCommand(url, 'win32'), {
    command: 'rundll32.exe',
    args: ['url.dll,FileProtocolHandler', url],
  });
});

test('runtime selection follows the active profile and its own OAuth grant', () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-precedence-'));
  const configFile = join(home, 'config.json');
  mkdirSync(home, { recursive: true });
  const writeConfig = (profiles, currentProfile = 'default') => writeFileSync(
    configFile,
    JSON.stringify({ current_profile: currentProfile, profiles }),
  );
  const previousConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  const previousDisableRouting = process.env.NOTIS_TEST_DISABLE_WORKTREE_ROUTING;
  const previousNodeEnv = process.env.NODE_ENV;
  const previousJwt = process.env.NOTIS_JWT;
  const previousProfile = process.env.NOTIS_PROFILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  process.env.NOTIS_TEST_DISABLE_WORKTREE_ROUTING = '1';
  process.env.NODE_ENV = 'test';
  delete process.env.NOTIS_JWT;
  delete process.env.NOTIS_PROFILE;
  try {
    // A credential Notis Desktop left behind is inert: the profile reads as
    // signed out rather than authenticating with a token nothing renews.
    writeConfig({ default: { jwt: makeJwt('desktop-user'), access_expires_at: future } });
    assert.throws(
      () => resolveRuntimeProfile({}, { requireAuth: true }),
      (error) => error?.code === 'auth_missing',
    );

    writeConfig({
      default: {
        oauth_access_token: makeJwt('oauth-user'),
        oauth_access_expires_at: future,
        oauth_api_base: 'https://api.notis.ai',
        oauth_resource: 'https://api.notis.ai/cli',
        oauth_user_id: 'oauth-user',
      },
    });
    const oauth = resolveRuntimeProfile({}, { requireAuth: true });
    assert.equal(oauth.credentialKind, 'oauth');
    assert.equal(oauth.oauthUserId, 'oauth-user');
    assert.equal(oauth.apiBase, 'https://api.notis.ai');
    assert.equal(oauth.oauthResource, 'https://api.notis.ai/cli');
    let mismatch;
    assert.throws(
      () => resolveRuntimeProfile(
        { apiBase: 'https://api-beta.notis.ai' },
        { requireAuth: true },
      ),
      (error) => {
        mismatch = error;
        return error?.code === 'oauth_api_target_mismatch';
      },
    );
    assert.match(mismatch.hints[0].command, / login$/);
    assert.doesNotMatch(mismatch.hints[0].command, /--force/);

    // Switching the active profile picks up the other account's grant and its
    // endpoint together, and leaves the first account's credential in place.
    writeConfig({
      default: {
        oauth_access_token: makeJwt('oauth-user'),
        oauth_access_expires_at: future,
        oauth_api_base: 'https://api.notis.ai',
        oauth_user_id: 'oauth-user',
      },
      beta: {
        oauth_access_token: makeJwt('beta-user'),
        oauth_access_expires_at: future,
        oauth_api_base: 'https://api-nightly.notis.ai',
        oauth_user_id: 'beta-user',
      },
    }, 'beta');
    const active = resolveRuntimeProfile({}, { requireAuth: true });
    assert.equal(active.profileName, 'beta');
    assert.equal(active.profileSource, 'current');
    assert.equal(active.apiBase, 'https://api-nightly.notis.ai');
    assert.equal(active.oauthUserId, 'beta-user');

    const explicit = resolveRuntimeProfile({ profile: 'default' }, { requireAuth: true });
    assert.equal(explicit.profileName, 'default');
    assert.equal(explicit.profileSource, 'explicit');
    assert.equal(explicit.oauthUserId, 'oauth-user');

    // A lapsed access token still resolves so transport can refresh it.
    writeConfig({
      default: {
        oauth_access_token: makeJwt('oauth-user', 1),
        oauth_access_expires_at: 1,
        oauth_refresh_token: 'refresh-token',
        oauth_user_id: 'oauth-user',
      },
    });
    const refreshableOauth = resolveRuntimeProfile({}, { requireAuth: true });
    assert.equal(refreshableOauth.credentialKind, 'oauth');
    assert.equal(refreshableOauth.oauthRefreshToken, 'refresh-token');
  } finally {
    if (previousConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previousConfig;
    if (previousDisableRouting === undefined) delete process.env.NOTIS_TEST_DISABLE_WORKTREE_ROUTING;
    else process.env.NOTIS_TEST_DISABLE_WORKTREE_ROUTING = previousDisableRouting;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousJwt === undefined) delete process.env.NOTIS_JWT;
    else process.env.NOTIS_JWT = previousJwt;
    if (previousProfile === undefined) delete process.env.NOTIS_PROFILE;
    else process.env.NOTIS_PROFILE = previousProfile;
  }
});

test('OAuth refresh routes to the grant it belongs to, not the profile api_base', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-environment-'));
  const configFile = join(home, 'config.json');
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: 'https://api-beta.notis.ai',
        oauth_access_token: makeJwt('oauth-user', 1),
        oauth_refresh_token: 'refresh-token',
        oauth_access_expires_at: 1,
        oauth_refresh_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: 'https://mcp.notis.ai',
        oauth_api_base: 'https://api.notis.ai',
        oauth_resource: 'https://api.notis.ai/cli',
        oauth_scopes: ['notis:read'],
        oauth_user_id: 'oauth-user',
      },
    },
  }));
  const previousConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  const runtime = {
    apiBase: 'https://api-beta.notis.ai',
    profileName: 'default',
    credentialKind: 'oauth',
    oauthAccessToken: makeJwt('oauth-user', 1),
  };
  try {
    const refreshed = await refreshOAuthCredential(runtime, async (url, init) => {
      assert.equal(url, 'https://mcp.notis.ai/oauth/token');
      assert.equal(init.body.get('resource'), 'https://api.notis.ai/cli');
      return new Response(JSON.stringify({
        access_token: makeJwt('oauth-user'),
        refresh_token: 'rotated-refresh-token',
        expires_in: 3600,
        refresh_expires_in: 7200,
        scope: 'notis:read',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    assert.equal(refreshed, true);
    assert.equal(runtime.apiBase, 'https://api.notis.ai');
    assert.equal(runtime.oauthResource, 'https://api.notis.ai/cli');
    const stored = JSON.parse(readFileSync(configFile, 'utf-8')).profiles.default;
    // The refreshed grant is the authority on the endpoint: a profile is one
    // account on one API, and this token is only accepted by that one.
    assert.equal(stored.api_base, 'https://api.notis.ai');
    assert.equal(stored.oauth_api_base, 'https://api.notis.ai');
    assert.equal(stored.oauth_resource, 'https://api.notis.ai/cli');
  } finally {
    if (previousConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previousConfig;
  }
});

test('OAuth refresh never revokes a renewed sign-in it could not save', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-refresh-persist-failure-'));
  const configFile = join(home, 'config.json');
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: 'https://api.notis.ai',
        oauth_access_token: makeJwt('oauth-user', 1),
        oauth_refresh_token: 'old-refresh-token',
        oauth_access_expires_at: 1,
        oauth_refresh_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: 'https://mcp.notis.ai',
        oauth_api_base: 'https://api.notis.ai',
        oauth_resource: 'https://api.notis.ai/cli',
        oauth_scopes: ['notis:read'],
        oauth_user_id: 'oauth-user',
      },
    },
  }));
  const previousConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  const revoked = [];
  try {
    await assert.rejects(refreshOAuthCredential({
      apiBase: 'https://api.notis.ai',
      profileName: 'default',
      credentialKind: 'oauth',
      oauthAccessToken: makeJwt('oauth-user', 1),
    }, async (url, init) => {
      if (String(url).endsWith('/oauth/token')) {
        rmSync(configFile);
        mkdirSync(configFile);
        return new Response(JSON.stringify({
          access_token: makeJwt('oauth-user'),
          refresh_token: 'rotated-unpersisted-refresh',
          expires_in: 3600,
          refresh_expires_in: 7200,
          scope: 'notis:read',
        }));
      }
      if (String(url).endsWith('/oauth/revoke')) {
        revoked.push(new URLSearchParams(init.body).get('token'));
        return new Response('{}');
      }
      throw new Error(`Unexpected URL: ${url}`);
    }), (error) => {
      // Revoking the renewed sign-in would end the whole sign-in: the server
      // forgives the previous token for a few minutes, so a retry recovers.
      assert.equal(error.code, 'oauth_refresh_not_saved');
      assert.equal(error.retryable, true);
      assert.deepEqual(error.hints.map((hint) => hint.command), [
        'npx --package @notis_ai/cli@latest -- notis doctor',
      ]);
      return true;
    });
    assert.deepEqual(revoked, []);
  } finally {
    if (previousConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previousConfig;
  }
});

test('OAuth refresh refuses an explicit API target owned by another grant', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-target-'));
  const configFile = join(home, 'config.json');
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        oauth_access_token: makeJwt('oauth-user', 1),
        oauth_refresh_token: 'refresh-token',
        oauth_access_expires_at: 1,
        oauth_refresh_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: 'https://mcp.notis.ai',
        oauth_api_base: 'https://api.notis.ai',
        oauth_resource: 'https://api.notis.ai/cli',
        oauth_scopes: ['notis:read'],
        oauth_user_id: 'oauth-user',
      },
    },
  }));
  const previousConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  let fetchCalls = 0;
  try {
    await assert.rejects(
      refreshOAuthCredential({
        apiBase: 'https://api-beta.notis.ai',
        requestedApiBase: 'https://api-beta.notis.ai',
        profileName: 'default',
        credentialKind: 'oauth',
        oauthAccessToken: makeJwt('oauth-user', 1),
      }, async () => {
        fetchCalls += 1;
        return new Response('{}');
      }),
      (error) => error?.code === 'oauth_api_target_mismatch',
    );
    assert.equal(fetchCalls, 0);
  } finally {
    if (previousConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previousConfig;
  }
});

test('OAuth refresh errors keep recovery commands on the failed named profile', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-recovery-profile-'));
  const configFile = join(home, 'config.json');
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {},
      work: {
        oauth_access_token: makeJwt('oauth-user', 1),
        oauth_refresh_token: 'refresh-token',
        oauth_access_expires_at: 1,
        oauth_refresh_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: 'https://mcp.notis.ai',
        oauth_api_base: 'https://api.notis.ai',
        oauth_resource: 'https://api.notis.ai/cli',
        oauth_scopes: ['notis:read'],
        oauth_user_id: 'oauth-user',
      },
    },
  }));
  const previousConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  const refreshWith = (status, payload) => refreshOAuthCredential({
    apiBase: 'https://api.notis.ai',
    profileName: 'work',
    credentialKind: 'oauth',
    oauthAccessToken: makeJwt('oauth-user', 1),
  }, async () => new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  }));
  try {
    // A server that cannot answer right now keeps the sign-in: the way back
    // is to try again, never to sign in again.
    await assert.rejects(
      refreshWith(503, { error: 'temporarily_unavailable' }),
      (error) => {
        assert.equal(error.code, 'temporarily_unavailable');
        assert.equal(error.retryable, true);
        assert.deepEqual(error.hints.map((hint) => hint.command), [
          "npx --package @notis_ai/cli@latest -- notis doctor --profile 'work'",
        ]);
        return true;
      },
    );
    assert.equal(
      JSON.parse(readFileSync(configFile, 'utf-8')).profiles.work.oauth_refresh_token,
      'refresh-token',
    );
    // A sign-in the server rejected needs a new one, on the same profile.
    await assert.rejects(
      refreshWith(400, { error: 'invalid_grant' }),
      (error) => {
        assert.equal(error.code, 'invalid_grant');
        assert.equal(
          error.hints[0].command,
          "npx --package @notis_ai/cli@latest -- notis login --profile 'work'",
        );
        assert.equal(
          error.hints[2].command,
          "npx --package @notis_ai/cli@latest -- notis doctor --profile 'work'",
        );
        return true;
      },
    );
  } finally {
    if (previousConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previousConfig;
  }
});

// CLI-035: only the sign-in server's own evidence makes a grant dead.
test('a refresh the server refused routes the grant like a signed-out profile until a new grant replaces it', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-dead-grant-'));
  const configFile = join(home, 'config.json');
  // A grant from the beta days whose refresh expiry the CLI only guessed.
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: 'https://api-nightly.notis.ai',
        beta: true,
        oauth_access_token: makeJwt('oauth-user', 1),
        oauth_refresh_token: 'beta-refresh-token',
        oauth_access_expires_at: 1,
        oauth_refresh_expires_at: 2,
        oauth_client_id: 'notis_cli',
        oauth_issuer: 'https://mcp-nightly.notis.ai',
        oauth_api_base: 'https://api-nightly.notis.ai',
        oauth_resource: 'https://api-nightly.notis.ai/cli',
        oauth_user_id: 'oauth-user',
      },
    },
  }));
  const previous = {
    NOTIS_CLI_CONFIG_FILE: process.env.NOTIS_CLI_CONFIG_FILE,
    NOTIS_API_BASE: process.env.NOTIS_API_BASE,
    NOTIS_JWT: process.env.NOTIS_JWT,
    NOTIS_TEST_DISABLE_WORKTREE_ROUTING: process.env.NOTIS_TEST_DISABLE_WORKTREE_ROUTING,
    NODE_ENV: process.env.NODE_ENV,
  };
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  // The bypass needs both: a checkout that ran ./dev.sh otherwise routes to its lease.
  process.env.NOTIS_TEST_DISABLE_WORKTREE_ROUTING = '1';
  process.env.NODE_ENV = 'test';
  delete process.env.NOTIS_API_BASE;
  delete process.env.NOTIS_JWT;
  const tokenUrls = [];
  const refreshWith = (status, payload) => refreshOAuthCredential(
    resolveRuntimeProfile({}, { requireAuth: true }),
    async (url) => {
      tokenUrls.push(url);
      return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
    },
  );
  try {
    // A locally guessed expiry is no evidence: the grant keeps its route.
    assert.equal(getApiBase(loadConfig(), 'default'), 'https://api-nightly.notis.ai');
    assert.equal(resolveRuntimeProfile({}, { requireAuth: true }).apiBase, 'https://api-nightly.notis.ai');
    // An unanswered refresh proves nothing either.
    await assert.rejects(refreshWith(503, { error: 'temporarily_unavailable' }));
    assert.equal(getProfile(loadConfig(), 'default').oauth_refresh_rejected_for, undefined);
    assert.equal(getApiBase(loadConfig(), 'default'), 'https://api-nightly.notis.ai');

    await assert.rejects(refreshWith(400, { error: 'invalid_grant' }), { code: 'invalid_grant' });
    const stored = getProfile(loadConfig(), 'default');
    assert.match(stored.oauth_refresh_rejected_for, /^[0-9a-f]{32}$/);
    // Now it routes like a signed-out profile: stable sign-in, stable build.
    assert.equal(getApiBase(loadConfig(), 'default'), 'https://api.notis.ai');
    const dead = resolveRuntimeProfile({}, { requireAuth: true });
    assert.equal(dead.apiBase, 'https://api.notis.ai');
    assert.equal(dead.channel, 'stable');
    // It stays the credential, so its refresh asks the server that owns it
    // and keeps reporting the refusal.
    assert.equal(dead.credentialKind, 'oauth');
    await assert.rejects(refreshWith(400, { error: 'invalid_grant' }), { code: 'invalid_grant' });
    assert.deepEqual([...new Set(tokenUrls)], ['https://mcp-nightly.notis.ai/oauth/token']);
    assert.equal(listProfiles(loadConfig())[0].api_base, 'https://api.notis.ai');
    // It lists as signed out too (CLI-036).
    assert.equal(listProfiles(loadConfig())[0].authenticated, false);

    // Any other refresh token is not the one refused.
    updateConfig((latest) => {
      latest.profiles.default.oauth_refresh_token = 'another-refresh-token';
      return latest;
    });
    assert.equal(getApiBase(loadConfig(), 'default'), 'https://api-nightly.notis.ai');
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

// CLI-035: the server revoked the grant while its access token still had time
// left. The token must never reach the stable route, and start must not take
// the grant for a sign-in.
test('a refused grant with a live access token is spent: no request reaches the stable route', async () => {
  let tokenCalls = 0;
  let stableCalls = 0;
  const issuer = createServer((req, res) => {
    const origin = `http://127.0.0.1:${issuer.address().port}`;
    if (req.url === '/.well-known/oauth-authorization-server') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ token_endpoint: `${origin}/oauth/token` }));
      return;
    }
    if (req.url === '/oauth/token' && req.method === 'POST') {
      tokenCalls += 1;
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_grant' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const stable = createServer((req, res) => {
    stableCalls += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((resolve) => issuer.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => stable.listen(0, '127.0.0.1', resolve));
  const issuerOrigin = `http://127.0.0.1:${issuer.address().port}`;
  const stableOrigin = `http://127.0.0.1:${stable.address().port}`;
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-dead-live-token-'));
  mkdirSync(join(home, '.notis'), { recursive: true });
  const configFile = join(home, '.notis', 'config.json');
  const profile = {
    oauth_access_token: 'revoked-access-token',
    oauth_refresh_token: 'refresh-token',
    oauth_refresh_rejected_for: refreshTokenFingerprint('refresh-token'),
    oauth_access_expires_at: future,
    oauth_refresh_expires_at: future,
    oauth_client_id: 'notis_cli',
    oauth_issuer: issuerOrigin,
    oauth_api_base: issuerOrigin,
    oauth_resource: `${issuerOrigin}/cli`,
    oauth_user_id: 'oauth-user',
  };
  writeFileSync(configFile, JSON.stringify({ current_profile: 'default', profiles: { default: profile } }));
  const runtimeFields = {
    apiBase: stableOrigin,
    profileName: 'default',
    jwt: 'revoked-access-token',
    credentialKind: 'oauth',
    credentialSource: 'oauth',
    oauthAccessToken: 'revoked-access-token',
    oauthRefreshToken: 'refresh-token',
    oauthAccessExpiresAt: future,
    oauthApiBase: issuerOrigin,
    timeoutMs: 5000,
    cliVersion: 'test',
  };
  const transportModule = new URL('../src/runtime/transport.js', import.meta.url).href;
  const script = `
    import { httpRequest } from ${JSON.stringify(transportModule)};
    try {
      await httpRequest({ runtime: ${JSON.stringify(runtimeFields)}, method: 'GET', path: '/probe', requireAuth: true });
      process.stdout.write(JSON.stringify({ code: 'sent' }));
    } catch (error) {
      process.stdout.write(JSON.stringify({ code: error.code }));
    }
  `;
  const previousConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  try {
    // The live access token does not make a dead grant usable.
    assert.equal(credentialIsExpired({ credentialKind: 'oauth' }, profile), true);
    assert.equal(credentialIsExpired({ credentialKind: 'oauth' }, { ...profile, oauth_refresh_rejected_for: undefined }), false);

    const result = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      { cwd: home, env: { PATH: process.env.PATH, HOME: home, NODE_ENV: 'test' }, encoding: 'utf-8' },
    );
    assert.deepEqual(JSON.parse(result.stdout), { code: 'invalid_grant' });
    assert.equal(stableCalls, 0);
    assert.equal(tokenCalls, 1);

    // notis start refreshes first: the refusal leaves the runtime on the
    // stable route, signed out, instead of moving it back to the grant's API.
    process.env.NOTIS_CLI_CONFIG_FILE = configFile;
    const startRuntime = { ...runtimeFields };
    await assert.rejects(ensureFreshOAuthCredential(startRuntime), { code: 'invalid_grant' });
    assert.equal(startRuntime.apiBase, stableOrigin);
    assert.equal(tokenCalls, 2);
    assert.equal(stableCalls, 0);
  } finally {
    if (previousConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previousConfig;
    await new Promise((resolve) => issuer.close(resolve));
    await new Promise((resolve) => stable.close(resolve));
  }
});

test('only a refresh expiry the server sent is recorded as evidence, and a new grant clears a refusal', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-refresh-expiry-source-'));
  const configFile = join(home, 'config.json');
  const grant = {
    api_base: 'https://api.notis.ai',
    oauth_access_token: makeJwt('oauth-user', 1),
    oauth_refresh_token: 'refresh-token',
    oauth_access_expires_at: 1,
    oauth_refresh_expires_at: future,
    oauth_refresh_rejected_for: 'stale-fingerprint',
    oauth_client_id: 'notis_cli',
    oauth_issuer: 'https://mcp.notis.ai',
    oauth_api_base: 'https://api.notis.ai',
    oauth_resource: 'https://api.notis.ai/cli',
    oauth_user_id: 'oauth-user',
  };
  const previousConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  const refreshAnswering = async (answer) => {
    writeFileSync(configFile, JSON.stringify({ current_profile: 'default', profiles: { default: grant } }));
    await refreshOAuthCredential({
      apiBase: 'https://api.notis.ai',
      profileName: 'default',
      credentialKind: 'oauth',
      oauthAccessToken: grant.oauth_access_token,
    }, async () => new Response(JSON.stringify({
      access_token: makeJwt('oauth-user'),
      refresh_token: 'rotated-refresh-token',
      expires_in: 3600,
      scope: 'notis:read',
      ...answer,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    return getProfile(loadConfig(), 'default');
  };
  try {
    const now = Math.floor(Date.now() / 1000);
    const sent = await refreshAnswering({ refresh_expires_in: 7200 });
    assert.equal(sent.oauth_refresh_expiry_from_server, true);
    assert.ok(Math.abs(sent.oauth_refresh_expires_at - (now + 7200)) < 60);
    assert.equal(sent.oauth_refresh_rejected_for, undefined);
    // Zero is a real answer: the refresh token is already at its end.
    const zero = await refreshAnswering({ refresh_expires_in: 0 });
    assert.equal(zero.oauth_refresh_expiry_from_server, true);
    assert.ok(Math.abs(zero.oauth_refresh_expires_at - now) < 60);
    // No answer: the CLI keeps its default but records it as a guess.
    const guessed = await refreshAnswering({});
    assert.equal(guessed.oauth_refresh_expiry_from_server, undefined);
    assert.ok(guessed.oauth_refresh_expires_at > now + 29 * 24 * 60 * 60);
    // The flag survives a config round trip; anything but true is dropped.
    assert.equal(normalizeConfig({ profiles: { default: { oauth_refresh_expiry_from_server: true } } })
      .profiles.default.oauth_refresh_expiry_from_server, true);
    assert.equal(normalizeConfig({ profiles: { default: { oauth_refresh_expiry_from_server: 'yes' } } })
      .profiles.default.oauth_refresh_expiry_from_server, undefined);
  } finally {
    if (previousConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previousConfig;
  }
});

// A refresh consumes the token it presents as soon as the server reads it, so
// the client must never abandon an answer the server may already have sent,
// and never present the same token twice on its own (docs/no-dead-ends.md).

// Runs `run` with HOME and the CLI config in a fresh scratch folder, so the
// refresh locks it takes can never be left over from another test.
async function inScratchHome(prefix, run) {
  const home = mkdtempSync(join(tmpdir(), prefix));
  const configFile = join(home, 'config.json');
  const previous = {
    HOME: process.env.HOME,
    NOTIS_CLI_CONFIG_FILE: process.env.NOTIS_CLI_CONFIG_FILE,
  };
  process.env.HOME = home;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  try {
    return await run({ home, configFile });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// A stored sign-in whose access token has expired, so it gets refreshed.
function writeExpiredSignIn(configFile) {
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: 'https://api.notis.ai',
        oauth_access_token: makeJwt('oauth-user', 1),
        oauth_refresh_token: 'stored-refresh-token',
        oauth_access_expires_at: 1,
        oauth_refresh_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: 'https://mcp.notis.ai',
        oauth_api_base: 'https://api.notis.ai',
        oauth_resource: 'https://api.notis.ai/cli',
        oauth_scopes: ['notis:read'],
        oauth_user_id: 'oauth-user',
      },
    },
  }));
}

function expiredRuntime() {
  return {
    apiBase: 'https://api.notis.ai',
    profileName: 'default',
    credentialKind: 'oauth',
    oauthAccessToken: makeJwt('oauth-user', 1),
  };
}

function renewedSignInBody() {
  return JSON.stringify({
    access_token: makeJwt('oauth-user'),
    refresh_token: 'renewed-refresh-token',
    expires_in: 900,
    refresh_expires_in: 7200,
    scope: 'notis:read',
  });
}

function renewedSignIn() {
  return new Response(renewedSignInBody(), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function storedRefreshToken(configFile) {
  return JSON.parse(readFileSync(configFile, 'utf-8')).profiles.default.oauth_refresh_token;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function settle(promise) {
  return promise.then((value) => ({ value }), (error) => ({ error }));
}

// Lets every pending promise callback run; setImmediate is never mocked here.
function flushPromises() {
  return new Promise((resolve) => setImmediate(resolve));
}

// Reports a token request the way Node's fetch does: once when it is created,
// once when it is written to the network.
function reportTokenRequest(stage, init) {
  const requestId = init.headers?.['X-Request-Id'] ?? '';
  if (stage === 'created') {
    diagnosticsChannel('undici:request:create').publish({
      request: { headers: ['x-request-id', requestId] },
    });
    return;
  }
  diagnosticsChannel('undici:client:sendHeaders').publish({
    request: { headers: ['x-request-id', requestId] },
    headers: `x-request-id: ${requestId}\r\n`,
  });
}

// Rejects the way fetch does once the caller gives up on the request.
function abortedBy(init) {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
    }, { once: true });
  });
}

function networkFailure(code) {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error(code), { code }),
  });
}

const RETRY_HINTS = ['npx --package @notis_ai/cli@latest -- notis doctor'];

test('a refresh keeps an answer that a slow link takes long to deliver', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  await inScratchHome('notis-cli-oauth-slow-link-', async ({ configFile }) => {
    writeExpiredSignIn(configFile);
    const started = deferred();
    const written = deferred();
    const answered = deferred();
    let calls = 0;
    let reportedWritten = false;
    const outcome = settle(refreshOAuthCredential(expiredRuntime(), async (_url, init) => {
      calls += 1;
      reportTokenRequest('created', init);
      started.resolve();
      await Promise.race([written.promise, abortedBy(init)]);
      reportTokenRequest('written', init);
      reportedWritten = true;
      await Promise.race([answered.promise, abortedBy(init)]);
      return renewedSignIn();
    }));
    await started.promise;
    // Reaching the server takes 29 seconds (a VPN over a phone hotspot)...
    t.mock.timers.tick(29_000);
    written.resolve();
    await flushPromises();
    assert.equal(reportedWritten, true);
    // ...and its answer 59 more: each phase stays within its own budget.
    t.mock.timers.tick(59_000);
    answered.resolve();
    const { value, error } = await outcome;
    assert.equal(error, undefined);
    assert.equal(value, true);
    assert.equal(calls, 1);
    assert.equal(storedRefreshToken(configFile), 'renewed-refresh-token');
  });
});

test('a refresh reads an answer that arrives just as its deadline passes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  await inScratchHome('notis-cli-oauth-deadline-', async ({ configFile }) => {
    writeExpiredSignIn(configFile);
    const started = deferred();
    const outcome = settle(refreshOAuthCredential(expiredRuntime(), async (_url, init) => {
      reportTokenRequest('created', init);
      reportTokenRequest('written', init);
      // The answer reaches this computer in the same instant the 60-second
      // wait for it runs out: it is already here, so it is read.
      const arrives = new Promise((resolve) => setTimeout(resolve, 60_000));
      started.resolve();
      await Promise.race([arrives, abortedBy(init)]);
      return renewedSignIn();
    }));
    await started.promise;
    t.mock.timers.tick(60_000);
    const { value, error } = await outcome;
    assert.equal(error, undefined);
    assert.equal(value, true);
    assert.equal(storedRefreshToken(configFile), 'renewed-refresh-token');
  });
});

test('a refresh that never gets its answer keeps the sign-in and is never replayed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  await inScratchHome('notis-cli-oauth-lost-answer-', async ({ configFile }) => {
    writeExpiredSignIn(configFile);
    const started = deferred();
    let tokenRequests = 0;
    let revokes = 0;
    let finished = false;
    const outcome = settle(refreshOAuthCredential(expiredRuntime(), async (url, init) => {
      if (String(url).endsWith('/oauth/revoke')) {
        revokes += 1;
        return new Response('{}');
      }
      tokenRequests += 1;
      reportTokenRequest('created', init);
      reportTokenRequest('written', init);
      started.resolve();
      return abortedBy(init);
    })).finally(() => {
      finished = true;
    });
    await started.promise;
    t.mock.timers.tick(59_999);
    await flushPromises();
    assert.equal(finished, false);
    t.mock.timers.tick(1);
    const { error } = await outcome;
    assert.equal(error?.code, 'oauth_refresh_outcome_unknown');
    assert.equal(error.retryable, true);
    assert.deepEqual(error.hints.map((hint) => hint.command), RETRY_HINTS);
    assert.equal(tokenRequests, 1);
    assert.equal(revokes, 0);
    // The token it presented stays stored: the server forgives presenting it
    // again for a few minutes, so the next command picks up the renewal.
    assert.equal(storedRefreshToken(configFile), 'stored-refresh-token');
  });
});

test('a refresh gives up a request still unwritten after 30 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  await inScratchHome('notis-cli-oauth-unwritten-', async ({ configFile }) => {
    writeExpiredSignIn(configFile);
    const started = deferred();
    let tokenRequests = 0;
    let finished = false;
    const outcome = settle(refreshOAuthCredential(expiredRuntime(), async (_url, init) => {
      tokenRequests += 1;
      // Created, but the link never lets it be written.
      reportTokenRequest('created', init);
      started.resolve();
      return abortedBy(init);
    })).finally(() => {
      finished = true;
    });
    await started.promise;
    t.mock.timers.tick(29_999);
    await flushPromises();
    assert.equal(finished, false);
    t.mock.timers.tick(1);
    const { error } = await outcome;
    // Nothing reached the server, so nothing was consumed: try again later.
    assert.equal(error?.code, 'oauth_refresh_unreachable');
    assert.equal(error.retryable, true);
    assert.deepEqual(error.hints.map((hint) => hint.command), RETRY_HINTS);
    assert.equal(tokenRequests, 1);
    assert.equal(storedRefreshToken(configFile), 'stored-refresh-token');
  });
});

test('a refresh whose connection fails after sending is never replayed', async () => {
  await inScratchHome('notis-cli-oauth-dropped-', async ({ configFile }) => {
    let tokenRequests = 0;
    const attempts = [
      // The request was written, then the connection dropped.
      async (init) => {
        reportTokenRequest('created', init);
        reportTokenRequest('written', init);
        throw networkFailure('ECONNRESET');
      },
      // A fetch that never reports its progress may have sent it.
      async () => {
        throw new TypeError('fetch failed');
      },
    ];
    for (const attempt of attempts) {
      writeExpiredSignIn(configFile);
      tokenRequests = 0;
      await assert.rejects(refreshOAuthCredential(expiredRuntime(), async (_url, init) => {
        tokenRequests += 1;
        return attempt(init);
      }), (error) => {
        assert.equal(error.code, 'oauth_refresh_outcome_unknown');
        assert.equal(error.retryable, true);
        assert.deepEqual(error.hints.map((hint) => hint.command), RETRY_HINTS);
        return true;
      });
      assert.equal(tokenRequests, 1);
      assert.equal(storedRefreshToken(configFile), 'stored-refresh-token');
    }
  });
});

test('a refresh retries a request that never reached the server', async () => {
  await inScratchHome('notis-cli-oauth-unsent-', async ({ configFile }) => {
    const firstFailures = [
      // Created, then refused before anything was written.
      (init) => {
        reportTokenRequest('created', init);
        throw networkFailure('ECONNREFUSED');
      },
      // Not reported at all, but the name lookup failed.
      () => {
        throw networkFailure('ENOTFOUND');
      },
    ];
    for (const firstFailure of firstFailures) {
      writeExpiredSignIn(configFile);
      let tokenRequests = 0;
      const refreshed = await refreshOAuthCredential(expiredRuntime(), async (_url, init) => {
        tokenRequests += 1;
        if (tokenRequests === 1) firstFailure(init);
        reportTokenRequest('created', init);
        reportTokenRequest('written', init);
        return renewedSignIn();
      }, { unsentRetryDelaysMs: [10] });
      assert.equal(refreshed, true);
      assert.equal(tokenRequests, 2);
      assert.equal(storedRefreshToken(configFile), 'renewed-refresh-token');
    }
  });
});

test('a refresh answer without a renewed sign-in keeps the stored one', async () => {
  await inScratchHome('notis-cli-oauth-unreadable-', async ({ configFile }) => {
    const answers = [
      '<html>Bad gateway</html>',
      JSON.stringify({ access_token: makeJwt('oauth-user') }),
    ];
    for (const body of answers) {
      writeExpiredSignIn(configFile);
      await assert.rejects(
        refreshOAuthCredential(expiredRuntime(), async () => new Response(body, { status: 200 })),
        (error) => {
          assert.equal(error.code, 'oauth_refresh_outcome_unknown');
          assert.equal(error.retryable, true);
          return true;
        },
      );
      assert.equal(storedRefreshToken(configFile), 'stored-refresh-token');
    }
  });
});

test('a refresh keeps its lock folders fresh while the token request runs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  await inScratchHome('notis-cli-oauth-lock-touch-', async ({ home, configFile }) => {
    writeExpiredSignIn(configFile);
    const started = deferred();
    const answered = deferred();
    const outcome = settle(refreshOAuthCredential(expiredRuntime(), async (_url, init) => {
      reportTokenRequest('created', init);
      reportTokenRequest('written', init);
      started.resolve();
      await Promise.race([answered.promise, abortedBy(init)]);
      return renewedSignIn();
    }));
    let locks = [];
    try {
      await started.promise;
      locks = [
        join(home, '.notis', 'oauth.lock'),
        ...readdirSync(home)
          .filter((name) => name.includes('.login-listener.') && name.endsWith('.lock'))
          .map((name) => join(home, name)),
      ];
      assert.equal(locks.length, 2);
      // Make both look abandoned: another process would take them over.
      const longAgo = new Date(Date.now() - 120_000);
      for (const lock of locks) utimesSync(lock, longAgo, longAgo);
      t.mock.timers.tick(5_000);
      for (const lock of locks) {
        assert.ok(statSync(lock).mtimeMs >= Date.now() - 1_000, `${lock} was not kept fresh`);
      }
    } finally {
      answered.resolve();
    }
    const { value, error } = await outcome;
    assert.equal(error, undefined);
    assert.equal(value, true);
    for (const lock of locks) assert.equal(existsSync(lock), false);
  });
});

test('Node fetch reports when a refresh request is written', async (t) => {
  // An answer slower than the send budget is kept once the request is
  // written, which only works if Node's own fetch reports the write.
  const requestIds = [];
  const server = createServer((request, response) => {
    requestIds.push(request.headers['x-request-id']);
    request.resume();
    request.on('end', () => setTimeout(() => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(renewedSignInBody());
    }, 300));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  await inScratchHome('notis-cli-oauth-real-fetch-', async ({ configFile }) => {
    writeExpiredSignIn(configFile);
    const refreshed = await refreshOAuthCredential(
      expiredRuntime(),
      (_url, init) => fetch(`http://127.0.0.1:${port}/oauth/token`, init),
      { sendTimeoutMs: 100, responseTimeoutMs: 5_000, unsentRetryDelaysMs: [] },
    );
    assert.equal(refreshed, true);
    assert.equal(requestIds.length, 1);
    assert.match(requestIds[0], /^cli_[0-9a-f]{24}$/);
    assert.equal(storedRefreshToken(configFile), 'renewed-refresh-token');
  });
});

test('Node fetch reports a refresh request stuck before it is written', async (t) => {
  // The server accepts the connection but never completes the secure
  // handshake, so the request is never written and can be given up safely.
  const sockets = new Set();
  const server = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address();
  await inScratchHome('notis-cli-oauth-stalled-', async ({ configFile }) => {
    writeExpiredSignIn(configFile);
    let tokenRequests = 0;
    const startedAt = Date.now();
    await assert.rejects(refreshOAuthCredential(expiredRuntime(), (_url, init) => {
      tokenRequests += 1;
      return fetch(`https://127.0.0.1:${port}/oauth/token`, init);
    }, { sendTimeoutMs: 300, responseTimeoutMs: 10_000, unsentRetryDelaysMs: [] }), (error) => {
      assert.equal(error.code, 'oauth_refresh_unreachable');
      assert.equal(error.retryable, true);
      return true;
    });
    // Given up at the send budget, not after waiting for an answer.
    assert.ok(Date.now() - startedAt < 5_000);
    assert.equal(tokenRequests, 1);
    assert.ok(sockets.size >= 1);
    assert.equal(storedRefreshToken(configFile), 'stored-refresh-token');
  });
});

// A worktree profile is authenticated by the running ./dev.sh. Authorizing a
// browser grant over it would swap a scoped test identity for a real account
// and silently point local testing at the wrong user.
test('login refuses to authorize over a dev.sh-managed profile', async () => {
  await assert.rejects(
    loginWithOAuth({
      credentialKind: 'worktree',
      jwt: makeJwt('dev-user'),
      config: normalizeConfig({}),
      profileName: 'dev-worktree',
      apiBase: 'http://localhost:4311',
    }, {}, null, async () => {
      throw new Error('discovery must not run');
    }),
    (error) => error?.code === 'oauth_profile_is_dev_managed',
  );
});

test('login refuses to redeem a pending code into a dev.sh-managed profile', async () => {
  let exchangeAttempted = false;
  await assert.rejects(
    loginWithOAuth({
      credentialKind: 'worktree',
      jwt: makeJwt('dev-user'),
      config: normalizeConfig({}),
      profileName: 'dev-worktree',
      apiBase: 'http://localhost:4311',
    }, { code: 'authorization-code' }, null, async () => {
      exchangeAttempted = true;
      throw new Error('code exchange must not run');
    }),
    (error) => error?.code === 'oauth_profile_is_dev_managed',
  );
  assert.equal(exchangeAttempted, false);
});

// Adding a second account must not require signing the first one out, so an
// already-authorized profile is no reason to skip a login for another one.
test('login authorizes a named profile even when another profile is signed in', async () => {
  let discoveryAttempted = false;
  await assert.rejects(
    loginWithOAuth({
      credentialKind: 'oauth',
      jwt: makeJwt('oauth-user'),
      config: normalizeConfig({
        current_profile: 'default',
        profiles: {
          default: { oauth_access_token: makeJwt('oauth-user'), oauth_access_expires_at: future },
          work: {},
        },
      }),
      profileName: 'work',
      apiBase: 'https://api.example.com',
    }, {}, null, async () => {
      discoveryAttempted = true;
      throw new Error('forced OAuth discovery');
    }),
    /forced OAuth discovery/,
  );
  assert.equal(discoveryAttempted, true);
});

test('loopback receiver validates Host and state, sends no-referrer HTML, and consumes once', async () => {
  const receiver = await createLoopbackReceiver({
    state: 'expected-state',
    timeoutMs: 5000,
    portalOrigin: 'https://portal.notis.test',
  });
  try {
    const foreignHost = await httpGet(
      `${receiver.redirectUri}?code=bad&state=expected-state`,
      { Host: 'attacker.example' },
    );
    assert.equal(foreignHost.status, 400);

    const codePromise = receiver.waitForCode();
    const acceptedPromise = httpGet(`${receiver.redirectUri}?code=oauth-code&state=expected-state`);
    assert.equal(await codePromise, 'oauth-code');
    const beforeCompletion = await Promise.race([
      acceptedPromise.then(() => 'responded'),
      new Promise((resolvePromise) => setTimeout(() => resolvePromise('pending'), 20)),
    ]);
    assert.equal(beforeCompletion, 'pending');
    receiver.complete();
    const accepted = await acceptedPromise;
    assert.equal(accepted.status, 302);
    assert.equal(accepted.headers['referrer-policy'], 'no-referrer');
    assert.equal(accepted.headers['x-frame-options'], 'DENY');
    assert.equal(accepted.headers.location, 'https://portal.notis.test/cli-connected');
    assert.match(accepted.body, /name="referrer" content="no-referrer"/);
    assert.match(accepted.body, /Notis CLI is connected/);
    assert.match(accepted.body, /Sync agent skills/);
    assert.match(accepted.body, /Control your computer/);
    assert.match(accepted.body, /Connect local MCP/);
    assert.match(accepted.body, /Approve local actions/);
    assert.match(accepted.body, /Download Notis Desktop/);
    assert.match(accepted.body, /Open Web App/);
    assert.match(accepted.body, /Quick login to Notis Desktop/);
    assert.match(
      accepted.body,
      /https:\/\/portal\.notis\.test\/desktop-quick-login\?redirect=%2Fmanage/,
    );
    const script = accepted.body.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    assert.ok(script);
    for (const [userAgent, path] of [
      ['Mozilla/5.0 (X11; Linux x86_64)', null],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', '/win32/x64/notis-x64.exe'],
      ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', '/darwin/x64/notis-x64.dmg'],
    ]) {
      const elements = new Map();
      const opened = [];
      const document = {
        getElementById(id) {
          if (!elements.has(id)) elements.set(id, {
            hidden: id === 'desktop-ready-view',
            addEventListener(event, callback) { this[event] = callback; },
          });
          return elements.get(id);
        },
      };
      runInNewContext(script, {
        navigator: { userAgent },
        document,
        window: { open: (url) => opened.push(url) },
      });
      await elements.get('download-desktop').click();
      assert.equal(opened.length, 1);
      if (path) {
        assert.ok(opened[0].endsWith(path), opened[0]);
        assert.equal(elements.get('desktop-ready-view').hidden, false);
      } else {
        assert.equal(opened[0], 'https://notis.ai/channels/desktop-app/#download');
        assert.equal(elements.get('connected-view').hidden, false);
        assert.equal(elements.get('desktop-ready-view').hidden, true);
      }
    }
    assert.doesNotMatch(accepted.body, /oauth-code|expected-state/);
    const repeated = await httpGet(`${receiver.redirectUri}?code=again&state=expected-state`);
    assert.equal(repeated.status, 410);
  } finally {
    await receiver.close();
  }
});

test('loopback receiver closes while a browser holds a speculative connection', async () => {
  const receiver = await createLoopbackReceiver({
    state: 'expected-state',
    timeoutMs: 5000,
    portalOrigin: 'https://portal.notis.test',
  });
  // Chrome opens a spare connection alongside the callback navigation and never
  // sends a request on it. Node treats it as an active connection, so a
  // `server.close()` that waits for it would hang a login that already worked.
  const speculative = createConnection({ port: receiver.port, host: '127.0.0.1' });
  await once(speculative, 'connect');
  try {
    const codePromise = receiver.waitForCode();
    const responsePromise = httpGet(`${receiver.redirectUri}?code=oauth-code&state=expected-state`);
    assert.equal(await codePromise, 'oauth-code');
    receiver.complete();
    assert.equal((await responsePromise).status, 302);

    const startedAt = Date.now();
    await Promise.race([
      receiver.close(),
      new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('close() waited on the speculative connection')), 4000)
          .unref?.();
      }),
    ]);
    assert.ok(Date.now() - startedAt < 4000);
  } finally {
    speculative.destroy();
  }
});

test('loopback receiver never claims connection when token exchange cannot finish', async () => {
  const receiver = await createLoopbackReceiver({
    state: 'expected-state',
    timeoutMs: 5000,
    portalOrigin: 'https://portal.notis.test',
  });
  try {
    const codePromise = receiver.waitForCode();
    const responsePromise = httpGet(
      `${receiver.redirectUri}?code=oauth-code&state=expected-state`,
    );
    assert.equal(await codePromise, 'oauth-code');
    receiver.fail();
    const response = await responsePromise;
    assert.equal(response.status, 400);
    assert.equal(response.headers.location, undefined);
    assert.doesNotMatch(response.body, /Notis CLI is connected|terminal is ready/);
    assert.match(response.body, /could not finish signing in/i);
  } finally {
    await receiver.close();
  }
});

test('a detached callback failure gives browser-visible retry guidance', async () => {
  const receiver = await createLoopbackReceiver({
    state: 'expected-state',
    timeoutMs: 5000,
    portalOrigin: 'https://portal.notis.test',
  });
  try {
    const codePromise = receiver.waitForCode();
    const responsePromise = httpGet(
      `${receiver.redirectUri}?code=oauth-code&state=expected-state`,
    );
    assert.equal(await codePromise, 'oauth-code');
    receiver.fail({ detached: true });
    const response = await responsePromise;
    assert.equal(response.status, 400);
    assert.match(response.body, /start sign in again from your agent or terminal/i);
    assert.doesNotMatch(response.body, /return to the terminal for details/i);
  } finally {
    await receiver.close();
  }
});

test('a state mismatch does not consume the legitimate loopback callback', async () => {
  const receiver = await createLoopbackReceiver({ state: 'expected-state', timeoutMs: 5000 });
  try {
    const resultPromise = receiver.waitForCode();
    const invalid = await httpGet(`${receiver.redirectUri}?code=wrong-code&state=wrong-state`);
    assert.equal(invalid.status, 400);
    const validResponse = httpGet(
      `${receiver.redirectUri}?code=oauth-code&state=expected-state`,
    );
    assert.equal(await resultPromise, 'oauth-code');
    receiver.complete();
    assert.equal((await validResponse).status, 302);
  } finally {
    await receiver.close();
  }
});

test('CLI discovery consumes the dedicated protected-resource metadata', async () => {
  const calls = [];
  const metadata = await discoverCliOAuth('https://api.notis.ai', async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api.notis.ai',
        authorization_servers: ['https://api.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api.notis.ai/oauth/authorize',
      token_endpoint: 'https://api.notis.ai/oauth/token',
      revocation_endpoint: 'https://api.notis.ai/oauth/revoke',
    }));
  });

  assert.equal(metadata.resource, 'https://api.notis.ai');
  assert.equal(metadata.clientId, 'notis_cli');
  assert.equal(metadata.copyPasteRedirectUri, 'https://app.notis.ai/cli-setup/code/bootstrap');
  assert.deepEqual(calls, [
    'https://api.notis.ai/.well-known/oauth-protected-resource/cli',
    'https://api.notis.ai/.well-known/oauth-authorization-server',
  ]);
});

test('agent login emits an authorization URL and exits without waiting for input', async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api.notis.ai',
        authorization_servers: ['https://api.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api.notis.ai/oauth/authorize',
      token_endpoint: 'https://api.notis.ai/oauth/token',
      revocation_endpoint: 'https://api.notis.ai/oauth/revoke',
    }));
  };
  const result = await loginWithOAuth({
    agentMode: true,
    apiBase: 'https://api.notis.ai',
    profileName: 'default',
    config: normalizeConfig({}),
    config_file: join(mkdtempSync(join(tmpdir(), 'notis-oauth-')), 'config.json'),
  }, { mode: 'code' }, null, fetchImpl);

  const authorizeUrl = new URL(result.agentAuthorization.authorize_url);
  assert.equal(authorizeUrl.searchParams.get('client_id'), 'notis_cli');
  assert.equal(authorizeUrl.searchParams.get('resource'), 'https://api.notis.ai');
  assert.equal(authorizeUrl.searchParams.get('redirect_uri'), 'https://app.notis.ai/cli-setup/code/bootstrap');
  assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256');
  // A server that advertises no scopes still gets every permission the CLI
  // knows about, Spaces included.
  assert.deepEqual(
    authorizeUrl.searchParams.get('scope').split(' '),
    ['notis:read', 'notis:write', 'notis:connections', 'notis:spaces'],
  );
});

test('login without --scope asks for every permission the server advertises', async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api.notis.ai',
        authorization_servers: ['https://api.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
        // A permission added on the server after this CLI was released.
        scopes_supported: ['notis:future', 'notis:read', 'notis:spaces', 'openid'],
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api.notis.ai/oauth/authorize',
      token_endpoint: 'https://api.notis.ai/oauth/token',
      revocation_endpoint: 'https://api.notis.ai/oauth/revoke',
    }));
  };
  const runtime = () => ({
    agentMode: true,
    apiBase: 'https://api.notis.ai',
    profileName: 'default',
    config: normalizeConfig({}),
    config_file: join(mkdtempSync(join(tmpdir(), 'notis-oauth-')), 'config.json'),
  });

  const advertised = await loginWithOAuth(runtime(), { mode: 'code' }, null, fetchImpl);
  assert.deepEqual(
    new URL(advertised.agentAuthorization.authorize_url).searchParams.get('scope').split(' '),
    ['notis:future', 'notis:read', 'notis:spaces'],
  );

  // An explicit --scope still narrows the request.
  const narrowed = await loginWithOAuth(runtime(), { mode: 'code', scope: ['notis:read'] }, null, fetchImpl);
  assert.equal(
    new URL(narrowed.agentAuthorization.authorize_url).searchParams.get('scope'),
    'notis:read',
  );
});

test('JSON login also emits an authorization URL without opening or waiting', async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api.notis.ai/cli',
        authorization_servers: ['https://mcp.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://mcp.notis.ai/oauth/authorize',
      token_endpoint: 'https://mcp.notis.ai/oauth/token',
      revocation_endpoint: 'https://mcp.notis.ai/oauth/revoke',
    }));
  };
  const result = await loginWithOAuth({
    agentMode: false,
    outputMode: 'json',
    apiBase: 'https://api.notis.ai',
    profileName: 'default',
    config: normalizeConfig({}),
    config_file: join(mkdtempSync(join(tmpdir(), 'notis-oauth-')), 'config.json'),
  }, { mode: 'code' }, null, fetchImpl);

  assert.match(result.agentAuthorization.authorize_url, /^https:\/\/mcp\.notis\.ai\/oauth\/authorize/);
});

test('interactive loopback login closes its listener after timeout', async () => {
  let authorizeUrl = null;
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-interactive-timeout-')), 'config.json');
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api.notis.ai/cli',
        authorization_servers: ['https://mcp.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://mcp.notis.ai/oauth/authorize',
      token_endpoint: 'https://mcp.notis.ai/oauth/token',
      revocation_endpoint: 'https://mcp.notis.ai/oauth/revoke',
    }));
  };

  await assert.rejects(
    withConfigFileAsync(configFile, () => loginWithOAuth({
      agentMode: false,
      outputMode: 'table',
      apiBase: 'https://api.notis.ai',
      profileName: 'default',
      config: normalizeConfig({}),
      config_file: configFile,
      // This case verifies the local loopback receiver. Explicit browser mode
      // reaches it even when the Cloud Computer marker or /.dockerenv correctly makes
      // automatic mode choose the code handoff on the test host.
      hostEnvironment: {},
      hostPlatform: 'darwin',
    }, {
        mode: 'browser',
        browser: false,
        printUrl: true,
        timeoutMs: 20,
      }, {
        note(message) {
          authorizeUrl = message.replace(/^Authorize Notis CLI: /, '');
        },
      }, fetchImpl)),
    (error) => error?.code === 'oauth_timeout',
  );
  const redirectUri = new URL(authorizeUrl).searchParams.get('redirect_uri');
  await assert.rejects(httpGet(redirectUri));
});

test('concurrent CLI processes serialize refresh and reuse the rotated credential', async () => {
  let tokenCalls = 0;
  const server = createServer(async (req, res) => {
    if (req.url === '/.well-known/oauth-protected-resource/cli') {
      const origin = `http://127.0.0.1:${server.address().port}`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        resource: origin,
        authorization_servers: [origin],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
      return;
    }
    if (req.url === '/.well-known/oauth-authorization-server') {
      const origin = `http://127.0.0.1:${server.address().port}`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        revocation_endpoint: `${origin}/oauth/revoke`,
      }));
      return;
    }
    if (req.url === '/oauth/token' && req.method === 'POST') {
      tokenCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 75));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        access_token: makeJwt('oauth-user'),
        refresh_token: 'rotated-refresh-token',
        expires_in: 3600,
        refresh_expires_in: 7200,
        scope: 'notis:read notis:write notis:connections notis:spaces',
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const home = mkdtempSync(join(tmpdir(), 'notis-cli-refresh-lock-'));
  const configDir = join(home, '.notis');
  mkdirSync(configDir, { recursive: true });
  const origin = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: origin,
        oauth_access_token: 'expired-access-token',
        oauth_refresh_token: 'refresh-token',
        oauth_access_expires_at: 1,
        oauth_refresh_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: origin,
        oauth_scopes: ['notis:read'],
        oauth_user_id: 'oauth-user',
      },
    },
  }));

  const oauthModule = new URL('../src/runtime/oauth.js', import.meta.url).href;
  const script = `
    import { refreshOAuthCredential } from ${JSON.stringify(oauthModule)};
    const runtime = {
      apiBase: ${JSON.stringify(origin)},
      profileName: 'default',
      credentialKind: 'oauth',
      oauthAccessToken: 'expired-access-token',
      oauthRefreshToken: 'refresh-token',
    };
    const refreshed = await refreshOAuthCredential(runtime);
    process.stdout.write(JSON.stringify({ refreshed, token: runtime.oauthAccessToken }));
  `;
  try {
    const options = {
      cwd: home,
      env: { PATH: process.env.PATH, HOME: home, NODE_ENV: 'test' },
      encoding: 'utf-8',
    };
    const [first, second] = await Promise.all([
      execFileAsync(process.execPath, ['--input-type=module', '-e', script], options),
      execFileAsync(process.execPath, ['--input-type=module', '-e', script], options),
    ]);
    assert.equal(JSON.parse(first.stdout).refreshed, true);
    assert.equal(JSON.parse(second.stdout).refreshed, true);
    assert.equal(tokenCalls, 1);
    const stored = JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf-8'));
    assert.equal(stored.profiles.default.oauth_refresh_token, 'rotated-refresh-token');
    assert.equal(stored.profiles.default.oauth_access_token, makeJwt('oauth-user'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('parallel requests in one process renew a lapsed sign-in once', async () => {
  let tokenCalls = 0;
  const server = createServer(async (req, res) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/oauth/token' && req.method === 'POST') {
      tokenCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 75));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        access_token: makeJwt('oauth-user'),
        refresh_token: `rotated-refresh-token-${tokenCalls}`,
        expires_in: 3600,
        refresh_expires_in: 7200,
        scope: 'notis:read',
      }));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ origin }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const home = mkdtempSync(join(tmpdir(), 'notis-cli-refresh-inprocess-'));
  const configDir = join(home, '.notis');
  mkdirSync(configDir, { recursive: true });
  const origin = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: origin,
        oauth_access_token: 'expired-access-token',
        oauth_refresh_token: 'refresh-token',
        oauth_access_expires_at: 1,
        oauth_refresh_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: origin,
        oauth_scopes: ['notis:read'],
        oauth_user_id: 'oauth-user',
      },
    },
  }));

  const oauthModule = new URL('../src/runtime/oauth.js', import.meta.url).href;
  // One runtime shared by every request, as `notis` does for parallel calls.
  const script = `
    import { refreshOAuthCredential } from ${JSON.stringify(oauthModule)};
    const runtime = {
      apiBase: ${JSON.stringify(origin)},
      profileName: 'default',
      credentialKind: 'oauth',
      oauthAccessToken: 'expired-access-token',
      oauthRefreshToken: 'refresh-token',
    };
    const results = await Promise.all(
      Array.from({ length: 4 }, () => refreshOAuthCredential(runtime)),
    );
    process.stdout.write(JSON.stringify(results));
  `;
  try {
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: home,
      env: { PATH: process.env.PATH, HOME: home, NODE_ENV: 'test' },
      encoding: 'utf-8',
    });
    assert.deepEqual(JSON.parse(stdout), [true, true, true, true]);
    assert.equal(tokenCalls, 1);
    const stored = JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf-8'));
    assert.equal(stored.profiles.default.oauth_refresh_token, 'rotated-refresh-token-1');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('an OAuth 401 refreshes the rotating pair and retries exactly once', async () => {
  let protectedCalls = 0;
  let tokenCalls = 0;
  const freshToken = makeJwt('oauth-user');
  const server = createServer(async (req, res) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/.well-known/oauth-protected-resource/cli') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        resource: origin,
        authorization_servers: [origin],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
      return;
    }
    if (req.url === '/.well-known/oauth-authorization-server') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        revocation_endpoint: `${origin}/oauth/revoke`,
      }));
      return;
    }
    if (req.url === '/oauth/token' && req.method === 'POST') {
      tokenCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        access_token: freshToken,
        refresh_token: 'rotated-refresh-token',
        expires_in: 3600,
        refresh_expires_in: 7200,
        scope: 'notis:read',
      }));
      return;
    }
    if (req.url === '/probe') {
      protectedCalls += 1;
      const authorized = req.headers.authorization === `Bearer ${freshToken}`;
      res.writeHead(authorized ? 200 : 401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(authorized ? { ok: true } : { error: 'expired' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const home = mkdtempSync(join(tmpdir(), 'notis-cli-401-refresh-'));
  const configDir = join(home, '.notis');
  mkdirSync(configDir, { recursive: true });
  const origin = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: origin,
        oauth_access_token: 'server-rejected-access-token',
        oauth_refresh_token: 'refresh-token',
        oauth_access_expires_at: future,
        oauth_refresh_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: origin,
        oauth_scopes: ['notis:read'],
        oauth_user_id: 'oauth-user',
      },
    },
  }));

  const transportModule = new URL('../src/runtime/transport.js', import.meta.url).href;
  const script = `
    import { httpRequest } from ${JSON.stringify(transportModule)};
    const runtime = {
      apiBase: ${JSON.stringify(origin)},
      profileName: 'default',
      jwt: 'server-rejected-access-token',
      credentialKind: 'oauth',
      credentialSource: 'oauth',
      oauthAccessToken: 'server-rejected-access-token',
      oauthRefreshToken: 'refresh-token',
      oauthAccessExpiresAt: ${future},
      timeoutMs: 5000,
      cliVersion: 'test',
    };
    const result = await httpRequest({
      runtime,
      method: 'GET',
      path: '/probe',
      requireAuth: true,
    });
    process.stdout.write(JSON.stringify({ payload: result.payload, token: runtime.jwt }));
  `;
  try {
    const result = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        cwd: home,
        env: { PATH: process.env.PATH, HOME: home, NODE_ENV: 'test' },
        encoding: 'utf-8',
      },
    );
    const payload = JSON.parse(result.stdout);
    assert.deepEqual(payload.payload, { ok: true });
    assert.equal(payload.token, freshToken);
    assert.equal(protectedCalls, 2);
    assert.equal(tokenCalls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('OAuth config writes are atomic and leave one complete JSON file', () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-atomic-'));
  const configFile = join(home, 'config.json');
  const normalized = normalizeConfig({
    oauth_access_token: makeJwt(),
    oauth_refresh_token: 'refresh-token',
    oauth_access_expires_at: future,
  });
  withConfigFile(configFile, () => saveConfig(normalized));

  assert.deepEqual(
    normalizeConfig(JSON.parse(readFileSync(configFile, 'utf-8'))),
    normalized,
  );
});

// Authorizing one profile rewrites the shared config every other profile lives
// in. Losing a sibling's credential to that write is the exact failure the
// profile model exists to prevent.
test('authorizing one profile leaves every other profile signed in', () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-config-merge-'));
  const configFile = join(home, 'config.json');
  withConfigFile(configFile, () => {
    saveConfig(normalizeConfig({
      current_profile: 'default',
      profiles: {
        default: { oauth_access_token: makeJwt('first-user'), oauth_access_expires_at: future },
        dev: { dev_access_token: makeJwt('dev-user'), api_base: 'http://localhost:4311' },
      },
    }));

    updateConfig((config) => {
      const next = ensureProfile(config, 'work');
      next.profiles.work.oauth_access_token = makeJwt('second-user');
      next.profiles.work.oauth_access_expires_at = future;
      return next;
    });
  });

  const saved = JSON.parse(readFileSync(configFile, 'utf8'));
  assert.equal(saved.profiles.default.oauth_access_token, makeJwt('first-user'));
  assert.equal(saved.profiles.dev.dev_access_token, makeJwt('dev-user'));
  assert.equal(saved.profiles.work.oauth_access_token, makeJwt('second-user'));
});

// A non-TTY login cannot block on a terminal, so the process that builds the
// authorize URL exits before the browser hand-off completes. The PKCE verifier
// has to survive that exit or the code the user is handed is unusable.
test('login pins the release channel the deployment advertises', async () => {
  // Hermetic: resolveConfigFile honours this env var, so the assertions below
  // never depend on (or rewrite) the developer's real ~/.notis/config.json.
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-')), 'config.json');
  const previousConfigFile = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api-beta.notis.ai/cli',
        authorization_servers: ['https://api-beta.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://beta.notis.ai/cli-setup/code/bootstrap',
        notis_cli_channel: 'beta',
      }));
    }
    if (String(url).endsWith('/oauth/token')) {
      return new Response(JSON.stringify({
        access_token: makeJwt('beta-user'),
        refresh_token: 'refresh-token',
        expires_in: 900,
        scope: 'notis:read notis:write',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api-beta.notis.ai/oauth/authorize',
      token_endpoint: 'https://api-beta.notis.ai/oauth/token',
      revocation_endpoint: 'https://api-beta.notis.ai/oauth/revoke',
    }));
  };

  try {
    const runtime = {
      agentMode: true,
      apiBase: 'https://api-beta.notis.ai',
      profileName: 'beta-channel-test',
      config: normalizeConfig({}),
    };
    const started = await loginWithOAuth(runtime, { mode: 'code' }, null, fetchImpl);
    // Even the command the user is told to paste back belongs to the channel
    // they just authorized against. A deployment from before the rename still
    // answers `beta`, which is the nightly channel.
    assert.match(started.agentAuthorization.redeem_command, /@notis_ai\/cli@nightly /);

    const redeemed = await loginWithOAuth(runtime, { code: 'browser-code' }, null, fetchImpl);
    assert.equal(redeemed.profile.release_channel, 'nightly');
    const stored = JSON.parse(readFileSync(configFile, 'utf8')).profiles['beta-channel-test'];
    // Only the new field is written.
    assert.equal(stored.release_channel, 'nightly');
    assert.equal('channel' in stored, false);
    assert.equal('beta' in stored, false);
    assert.equal(
      getProfile(loadConfig(), 'beta-channel-test').release_channel,
      'nightly',
    );
  } finally {
    if (previousConfigFile === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previousConfigFile;
  }
});

test('a non-interactive login can be completed later with the browser code', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-')), 'config.json');
  const tokenCalls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api.notis.ai/cli',
        authorization_servers: ['https://api.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
    }
    if (String(url).endsWith('/oauth/token')) {
      tokenCalls.push(new URLSearchParams(init.body));
      return new Response(JSON.stringify({
        access_token: makeJwt('oauth-user'),
        refresh_token: 'refresh-token',
        expires_in: 900,
        scope: 'notis:read notis:write',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api.notis.ai/oauth/authorize',
      token_endpoint: 'https://api.notis.ai/oauth/token',
      revocation_endpoint: 'https://api.notis.ai/oauth/revoke',
    }));
  };

  const started = await loginWithOAuth({
    agentMode: true,
    apiBase: 'https://api.notis.ai',
    profileName: 'default',
    config: normalizeConfig({}),
    config_file: configFile,
  }, { mode: 'code' }, null, fetchImpl);
  const challenge = new URL(started.agentAuthorization.authorize_url)
    .searchParams.get('code_challenge');
  assert.equal(
    started.agentAuthorization.redeem_command,
    "npx --package @notis_ai/cli@latest -- notis --profile 'default' login --code <code>",
  );

  // A separate invocation, exactly as the user would run it after authorizing.
  const redeemed = await loginWithOAuth({
    agentMode: true,
    apiBase: 'https://api.notis.ai',
    profileName: 'default',
    config: normalizeConfig({}),
    config_file: configFile,
  }, { code: 'browser-code' }, null, fetchImpl);

  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].get('code'), 'browser-code');
  assert.equal(tokenCalls[0].get('redirect_uri'), 'https://app.notis.ai/cli-setup/code/bootstrap');
  assert.equal(
    createHash('sha256').update(tokenCalls[0].get('code_verifier')).digest('base64url'),
    challenge,
  );
  assert.equal(redeemed.profile.oauth_user_id, 'oauth-user');

  // The single-use verifier must not survive a successful exchange.
  await assert.rejects(
    loginWithOAuth({
      agentMode: true,
      apiBase: 'https://api.notis.ai',
      profileName: 'default',
      config: normalizeConfig({}),
      config_file: configFile,
    }, { code: 'browser-code' }, null, fetchImpl),
    (error) => error?.code === 'oauth_pending_login_missing',
  );
});

test('a code redemption persistence failure revokes the issued grant and keeps the retry state', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-code-persist-failure-'));
  const configFile = join(home, 'config.json');
  const revoked = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/oauth/token')) {
      return new Response(JSON.stringify({
        access_token: makeJwt('unpersisted-code-user'),
        refresh_token: 'unpersisted-code-refresh',
        expires_in: 900,
      }));
    }
    if (String(url).endsWith('/oauth/revoke')) {
      revoked.push(new URLSearchParams(init.body).get('token'));
      return new Response('{}');
    }
    return cliMetadataFetch()(url, init);
  };

  await withConfigFileAsync(configFile, async () => {
    const started = await loginWithOAuth(
      loginRuntime({ outputMode: 'json', config_file: configFile }),
      { mode: 'code' },
      null,
      fetchImpl,
    );
    const authorizeUrl = started.agentAuthorization.authorize_url;
    assert.equal(existsSync(pendingAuthorizationPath(configFile)), true);
    mkdirSync(configFile);
    await assert.rejects(
      loginWithOAuth(
        loginRuntime({ outputMode: 'json', config_file: configFile }),
        { code: 'browser-code' },
        null,
        fetchImpl,
      ),
    );
    assert.equal(existsSync(pendingAuthorizationPath(configFile)), true);
    rmSync(configFile, { recursive: true });
    const retried = await loginWithOAuth(
      loginRuntime({ outputMode: 'json', config_file: configFile }),
      { mode: 'code' },
      null,
      fetchImpl,
    );
    assert.equal(retried.agentAuthorization.authorize_url, authorizeUrl);
    const redeemed = await loginWithOAuth(
      loginRuntime({ outputMode: 'json', config_file: configFile }),
      { code: 'fresh-browser-code' },
      null,
      fetchImpl,
    );
    assert.equal(redeemed.profile.oauth_user_id, 'unpersisted-code-user');
    assert.equal(existsSync(pendingAuthorizationPath(configFile)), false);
  });
  assert.deepEqual(revoked, ['unpersisted-code-refresh']);
});

test('a deployment that advertises no channel resolves nightly from the nightly API host', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-legacy-channel-')), 'config.json');
  const previousConfigFile = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api-beta.notis.ai/cli',
        authorization_servers: ['https://api-beta.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://beta.notis.ai/cli-setup/code/bootstrap',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api-beta.notis.ai/oauth/authorize',
      token_endpoint: 'https://api-beta.notis.ai/oauth/token',
      revocation_endpoint: 'https://api-beta.notis.ai/oauth/revoke',
    }));
  };
  try {
    const started = await loginWithOAuth({
      agentMode: true,
      apiBase: 'https://api-beta.notis.ai',
      profileName: 'legacy-beta',
      config: normalizeConfig({}),
    }, { mode: 'code' }, null, fetchImpl);
    assert.match(started.agentAuthorization.redeem_command, /@notis_ai\/cli@nightly /);
  } finally {
    if (previousConfigFile === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previousConfigFile;
  }
});

test('retrying a pending non-interactive login reuses its PKCE authorization', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-retry-')), 'config.json');
  const tokenCalls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api.notis.ai/cli',
        authorization_servers: ['https://api.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
    }
    if (String(url).endsWith('/oauth/token')) {
      tokenCalls.push(new URLSearchParams(init.body));
      return new Response(JSON.stringify({
        access_token: makeJwt('oauth-user'),
        refresh_token: 'refresh-token',
        expires_in: 900,
        scope: 'notis:read notis:write',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api.notis.ai/oauth/authorize',
      token_endpoint: 'https://api.notis.ai/oauth/token',
      revocation_endpoint: 'https://api.notis.ai/oauth/revoke',
    }));
  };
  const runtime = () => ({
    agentMode: true,
    apiBase: 'https://api.notis.ai',
    profileName: 'default',
    config: normalizeConfig({}),
    config_file: configFile,
  });

  const first = await loginWithOAuth(runtime(), { mode: 'code' }, null, fetchImpl);
  const retried = await loginWithOAuth(runtime(), { mode: 'code' }, null, fetchImpl);
  assert.equal(retried.agentAuthorization.authorize_url, first.agentAuthorization.authorize_url);
  assert.ok(retried.agentAuthorization.expires_in <= first.agentAuthorization.expires_in);

  await loginWithOAuth(runtime(), { code: 'first-browser-code' }, null, fetchImpl);
  const originalChallenge = new URL(first.agentAuthorization.authorize_url)
    .searchParams.get('code_challenge');
  assert.equal(tokenCalls.length, 1);
  assert.equal(
    createHash('sha256').update(tokenCalls[0].get('code_verifier')).digest('base64url'),
    originalChallenge,
  );
});

test('pending non-interactive logins remain isolated by profile', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-')), 'config.json');
  const challenges = new Map();
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api.notis.ai/cli',
        authorization_servers: ['https://api.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
    }
    if (String(url).endsWith('/oauth/token')) {
      const body = new URLSearchParams(init.body);
      challenges.set(
        body.get('code'),
        createHash('sha256').update(body.get('code_verifier')).digest('base64url'),
      );
      return new Response(JSON.stringify({
        access_token: makeJwt(body.get('code')),
        refresh_token: `refresh-${body.get('code')}`,
        expires_in: 900,
        scope: 'notis:read notis:write',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api.notis.ai/oauth/authorize',
      token_endpoint: 'https://api.notis.ai/oauth/token',
      revocation_endpoint: 'https://api.notis.ai/oauth/revoke',
    }));
  };
  const runtime = (profileName) => ({
    agentMode: true,
    apiBase: 'https://api.notis.ai',
    profileName,
    config: normalizeConfig({}),
    config_file: configFile,
  });

  const first = await loginWithOAuth(runtime('first'), { mode: 'code' }, null, fetchImpl);
  const second = await loginWithOAuth(runtime('second'), { mode: 'code' }, null, fetchImpl);
  assert.match(first.agentAuthorization.redeem_command, /--profile 'first'/);
  assert.match(second.agentAuthorization.redeem_command, /--profile 'second'/);

  await loginWithOAuth(runtime('first'), { code: 'first-code' }, null, fetchImpl);
  await loginWithOAuth(runtime('second'), { code: 'second-code' }, null, fetchImpl);

  assert.equal(
    challenges.get('first-code'),
    new URL(first.agentAuthorization.authorize_url).searchParams.get('code_challenge'),
  );
  assert.equal(
    challenges.get('second-code'),
    new URL(second.agentAuthorization.authorize_url).searchParams.get('code_challenge'),
  );
});

function cliMetadataFetch({ withToken = false } = {}) {
  return async (url) => {
    if (withToken && String(url).endsWith('/oauth/token')) {
      return new Response(JSON.stringify({
        access_token: makeJwt('detached-demo-user'),
        refresh_token: 'refresh-token',
        expires_in: 900,
        scope: 'notis:read notis:write',
      }));
    }
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api.notis.ai/cli',
        authorization_servers: ['https://mcp.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://mcp.notis.ai/oauth/authorize',
      token_endpoint: 'https://mcp.notis.ai/oauth/token',
      revocation_endpoint: 'https://mcp.notis.ai/oauth/revoke',
    }));
  };
}

// These cases model a personal terminal. Keep filesystem host detection out of
// that fixture too: env/platform overrides alone cannot hide a real cloud root.
// Only the two host markers are absent; config files and listener locks use fs.
async function onPersonalHost(run) {
  const original = fs.statSync;
  fs.statSync = (path, ...args) => {
    if (path === CLOUD_COMPUTER_MARKER || path === '/.dockerenv') {
      throw Object.assign(new Error('fixture host marker absent'), { code: 'ENOENT' });
    }
    return original(path, ...args);
  };
  syncBuiltinESMExports();
  try { return await run(); }
  finally { fs.statSync = original; syncBuiltinESMExports(); }
}

function loginRuntime(overrides = {}) {
  return {
    agentMode: false,
    outputMode: 'table',
    apiBase: 'https://api.notis.ai',
    profileName: 'default',
    config: normalizeConfig({}),
    config_file: join(mkdtempSync(join(tmpdir(), 'notis-oauth-')), 'config.json'),
    // Make loopback expectations independent of the machine running the suite.
    hostEnvironment: {},
    hostPlatform: 'darwin',
    ...overrides,
  };
}

test('invalid login modes fail as usage errors before OAuth discovery', async () => {
  let requests = 0;
  await assert.rejects(
    loginWithOAuth(
      loginRuntime(),
      { mode: 'surprise' },
      null,
      async () => { requests += 1; return new Response('{}'); },
    ),
    (error) => {
      assert.equal(error.code, 'usage_error');
      assert.equal(error.exitCode, 2);
      assert.equal(error.details.mode, 'surprise');
      return true;
    },
  );
  assert.equal(requests, 0);
});

test('invalid login modes cannot bypass usage validation during code redemption', async () => {
  let requests = 0;
  await assert.rejects(
    loginWithOAuth(
      loginRuntime(),
      { code: 'opaque-code', mode: 'surprise' },
      null,
      async () => { requests += 1; return new Response('{}'); },
    ),
    (error) => error?.code === 'usage_error' && error?.exitCode === 2,
  );
  assert.equal(requests, 0);
});

for (const invalidTimeout of [0, -1, 'not-a-number', 1.5, Infinity, 2_147_484]) {
  test(`invalid timeout ${String(invalidTimeout)} fails before OAuth discovery`, async () => {
    let requests = 0;
    await assert.rejects(
      loginWithOAuth(
        loginRuntime(),
        { timeoutSeconds: invalidTimeout },
        null,
        async () => { requests += 1; return new Response('{}'); },
      ),
      (error) => error?.code === 'usage_error' && error?.exitCode === 2,
    );
    assert.equal(requests, 0);
  });
}

for (const outputMode of ['yaml', 'ndjson']) {
  test(`${outputMode} login returns through a detached listener instead of blocking`, async () => {
    const configFile = join(mkdtempSync(join(tmpdir(), `notis-oauth-${outputMode}-`)), 'config.json');
    let listenerStarted = false;
    const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
      loginRuntime({ outputMode, config_file: configFile }),
      {},
      null,
      cliMetadataFetch(),
      async () => { throw new Error('machine output must not wait in-process'); },
      async () => {
        listenerStarted = true;
        return {
          pid: 4242,
          port: 51791,
          redirectUri: 'http://127.0.0.1:51791/callback',
        };
      },
    ));
    assert.equal(listenerStarted, true);
    assert.equal(result.agentAuthorization.hand_off, 'browser_callback');
  });
}

test('--mode browser is refused in agent mode rather than deadlocking on a callback', async () => {
  await assert.rejects(
    loginWithOAuth(
      loginRuntime({ agentMode: true }),
      { mode: 'browser' },
      null,
      cliMetadataFetch(),
    ),
    (error) => {
      assert.equal(error.code, 'oauth_login_mode_unavailable');
      return true;
    },
  );
});

test('--mode browser overrides the non-blocking default when stdout is only piped', async () => {
  let receiverCreated = false;
  const notices = [];
  await assert.rejects(
    loginWithOAuth(
      loginRuntime({ outputMode: 'json' }),
      { mode: 'browser', browser: false, timeoutMs: 20 },
      {
        note: () => { throw new Error('machine mode must not rely on a table-only note'); },
        notice: (message) => notices.push(message),
      },
      cliMetadataFetch(),
      async (opts) => {
        receiverCreated = true;
        return createLoopbackReceiver(opts);
      },
    ),
    (error) => {
      assert.equal(error.code, 'oauth_timeout');
      return true;
    },
  );
  assert.ok(receiverCreated, 'a piped --mode browser login must still open a loopback listener');
  assert.match(notices.join('\n'), /^Authorize Notis CLI: https:\/\/mcp\.notis\.ai/m);
});

test('--mode code uses the Portal callback even on an interactive terminal', async () => {
  let receiverCreated = false;
  const result = await loginWithOAuth(
    loginRuntime({ outputMode: 'json' }),
    { mode: 'code' },
    null,
    cliMetadataFetch(),
    async () => {
      receiverCreated = true;
      throw new Error('unreachable');
    },
  );
  assert.equal(receiverCreated, false);
  assert.equal(
    new URL(result.agentAuthorization.authorize_url).searchParams.get('redirect_uri'),
    'https://app.notis.ai/cli-setup/code/bootstrap',
  );
});

test('a login falls back to the code flow when no loopback listener can bind', async () => {
  const notes = [];
  const result = await loginWithOAuth(
    loginRuntime({ outputMode: 'json' }),
    { mode: 'browser', browser: false },
    { note: (message) => notes.push(message) },
    cliMetadataFetch(),
    async () => {
      throw new Error('EACCES: cannot bind 127.0.0.1');
    },
  );
  assert.equal(
    new URL(result.agentAuthorization.authorize_url).searchParams.get('redirect_uri'),
    'https://app.notis.ai/cli-setup/code/bootstrap',
  );
  assert.match(notes.join('\n'), /switched to the copy-paste code flow/);
});

test('an agent login hands the browser callback to a detached listener, with no code to copy', async () => {
  const calls = [];
  // Scoped config: this test persists listener state for a stub pid, and the
  // shared suite config would carry it into every later test on this profile.
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-detached-')), 'config.json');
  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    {},
    null,
    cliMetadataFetch(),
    async () => { throw new Error('an agent login must not hold the listener in-process'); },
    async (runtime, payload) => {
      calls.push(payload);
      return { pid: 4242, port: 51789, redirectUri: 'http://127.0.0.1:51789/callback' };
    },
  ));

  const authorization = result.agentAuthorization;
  assert.equal(authorization.hand_off, 'browser_callback');
  assert.equal(
    new URL(authorization.authorize_url).searchParams.get('redirect_uri'),
    'http://127.0.0.1:51789/callback',
  );
  assert.equal(authorization.redeem_command, undefined);
  assert.match(authorization.confirm_command, /start$/);
  // No explicit route was asked for, so confirming must stay free to follow
  // the account to its release channel.
  assert.doesNotMatch(authorization.confirm_command, /--api-base/);
  // The child must be handed the verifier for the challenge the user is sent.
  assert.equal(
    createHash('sha256').update(calls[0].verifier, 'ascii').digest('base64url'),
    new URL(authorization.authorize_url).searchParams.get('code_challenge'),
  );
});

test('an agent login opens the sign-in page for the person and says so', async () => {
  const opened = [];
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-opens-')), 'config.json');
  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    { openAgentBrowser: async (url) => { opened.push(url); return true; } },
    null,
    cliMetadataFetch(),
    async () => { throw new Error('an agent login must not hold the listener in-process'); },
    async () => ({ pid: 4243, port: 51790, redirectUri: 'http://127.0.0.1:51790/callback' }),
  ));
  const authorization = result.agentAuthorization;
  assert.deepEqual(opened, [authorization.authorize_url]);
  assert.equal(authorization.browser_opened, true);
  assert.match(loginAgentAuthorizationPresentation(authorization).humanSummary, /opened in the user's browser/);
  // --no-browser keeps it a link to hand over.
  const quiet = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    { browser: false, scope: ['notis:read'], openAgentBrowser: async () => { throw new Error('must not open'); } },
    null,
    cliMetadataFetch(),
    async () => { throw new Error('an agent login must not hold the listener in-process'); },
    async () => ({ pid: 4244, port: 51791, redirectUri: 'http://127.0.0.1:51791/callback' }),
  ));
  assert.equal(quiet.agentAuthorization.browser_opened, false);
  assert.match(loginAgentAuthorizationPresentation(quiet.agentAuthorization).humanSummary, /^Give the user the authorization URL/);
});

test('the sign-in page opens only where the person can see it', () => {
  assert.equal(canOpenBrowser({}, 'darwin'), true);
  assert.equal(canOpenBrowser({}, 'win32'), true);
  assert.equal(canOpenBrowser({}, 'linux'), false);
  assert.equal(canOpenBrowser({ DISPLAY: ':0' }, 'linux'), true);
  assert.equal(canOpenBrowser({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux'), true);
  assert.equal(canOpenBrowser({ SSH_CONNECTION: '1 2 3 4' }, 'darwin'), false);
  assert.equal(canOpenBrowser({ CI: 'true' }, 'darwin'), false);
  assert.equal(canOpenBrowser({ CI: 'false' }, 'darwin'), true);
  assert.equal(canOpenBrowser({ BROWSER: 'none' }, 'darwin'), false);
  assert.equal(canOpenBrowser({ NOTIS_NO_BROWSER: '1' }, 'darwin'), false);
  assert.equal(canOpenBrowser({ NODE_TEST_CONTEXT: 'child' }, 'darwin'), false);
  assert.equal(canOpenBrowser({}, 'freebsd'), false);
});

test('opening the page reads the opener: a refused launch hands the person the link instead', async () => {
  const fakeSpawn = (behave) => (command, args) => {
    const child = new EventEmitter();
    child.unref = () => {};
    setImmediate(() => behave(child, command, args));
    return child;
  };
  const url = 'https://app.notis.ai/oauth/authorize?x=1';
  const seen = [];
  assert.equal(await openBrowserForAgent(url, { env: {}, platform: 'darwin',
    spawnImpl: fakeSpawn((child, command, args) => { seen.push([command, ...args]); child.emit('exit', 0); }) }), true);
  assert.deepEqual(seen, [['open', url]]);
  assert.equal(await openBrowserForAgent(url, { env: {}, platform: 'darwin',
    spawnImpl: fakeSpawn((child) => child.emit('exit', 1)) }), false);
  assert.equal(await openBrowserForAgent(url, { env: {}, platform: 'darwin',
    spawnImpl: fakeSpawn((child) => child.emit('error', new Error('ENOENT'))) }), false);
  // An opener that stays up with the browser counts as opened.
  assert.equal(await openBrowserForAgent(url, { env: {}, platform: 'darwin', waitMs: 20,
    spawnImpl: fakeSpawn(() => {}) }), true);
  assert.equal(await openBrowserForAgent(url, { env: { SSH_TTY: '/dev/ttys001' }, platform: 'darwin',
    spawnImpl: () => { throw new Error('must not spawn'); } }), false);
});

test('an agent login keeps the local callback when inherited CI flags are disabled', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-disabled-ci-')), 'config.json');
  let listenerStarted = false;
  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({
      agentMode: true,
      config_file: configFile,
      hostEnvironment: { CI: 'false', VERCEL: '0' },
    }),
    {},
    null,
    cliMetadataFetch(),
    undefined,
    async () => {
      listenerStarted = true;
      return {
        pid: 4242,
        port: 51790,
        redirectUri: 'http://127.0.0.1:51790/callback',
      };
    },
  ));
  assert.equal(listenerStarted, true);
  assert.equal(result.agentAuthorization.hand_off, 'browser_callback');
});

test('start-style login adopts a credential persisted during discovery', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-confirm-race-')), 'config.json');
  const runtime = loginRuntime({
    agentMode: true,
    config_file: configFile,
  });
  let discoveryCalls = 0;
  let listenerSpawns = 0;
  const fetchImpl = async (url) => {
    discoveryCalls += 1;
    if (discoveryCalls === 2) {
      writeFileSync(configFile, JSON.stringify({
        current_profile: 'default',
        profiles: {
          default: {
            oauth_access_token: makeJwt('just-finished-user'),
            oauth_access_expires_at: future,
            oauth_refresh_token: 'just-finished-refresh',
            oauth_refresh_expires_at: future,
            oauth_client_id: 'notis_cli',
            oauth_issuer: 'https://mcp.notis.ai',
            oauth_api_base: 'https://api.notis.ai',
            oauth_resource: 'https://api.notis.ai/cli',
            oauth_scopes: ['notis:read'],
            oauth_user_id: 'just-finished-user',
          },
        },
      }));
    }
    return cliMetadataFetch()(url);
  };

  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    runtime,
    { reusePersistedCredential: true },
    null,
    fetchImpl,
    undefined,
    async () => { listenerSpawns += 1; return null; },
  ));

  assert.equal(result.reusedPersistedCredential, true);
  assert.equal(runtime.oauthUserId, 'just-finished-user');
  assert.equal(runtime.jwt, makeJwt('just-finished-user'));
  assert.equal(listenerSpawns, 0);
  assert.equal(existsSync(listenerStatePath(configFile)), false);
  assert.equal(existsSync(pendingAuthorizationPath(configFile)), false);
});

test('start-style explicit browser login releases publication locks before foreground persistence', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-browser-lock-')), 'config.json');
  const login = withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({ config_file: configFile }),
    { mode: 'browser', browser: false, reusePersistedCredential: true },
    null,
    cliMetadataFetch({ withToken: true }),
    async () => ({
      redirectUri: 'http://127.0.0.1:51801/callback',
      waitForCode: async () => 'foreground-code',
      complete() {},
      fail() {},
      close: async () => {},
    }),
  ));
  const result = await Promise.race([
    login,
    new Promise((_resolve, reject) => {
      setTimeout(() => reject(new Error('foreground login self-deadlocked')), 1000).unref?.();
    }),
  ]);
  assert.equal(result.profile.oauth_user_id, 'detached-demo-user');
});

test('the detached listener is spawned without a Windows console window', () => {
  const source = readFileSync(new URL('../src/runtime/oauth.js', import.meta.url), 'utf-8');
  const spawnStart = source.indexOf('child = spawn(process.execPath, [LISTENER_SCRIPT');
  assert.ok(spawnStart >= 0);
  assert.match(source.slice(spawnStart, spawnStart + 600), /windowsHide: true/);
});

test('the detached listener child receives an allowlisted environment only', () => {
  const previous = process.env.NOTIS_CLI_CONFIG_FILE;
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-child-env-')), 'config.json');
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  try {
    const childEnv = listenerChildEnvironment({
      PATH: '/usr/bin',
      HOME: '/safe-home',
      NOTIS_JWT: 'must-not-leak',
      OPENAI_API_KEY: 'must-not-leak',
      RANDOM_SERVICE_SECRET: 'must-not-leak',
    });
    assert.equal(childEnv.PATH, '/usr/bin');
    assert.equal(childEnv.HOME, '/safe-home');
    assert.equal(childEnv.NOTIS_CLI_CONFIG_FILE, configFile);
    assert.equal(childEnv.NOTIS_JWT, undefined);
    assert.equal(childEnv.OPENAI_API_KEY, undefined);
    assert.equal(childEnv.RANDOM_SERVICE_SECRET, undefined);
  } finally {
    if (previous === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previous;
  }
});

test('an agent login falls back to a copyable code when no listener can be detached', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-nodetach-')), 'config.json');
  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    {},
    null,
    cliMetadataFetch(),
    undefined,
    async () => null,
  ));

  assert.equal(result.agentAuthorization.hand_off, 'code');
  assert.equal(
    new URL(result.agentAuthorization.authorize_url).searchParams.get('redirect_uri'),
    'https://app.notis.ai/cli-setup/code/bootstrap',
  );
  assert.match(result.agentAuthorization.redeem_command, /login --code <code>$/);
});

// A process that really looks like a listener: liveness now matches the command
// line, so a bare `node -e` sleeper is correctly no longer recognised as one.
function spawnFakeListener() {
  const dir = mkdtempSync(join(tmpdir(), 'notis-fake-listener-'));
  const script = join(dir, 'login-listener.js');
  writeFileSync(script, 'setTimeout(() => {}, 120_000);\n');
  const listenerIdentity = randomBytes(18).toString('base64url');
  const child = spawn(process.execPath, [script, listenerIdentity], { detached: true, stdio: 'ignore' });
  child.listenerIdentity = listenerIdentity;
  child.listenerScript = script;
  child.unref();
  return child;
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function listenerStatePath(configFile, profileName = 'default') {
  return `${configFile}.login-listener.${createHash('sha256').update(profileName).digest('hex').slice(0, 16)}`;
}

function pendingAuthorizationPath(configFile, profileName = 'default') {
  return `${configFile}.pending-login.${createHash('sha256').update(profileName).digest('hex').slice(0, 16)}`;
}

test('login agent summaries match browser-callback and code hand-offs', () => {
  const browser = loginAgentAuthorizationPresentation({
    hand_off: 'browser_callback',
    confirm_command: 'notis start',
    authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=browser',
  });
  assert.match(browser.humanSummary, /there is no code/i);
  assert.equal(browser.hints[0].command, 'notis start');
  assert.equal(
    browser.renderHuman(),
    'Authorize Notis CLI: https://mcp.notis.ai/oauth/authorize?state=browser',
  );

  const code = loginAgentAuthorizationPresentation({
    hand_off: 'code',
    redeem_command: "notis --profile 'work' login --code <code>",
    authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=code',
  });
  assert.match(code.humanSummary, /ask them for the code/i);
  assert.equal(code.hints[0].command, "notis --profile 'work' login --code <code>");
  assert.equal(
    code.renderHuman(),
    'Authorize Notis CLI: https://mcp.notis.ai/oauth/authorize?state=code',
  );
});

test('logout summaries distinguish cleared OAuth state from an empty profile', () => {
  assert.match(
    logoutHumanSummary({ profiles: ['pending'] }, { allProfiles: false, profileName: 'pending' }),
    /OAuth state was cleared[\s\S]*pending authorization/,
  );
  assert.match(
    logoutHumanSummary({ profiles: [] }, { allProfiles: false, profileName: 'empty' }),
    /No OAuth credential was connected/,
  );
  assert.match(
    logoutHumanSummary({ profiles: ['pending'] }, { allProfiles: true, profileName: 'pending' }),
    /connected or pending CLI profiles/,
  );
});

test('Windows listener identity reads the Node command line instead of tasklist metadata', () => {
  const calls = [];
  const alive = listenerProcessIsAlive(4242, {
    platform: 'win32',
    signal: () => {},
    run: (command, args, options) => {
      calls.push({ command, args, options });
      return '"C:\\Program Files\\nodejs\\node.exe" C:\\notis\\login-listener.js listener-identity';
    },
    expectedIdentity: 'listener-identity',
    expectedScriptPath: 'C:\\notis\\login-listener.js',
  });
  assert.equal(alive, true);
  assert.equal(calls[0].command, 'powershell.exe');
  assert.match(calls[0].args.at(-1), /Get-CimInstance Win32_Process/);
  assert.ok(Number.isFinite(calls[0].options.timeout));
  assert.ok(calls[0].options.timeout > 0);
  assert.equal(calls[0].args.join(' ').includes('tasklist'), false);

  assert.equal(listenerProcessIsAlive(4242, {
    platform: 'win32',
    signal: () => {},
    run: () => '"C:\\Program Files\\nodejs\\node.exe" unrelated.js',
    expectedIdentity: 'listener-identity',
    expectedScriptPath: 'C:\\notis\\login-listener.js',
  }), false);
  assert.equal(listenerProcessIsAlive(4242, {
    platform: 'win32',
    signal: () => {},
    run: () => '"C:\\Program Files\\nodejs\\node.exe" C:\\other\\login-listener.js listener-identity',
    expectedIdentity: 'listener-identity',
    expectedScriptPath: 'C:\\notis\\login-listener.js',
  }), false);

  const timedOutProbes = [];
  assert.equal(listenerProcessIsAlive(4242, {
    platform: 'win32',
    signal: () => {},
    run: (command, _args, options) => {
      timedOutProbes.push({ command, timeout: options.timeout });
      const error = new Error('probe timed out');
      error.code = 'ETIMEDOUT';
      throw error;
    },
    expectedIdentity: 'listener-identity',
    expectedScriptPath: 'C:\\notis\\login-listener.js',
  }), false);
  assert.deepEqual(timedOutProbes.map(({ command }) => command), ['powershell.exe', 'pwsh.exe']);
  assert.ok(timedOutProbes.every(({ timeout }) => Number.isFinite(timeout) && timeout > 0));
});

// The config path is read from the environment at call time, and these flows
// stay in-flight across awaits, so the sync withConfigFile helper would restore
// it mid-login.
// These in-process login cases use the personal-host filesystem fixture too;
// explicit remote environment markers still select the remote code flow.
async function withConfigFileAsync(configFile, run) {
  const previous = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  try {
    return await onPersonalHost(run);
  } finally {
    if (previous === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previous;
  }
}

test('re-running an agent login reuses the listener already waiting on the browser', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-reuse-')), 'config.json');
  const fake = spawnFakeListener();
  let spawns = 0;
  let opened = 0;
  const spawnListener = async () => {
    spawns += 1;
    return {
      pid: fake.pid,
      port: 51790,
      redirectUri: 'http://127.0.0.1:51790/callback',
      identityToken: fake.listenerIdentity,
      scriptPath: fake.listenerScript,
    };
  };
  const login = () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    { openAgentBrowser: async () => { opened += 1; return true; } },
    null,
    cliMetadataFetch(),
    undefined,
    spawnListener,
  );

  const { first, second } = await withConfigFileAsync(configFile, async () => {
    const one = await login();
    const two = await login();
    return { first: one, second: two };
  });

  assert.equal(spawns, 1, 'a second run must not strand another detached listener');
  assert.equal(second.agentAuthorization.authorize_url, first.agentAuthorization.authorize_url);
  assert.equal(second.agentAuthorization.hand_off, 'browser_callback');
  // The page the first run opened is still there: a repeat run opens no second tab.
  assert.equal(opened, 1);
  assert.equal(first.agentAuthorization.browser_opened, true);
  assert.equal(second.agentAuthorization.browser_opened, false);
  try { process.kill(fake.pid); } catch { /* already stopped */ }
});

test('a detached confirmation preserves a custom API target before the profile exists', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-confirm-target-')), 'config.json');
  const fake = spawnFakeListener();
  const apiBase = 'https://api.custom.test';
  let spawns = 0;
  const spawnListener = async () => {
    spawns += 1;
    return {
      pid: fake.pid,
      port: 51796,
      redirectUri: 'http://127.0.0.1:51796/callback',
      identityToken: fake.listenerIdentity,
      scriptPath: fake.listenerScript,
    };
  };

  try {
    const { first, second } = await withConfigFileAsync(configFile, async () => {
      const runtime = () => loginRuntime({
        agentMode: true,
        profileName: 'custom-target',
        apiBase,
        requestedApiBase: apiBase,
        config_file: configFile,
      });
      const one = await loginWithOAuth(
        runtime(), {}, null, cliMetadataFetch(), undefined, spawnListener,
      );
      const two = await loginWithOAuth(
        runtime(), {}, null, cliMetadataFetch(), undefined, spawnListener,
      );
      return { first: one, second: two };
    });

    assert.match(
      first.agentAuthorization.confirm_command,
      /--profile 'custom-target' --api-base 'https:\/\/api\.custom\.test' start$/,
    );
    assert.equal(second.agentAuthorization.confirm_command, first.agentAuthorization.confirm_command);
    assert.equal(second.agentAuthorization.authorize_url, first.agentAuthorization.authorize_url);
    assert.equal(spawns, 1, 'confirmation routing must reuse the original custom-target listener');
  } finally {
    try { process.kill(fake.pid); } catch { /* already stopped */ }
  }
});

test('an interactive auto retry reuses the detached listener already waiting', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-interactive-reuse-')), 'config.json');
  const fake = spawnFakeListener();
  const authorizeUrl = 'https://mcp.notis.ai/oauth/authorize?state=interactive-reuse';
  writeFileSync(listenerStatePath(configFile), JSON.stringify({
    profile: 'default',
    api_base: 'https://api.notis.ai',
    pid: fake.pid,
    port: 51796,
    authorize_url: authorizeUrl,
    issuer: 'https://mcp.notis.ai',
    resource: 'https://api.notis.ai/cli',
    client_id: 'notis_cli',
    token_endpoint: 'https://mcp.notis.ai/oauth/token',
    scopes: DEFAULT_CLI_OAUTH_SCOPES,
    identity_token: fake.listenerIdentity,
    listener_script: fake.listenerScript,
    expires_at: Math.floor(Date.now() / 1000) + 600,
  }));
  let receiverCreations = 0;

  try {
    const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
      loginRuntime({ outputMode: 'table', config_file: configFile }),
      {},
      null,
      cliMetadataFetch(),
      async () => { receiverCreations += 1; throw new Error('must reuse'); },
    ));
    assert.equal(result.agentAuthorization.authorize_url, authorizeUrl);
    assert.equal(result.agentAuthorization.hand_off, 'browser_callback');
    assert.equal(receiverCreations, 0);
    assert.equal(processIsAlive(fake.pid), true);
  } finally {
    try { process.kill(fake.pid); } catch { /* already stopped */ }
  }
});

test('concurrent agent logins serialize listener creation and reuse one authorization', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-concurrent-listener-')), 'config.json');
  const fake = spawnFakeListener();
  let spawns = 0;
  const spawnListener = async () => {
    spawns += 1;
    await new Promise((resolve) => setTimeout(resolve, 40));
    return {
      pid: fake.pid,
      port: 51791,
      redirectUri: 'http://127.0.0.1:51791/callback',
      identityToken: fake.listenerIdentity,
      scriptPath: fake.listenerScript,
    };
  };
  const login = () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    {},
    null,
    cliMetadataFetch(),
    undefined,
    spawnListener,
  );

  try {
    const [first, second] = await withConfigFileAsync(
      configFile,
      () => Promise.all([login(), login()]),
    );
    assert.equal(spawns, 1);
    assert.equal(second.agentAuthorization.authorize_url, first.agentAuthorization.authorize_url);
    assert.equal(second.agentAuthorization.hand_off, 'browser_callback');
  } finally {
    try { process.kill(fake.pid); } catch { /* already stopped */ }
  }
});

test('an explicit code login retires a concurrently publishing detached listener', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-mixed-mode-')), 'config.json');
  const fake = spawnFakeListener();
  let spawnStarted;
  const started = new Promise((resolve) => { spawnStarted = resolve; });
  let releaseSpawn;
  const released = new Promise((resolve) => { releaseSpawn = resolve; });
  const automatic = () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    {},
    null,
    cliMetadataFetch(),
    undefined,
    async () => {
      spawnStarted();
      await released;
      return {
        pid: fake.pid,
        port: 51793,
        redirectUri: 'http://127.0.0.1:51793/callback',
        identityToken: fake.listenerIdentity,
        scriptPath: fake.listenerScript,
      };
    },
  );
  const code = () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    { mode: 'code' },
    null,
    cliMetadataFetch(),
  );

  try {
    const result = await withConfigFileAsync(configFile, async () => {
      const automaticResult = automatic();
      await started;
      let codeSettled = false;
      const codeResult = code().finally(() => { codeSettled = true; });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(codeSettled, false, 'code mode must wait for listener publication');
      releaseSpawn();
      return Promise.all([automaticResult, codeResult]);
    });
    assert.equal(result[0].agentAuthorization.hand_off, 'browser_callback');
    assert.equal(result[1].agentAuthorization.hand_off, 'code');
    assert.equal(existsSync(listenerStatePath(configFile)), false);
    assert.equal(existsSync(pendingAuthorizationPath(configFile)), true);
    for (let attempt = 0; attempt < 50 && processIsAlive(fake.pid); attempt += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 20); });
    }
    assert.equal(processIsAlive(fake.pid), false);
  } finally {
    try { process.kill(fake.pid); } catch { /* already stopped */ }
  }
});

test('an interactive code login serializes with detached listener publication', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-interactive-code-race-')), 'config.json');
  const fake = spawnFakeListener();
  let spawnStarted;
  const started = new Promise((resolve) => { spawnStarted = resolve; });
  let releaseSpawn;
  const released = new Promise((resolve) => { releaseSpawn = resolve; });
  const automatic = () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    {},
    null,
    cliMetadataFetch(),
    undefined,
    async () => {
      spawnStarted();
      await released;
      return {
        pid: fake.pid,
        port: 51795,
        redirectUri: 'http://127.0.0.1:51795/callback',
        identityToken: fake.listenerIdentity,
        scriptPath: fake.listenerScript,
      };
    },
  );
  const interactiveCode = () => loginWithOAuth(
    loginRuntime({ outputMode: 'table', config_file: configFile }),
    { mode: 'code' },
    { notice() {} },
    cliMetadataFetch({ withToken: true }),
    undefined,
    undefined,
    async () => 'interactive-code',
  );

  try {
    const result = await withConfigFileAsync(configFile, async () => {
      const automaticResult = automatic();
      await started;
      let interactiveSettled = false;
      const codeResult = interactiveCode().finally(() => { interactiveSettled = true; });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(interactiveSettled, false, 'interactive code mode must wait for publication');
      releaseSpawn();
      return Promise.all([automaticResult, codeResult]);
    });
    assert.equal(result[0].agentAuthorization.hand_off, 'browser_callback');
    assert.equal(result[1].profile.oauth_user_id, 'detached-demo-user');
    assert.equal(existsSync(listenerStatePath(configFile)), false);
    assert.equal(existsSync(pendingAuthorizationPath(configFile)), false);
    for (let attempt = 0; attempt < 50 && processIsAlive(fake.pid); attempt += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 20); });
    }
    assert.equal(processIsAlive(fake.pid), false);
  } finally {
    releaseSpawn?.();
    try { process.kill(fake.pid); } catch { /* already stopped */ }
  }
});

test('Windows listener cancellation uses the durable state channel', () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-windows-cancel-')), 'config.json');
  const fake = spawnFakeListener();
  writeFileSync(listenerStatePath(configFile), JSON.stringify({
    profile: 'default',
    api_base: 'https://api.notis.ai',
    pid: fake.pid,
    identity_token: fake.listenerIdentity,
    listener_script: fake.listenerScript,
    port: 51794,
    authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=windows-cancel',
    expires_at: Math.floor(Date.now() / 1000) + 600,
  }));
  let signals = 0;
  try {
    withConfigFile(configFile, () => stopPendingListener(
      { profileName: 'default', apiBase: 'https://api.notis.ai' },
      { platform: 'win32', signal: () => { signals += 1; } },
    ));
    assert.equal(signals, 0);
    assert.equal(JSON.parse(readFileSync(listenerStatePath(configFile), 'utf-8')).cancelled, true);
    assert.equal(processIsAlive(fake.pid), true);
  } finally {
    try { process.kill(fake.pid); } catch { /* already stopped */ }
  }
});

test('switching API environments stops the previous profile listener before replacement', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-api-switch-')), 'config.json');
  const oldListener = spawnFakeListener();
  const replacement = spawnFakeListener();
  writeFileSync(listenerStatePath(configFile), JSON.stringify({
    profile: 'default',
    api_base: 'https://api-beta.notis.ai',
    pid: oldListener.pid,
    identity_token: oldListener.listenerIdentity,
    listener_script: oldListener.listenerScript,
    port: 51792,
    authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=old',
    issuer: 'https://mcp.notis.ai',
    resource: 'https://api-beta.notis.ai/cli',
    client_id: 'notis_cli',
    token_endpoint: 'https://mcp.notis.ai/oauth/token',
    scopes: DEFAULT_CLI_OAUTH_SCOPES,
    expires_at: Math.floor(Date.now() / 1000) + 600,
  }));

  try {
    await withConfigFileAsync(configFile, () => loginWithOAuth(
      loginRuntime({ agentMode: true, apiBase: 'https://api.notis.ai', config_file: configFile }),
      {},
      null,
      cliMetadataFetch(),
      undefined,
      async () => ({
        pid: replacement.pid,
        port: 51793,
        redirectUri: 'http://127.0.0.1:51793/callback',
        identityToken: replacement.listenerIdentity,
        scriptPath: replacement.listenerScript,
      }),
    ));

    for (let attempt = 0; attempt < 50 && processIsAlive(oldListener.pid); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(processIsAlive(oldListener.pid), false);
    const state = JSON.parse(readFileSync(listenerStatePath(configFile), 'utf-8'));
    assert.equal(state.api_base, 'https://api.notis.ai');
    assert.equal(state.pid, replacement.pid);
  } finally {
    try { process.kill(oldListener.pid); } catch { /* already stopped */ }
    try { process.kill(replacement.pid); } catch { /* already stopped */ }
  }
});

test('the detached listener persists the credential the browser returns', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-listener-'));
  const configFile = join(home, 'config.json');
  const payloadFile = join(home, 'payload.json');
  const tokenCalls = [];
  const fetchImpl = async (url, init) => {
    tokenCalls.push(new URLSearchParams(init.body));
    return new Response(JSON.stringify({
      access_token: makeJwt('listener-user'),
      refresh_token: 'refresh-token',
      expires_in: 900,
      scope: 'notis:read notis:write',
    }));
  };

  const state = 'listener-state';
  writeFileSync(payloadFile, JSON.stringify({
    profile: 'default',
    api_base: 'https://api.notis.ai',
    verifier: 'listener-verifier',
    state,
    scopes: ['notis:read'],
    timeout_ms: 10_000,
    portal_origin: 'https://app.notis.ai',
    metadata: {
      issuer: 'https://mcp.notis.ai',
      resource: 'https://api.notis.ai/cli',
      clientId: 'notis_cli',
      tokenEndpoint: 'https://mcp.notis.ai/oauth/token',
      apiBase: 'https://api.notis.ai',
    },
  }));

  // The child reports its port to its parent over IPC. Standing in as the
  // parent is what lets this test drive the callback the browser would make.
  const originalSend = process.send;
  const bound = new Promise((resolve) => {
    process.send = (message) => resolve(Number(message?.port));
  });

  const exit = await withConfigFileAsync(configFile, async () => {
    try {
      const finished = runDetachedLoginListener(payloadFile, fetchImpl);
      const port = await bound;
      writeFileSync(listenerStatePath(configFile), JSON.stringify({
        profile: 'default',
        api_base: 'https://api.notis.ai',
        pid: process.pid,
        port,
        authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=listener-state',
        expires_at: Math.floor(Date.now() / 1000) + 600,
      }));
      const callback = await httpGet(
        `http://127.0.0.1:${port}/callback?code=browser-code&state=${state}`,
      );
      assert.equal(callback.status, 302);
      return await finished;
    } finally {
      process.send = originalSend;
    }
  });

  assert.equal(exit, 0);
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].get('code'), 'browser-code');
  assert.equal(tokenCalls[0].get('code_verifier'), 'listener-verifier');
  assert.equal(tokenCalls[0].get('redirect_uri'), 'http://127.0.0.1:51789/callback'.replace('51789', String(await bound)));

  // The whole point of detaching: the credential is on disk without anyone
  // pasting a code back into a terminal.
  const saved = JSON.parse(readFileSync(configFile, 'utf-8'));
  assert.equal(saved.profiles.default.oauth_user_id, 'listener-user');
  // The verifier must not outlive the exchange it authorized.
  assert.equal(existsSync(payloadFile), false);
});

test('a detached post-exchange persistence failure revokes the issued grant', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-listener-persist-failure-'));
  const configFile = join(home, 'config.json');
  const payloadFile = join(home, 'payload.json');
  const state = 'persist-failure-state';
  // A directory at the config path lets listener sidecars work but makes the
  // final atomic config rename fail after the token endpoint has responded.
  mkdirSync(configFile);
  writeFileSync(payloadFile, JSON.stringify({
    profile: 'default',
    api_base: 'https://api.notis.ai',
    verifier: 'persist-failure-verifier',
    state,
    scopes: ['notis:read'],
    timeout_ms: 10_000,
    portal_origin: 'https://app.notis.ai',
    metadata: {
      issuer: 'https://mcp.notis.ai',
      resource: 'https://api.notis.ai/cli',
      clientId: 'notis_cli',
      tokenEndpoint: 'https://mcp.notis.ai/oauth/token',
      revocationEndpoint: 'https://mcp.notis.ai/oauth/revoke',
      apiBase: 'https://api.notis.ai',
    },
  }));
  const revoked = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/oauth/token')) {
      return new Response(JSON.stringify({
        access_token: makeJwt('unpersisted-detached-user'),
        refresh_token: 'unpersisted-detached-refresh',
        expires_in: 900,
      }));
    }
    if (String(url).endsWith('/oauth/revoke')) {
      revoked.push(new URLSearchParams(init.body).get('token'));
      return new Response('{}');
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  const originalSend = process.send;
  const bound = new Promise((resolve) => {
    process.send = (message) => resolve(Number(message?.port));
  });
  try {
    const exit = await withConfigFileAsync(configFile, async () => {
      const finished = runDetachedLoginListener(payloadFile, fetchImpl);
      const port = await bound;
      writeFileSync(listenerStatePath(configFile), JSON.stringify({
        profile: 'default',
        api_base: 'https://api.notis.ai',
        pid: process.pid,
        port,
        authorize_url: `https://mcp.notis.ai/oauth/authorize?state=${state}`,
        expires_at: Math.floor(Date.now() / 1000) + 600,
      }));
      const callback = await httpGet(
        `http://127.0.0.1:${port}/callback?code=browser-code&state=${state}`,
      );
      assert.equal(callback.status, 400);
      return finished;
    });
    assert.equal(exit, 1);
    assert.deepEqual(revoked, ['unpersisted-detached-refresh']);
  } finally {
    process.send = originalSend;
  }
});

test('detached persistence cannot cross an all-profile logout snapshot', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-listener-global-lock-'));
  const configFile = join(home, 'config.json');
  const payloadFile = join(home, 'payload.json');
  const profileName = 'new-detached-profile';
  const state = 'global-lock-state';
  writeFileSync(payloadFile, JSON.stringify({
    profile: profileName,
    api_base: 'https://api.notis.ai',
    verifier: 'global-lock-verifier',
    state,
    scopes: ['notis:read'],
    timeout_ms: 10_000,
    portal_origin: 'https://app.notis.ai',
    metadata: {
      issuer: 'https://mcp.notis.ai',
      resource: 'https://api.notis.ai/cli',
      clientId: 'notis_cli',
      tokenEndpoint: 'https://mcp.notis.ai/oauth/token',
      apiBase: 'https://api.notis.ai',
    },
  }));

  const originalSend = process.send;
  const bound = new Promise((resolve) => {
    process.send = (message) => resolve(Number(message?.port));
  });
  let exchangeStarted = false;

  await withConfigFileAsync(configFile, async () => {
    let globalLock = null;
    try {
      const finished = runDetachedLoginListener(payloadFile, async () => {
        exchangeStarted = true;
        return new Response(JSON.stringify({
          access_token: makeJwt('globally-serialized-user'),
          refresh_token: 'globally-serialized-refresh',
          expires_in: 900,
          scope: 'notis:read',
        }));
      });
      const port = await bound;
      const stateFile = listenerStatePath(configFile, profileName);
      writeFileSync(stateFile, JSON.stringify({
        profile: profileName,
        api_base: 'https://api.notis.ai',
        pid: process.pid,
        port,
        authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=global-lock-state',
        expires_at: Math.floor(Date.now() / 1000) + 600,
      }));

      // Stand in for the all-profile logout snapshot while it owns the global
      // mutation lock. The child must not exchange or mutate local state until
      // that snapshot is finished.
      globalLock = await acquireListenerGlobalLock();
      const callback = httpGet(
        `http://127.0.0.1:${port}/callback?code=browser-code&state=${state}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(exchangeStarted, false);
      assert.equal(getProfile(loadConfig(), profileName).oauth_access_token, undefined);
      assert.equal(existsSync(stateFile), true);

      releaseListenerGlobalLock(globalLock);
      globalLock = null;
      assert.equal((await callback).status, 302);
      assert.equal(await finished, 0);
      assert.equal(
        getProfile(loadConfig(), profileName).oauth_user_id,
        'globally-serialized-user',
      );
    } finally {
      releaseListenerGlobalLock(globalLock);
      process.send = originalSend;
    }
  });
});

test('a replacement child ignores its predecessor tombstone until publication', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-replacement-publication-'));
  const configFile = join(home, 'config.json');
  const payloadFile = join(home, 'payload.json');
  const identityToken = 'replacement-child-identity';
  const state = 'replacement-state';
  writeFileSync(payloadFile, JSON.stringify({
    profile: 'default',
    api_base: 'https://api.notis.ai',
    verifier: 'replacement-verifier',
    state,
    scopes: ['notis:read'],
    timeout_ms: 10_000,
    portal_origin: 'https://app.notis.ai',
    metadata: {
      issuer: 'https://mcp.notis.ai',
      resource: 'https://api.notis.ai/cli',
      clientId: 'notis_cli',
      tokenEndpoint: 'https://mcp.notis.ai/oauth/token',
      apiBase: 'https://api.notis.ai',
    },
  }));
  writeFileSync(listenerStatePath(configFile), JSON.stringify({
    profile: 'default',
    api_base: 'https://api.notis.ai',
    pid: 999_999,
    cancelled: true,
    expires_at: Math.floor(Date.now() / 1000) + 600,
  }));

  const originalSend = process.send;
  const bound = new Promise((resolve) => {
    process.send = (message) => resolve(Number(message?.port));
  });
  try {
    const finished = withConfigFileAsync(configFile, () => runDetachedLoginListener(
      payloadFile,
      async () => new Response(JSON.stringify({
        access_token: makeJwt('replacement-user'),
        refresh_token: 'replacement-refresh',
        expires_in: 900,
        scope: 'notis:read',
      })),
      identityToken,
    ));
    const port = await bound;
    await new Promise((resolve) => setTimeout(resolve, 250));
    writeFileSync(listenerStatePath(configFile), JSON.stringify({
      profile: 'default',
      api_base: 'https://api.notis.ai',
      pid: process.pid,
      identity_token: identityToken,
      expires_at: Math.floor(Date.now() / 1000) + 600,
    }));
    const callback = await httpGet(
      `http://127.0.0.1:${port}/callback?code=replacement-code&state=${state}`,
    );
    assert.equal(callback.status, 302);
    assert.equal(await finished, 0);
    assert.equal(
      JSON.parse(readFileSync(configFile, 'utf-8')).profiles.default.oauth_user_id,
      'replacement-user',
    );
  } finally {
    process.send = originalSend;
  }
});

test('a real detached listener signs the profile in without the user touching a code', async () => {
  // End to end over a real spawned process: the injected-spawn tests above prove
  // the routing, this proves the child actually starts, binds, and writes.
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-e2e-'));
  const configFile = join(home, 'config.json');
  const tokenBodies = [];

  const api = createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const origin = `http://${req.headers.host}`;
    const json = (body) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/oauth-protected-resource/cli') {
      return json({
        resource: `${origin}/cli`,
        authorization_servers: [origin],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      });
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return json({
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        revocation_endpoint: `${origin}/oauth/revoke`,
      });
    }
    if (url.pathname === '/oauth/token') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      return req.on('end', () => {
        tokenBodies.push(new URLSearchParams(Buffer.concat(chunks).toString('utf-8')));
        json({
          access_token: makeJwt('e2e-user'),
          refresh_token: 'refresh-token',
          expires_in: 900,
          scope: 'notis:read notis:write',
        });
      });
    }
    res.writeHead(404);
    return res.end();
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  const apiBase = `http://127.0.0.1:${api.address().port}`;

  try {
    const started = await withConfigFileAsync(configFile, () => loginWithOAuth(
      {
        agentMode: true,
        apiBase,
        profileName: 'default',
        config: normalizeConfig({}),
        config_file: configFile,
        hostEnvironment: {},
        hostPlatform: 'darwin',
      },
      {},
      null,
    ));

    assert.equal(started.agentAuthorization.hand_off, 'browser_callback');
    const authorizeUrl = new URL(started.agentAuthorization.authorize_url);
    const redirectUri = new URL(authorizeUrl.searchParams.get('redirect_uri'));
    assert.equal(redirectUri.hostname, '127.0.0.1');

    // Stand in for the browser the user is about to be sent to.
    redirectUri.searchParams.set('code', 'e2e-code');
    redirectUri.searchParams.set('state', authorizeUrl.searchParams.get('state'));
    const callback = await httpGet(redirectUri.toString());
    assert.equal(callback.status, 302);
    assert.match(callback.headers.location, /\/cli-connected$/);

    // The child owns the write, so the credential lands after this command has
    // already returned. That is the whole point, and it is what to wait for.
    let profile = null;
    for (let attempt = 0; attempt < 100 && !profile?.oauth_user_id; attempt += 1) {
      try {
        profile = JSON.parse(readFileSync(configFile, 'utf-8')).profiles?.default;
      } catch { profile = null; }
      if (!profile?.oauth_user_id) await new Promise((r) => { setTimeout(r, 50); });
    }

    assert.equal(profile?.oauth_user_id, 'e2e-user');
    assert.equal(tokenBodies.length, 1);
    assert.equal(tokenBodies[0].get('code'), 'e2e-code');
    assert.equal(
      createHash('sha256').update(tokenBodies[0].get('code_verifier'), 'ascii').digest('base64url'),
      authorizeUrl.searchParams.get('code_challenge'),
    );
  } finally {
    await new Promise((resolve) => api.close(resolve));
  }
});

test('an abandoned detached listener gives up instead of waiting forever', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-abandon-'));
  const payloadFile = join(home, 'payload.json');
  writeFileSync(payloadFile, JSON.stringify({
    profile: 'default',
    api_base: 'https://api.notis.ai',
    verifier: 'abandoned-verifier',
    state: 'abandoned-state',
    scopes: ['notis:read'],
    timeout_ms: 30,
    portal_origin: 'https://app.notis.ai',
    metadata: { clientId: 'notis_cli', tokenEndpoint: 'https://mcp.notis.ai/oauth/token' },
  }));

  const exit = await withConfigFileAsync(
    join(home, 'config.json'),
    () => runDetachedLoginListener(payloadFile, async () => {
      throw new Error('an abandoned login must never reach the token endpoint');
    }),
  );

  assert.equal(exit, 1);
});

test('an unverifiable listener is cancelled durably and cannot persist its callback', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-unverified-cancel-'));
  const configFile = join(home, 'config.json');
  const payloadFile = join(home, 'payload.json');
  const state = 'cancelled-listener-state';
  writeFileSync(payloadFile, JSON.stringify({
    profile: 'default',
    api_base: 'https://api.notis.ai',
    verifier: 'cancelled-verifier',
    state,
    scopes: ['notis:read'],
    timeout_ms: 10_000,
    portal_origin: 'https://app.notis.ai',
    metadata: {
      issuer: 'https://mcp.notis.ai',
      resource: 'https://api.notis.ai/cli',
      clientId: 'notis_cli',
      tokenEndpoint: 'https://mcp.notis.ai/oauth/token',
      apiBase: 'https://api.notis.ai',
    },
  }));

  const originalSend = process.send;
  const bound = new Promise((resolve) => {
    process.send = (message) => resolve(Number(message?.port));
  });
  try {
    const exit = await withConfigFileAsync(configFile, async () => {
      const finished = runDetachedLoginListener(payloadFile, async () => new Response(JSON.stringify({
        access_token: makeJwt('must-not-persist'),
        refresh_token: 'must-not-persist',
        expires_in: 900,
      })));
      const port = await bound;
      writeFileSync(listenerStatePath(configFile), JSON.stringify({
        profile: 'default',
        api_base: 'https://api.notis.ai',
        // The current test process is alive, but its command line is not the
        // listener entrypoint, which exercises the unverifiable-PID path.
        pid: process.pid,
        port,
        authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=cancelled',
        expires_at: Math.floor(Date.now() / 1000) + 600,
      }));
      stopPendingListener({ profileName: 'default', apiBase: 'https://api.notis.ai' });
      assert.equal(JSON.parse(readFileSync(listenerStatePath(configFile), 'utf-8')).cancelled, true);
      await httpGet(`http://127.0.0.1:${port}/callback?code=late-code&state=${state}`);
      return finished;
    });
    assert.equal(exit, 1);
    const stored = existsSync(configFile)
      ? JSON.parse(readFileSync(configFile, 'utf-8'))
      : { profiles: {} };
    assert.equal(stored.profiles?.default?.oauth_access_token, undefined);
  } finally {
    process.send = originalSend;
  }
});

test('a cancellation that wins during exchange revokes the discarded OAuth grant', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-cancel-during-exchange-'));
  const configFile = join(home, 'config.json');
  const payloadFile = join(home, 'payload.json');
  const state = 'exchange-race-state';
  writeFileSync(payloadFile, JSON.stringify({
    profile: 'default',
    api_base: 'https://api.notis.ai',
    verifier: 'exchange-race-verifier',
    state,
    scopes: ['notis:read'],
    timeout_ms: 10_000,
    portal_origin: 'https://app.notis.ai',
    metadata: {
      issuer: 'https://mcp.notis.ai',
      resource: 'https://api.notis.ai/cli',
      clientId: 'notis_cli',
      tokenEndpoint: 'https://mcp.notis.ai/oauth/token',
      revocationEndpoint: 'https://mcp.notis.ai/oauth/revoke',
      apiBase: 'https://api.notis.ai',
    },
  }));

  let exchangeStartedResolve;
  const exchangeStarted = new Promise((resolve) => { exchangeStartedResolve = resolve; });
  let releaseExchange;
  const exchangeRelease = new Promise((resolve) => { releaseExchange = resolve; });
  const revoked = [];
  const ordering = [];
  const replacementChild = spawnFakeListener();
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/oauth/token')) {
      exchangeStartedResolve();
      await exchangeRelease;
      return new Response(JSON.stringify({
        access_token: makeJwt('discarded-user'),
        refresh_token: 'discarded-refresh-token',
        expires_in: 900,
      }));
    }
    if (String(url).endsWith('/oauth/revoke')) {
      revoked.push(new URLSearchParams(init.body).get('token'));
      ordering.push('old-revoked');
      return new Response('{}');
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const originalSend = process.send;
  const bound = new Promise((resolve) => {
    process.send = (message) => resolve(Number(message?.port));
  });
  try {
    const { exit, replacement } = await withConfigFileAsync(configFile, async () => {
      const finished = runDetachedLoginListener(payloadFile, fetchImpl);
      const port = await bound;
      writeFileSync(listenerStatePath(configFile), JSON.stringify({
        profile: 'default',
        api_base: 'https://api.notis.ai',
        pid: process.pid,
        port,
        authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=exchange-race',
        expires_at: Math.floor(Date.now() / 1000) + 600,
      }));
      const callback = httpGet(
        `http://127.0.0.1:${port}/callback?code=exchange-code&state=${state}`,
      );
      await exchangeStarted;
      stopPendingListener({ profileName: 'default', apiBase: 'https://api.notis.ai' });
      let replacementSpawned = false;
      const replacementLogin = loginWithOAuth(
        loginRuntime({ agentMode: true, config_file: configFile }),
        {},
        null,
        cliMetadataFetch(),
        undefined,
        async () => {
          replacementSpawned = true;
          ordering.push('replacement-published');
          return {
            pid: replacementChild.pid,
            port: 51993,
            redirectUri: 'http://127.0.0.1:51993/callback',
            identityToken: replacementChild.listenerIdentity,
            scriptPath: replacementChild.listenerScript,
          };
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(replacementSpawned, false, 'a successor must wait for old-grant compensation');
      releaseExchange();
      await callback;
      return { exit: await finished, replacement: await replacementLogin };
    });
    assert.equal(exit, 1);
    assert.deepEqual(revoked, ['discarded-refresh-token']);
    assert.equal(replacement.agentAuthorization.hand_off, 'browser_callback');
    assert.deepEqual(ordering, ['old-revoked', 'replacement-published']);
  } finally {
    process.send = originalSend;
    try { process.kill(replacementChild.pid); } catch { /* already stopped */ }
  }
});

test('a post-handshake authorization error terminates the unpublished listener', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-post-handshake-')), 'config.json');
  const fake = spawnFakeListener();
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api.notis.ai/cli',
        authorization_servers: ['https://mcp.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'not a valid URL',
      token_endpoint: 'https://mcp.notis.ai/oauth/token',
      revocation_endpoint: 'https://mcp.notis.ai/oauth/revoke',
    }));
  };

  try {
    await assert.rejects(() => withConfigFileAsync(configFile, () => loginWithOAuth(
      loginRuntime({ agentMode: true, config_file: configFile }),
      {},
      null,
      fetchImpl,
      undefined,
      async () => ({
        pid: fake.pid,
        port: 51888,
        redirectUri: 'http://127.0.0.1:51888/callback',
        identityToken: fake.listenerIdentity,
        scriptPath: fake.listenerScript,
      }),
    )));
    for (let attempt = 0; attempt < 50 && processIsAlive(fake.pid); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(processIsAlive(fake.pid), false);
    assert.equal(existsSync(listenerStatePath(configFile)), false);
  } finally {
    try { process.kill(fake.pid); } catch { /* already stopped */ }
  }
});

test('signing out ends an authorization that is still in flight', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-logout-listener-'));
  const configFile = join(home, 'config.json');
  // A real child so the kill is real: it waits on a callback that never comes.
  const spawned = spawnFakeListener();
  const isAlive = () => processIsAlive(spawned.pid);

  try {
    await withConfigFileAsync(configFile, async () => {
      writeFileSync(
        `${configFile}.login-listener.${createHash('sha256').update('default').digest('hex').slice(0, 16)}`,
        JSON.stringify({
          profile: 'default',
          // A different endpoint than the logout runtime, which must not shield
          // the listener from being stopped.
          api_base: 'https://api-beta.notis.ai',
          pid: spawned.pid,
          identity_token: spawned.listenerIdentity,
          listener_script: spawned.listenerScript,
          port: 51999,
          authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=abandoned',
          expires_at: Math.floor(Date.now() / 1000) + 600,
        }),
      );
      assert.equal(isAlive(), true);
      await logoutOAuth(
        { profileName: 'default', apiBase: 'https://api.notis.ai', config: normalizeConfig({}) },
        {},
        async () => new Response('{}'),
      );
    });

    for (let attempt = 0; attempt < 50 && isAlive(); attempt += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 20); });
    }
    assert.equal(isAlive(), false, 'logout must stop the listener that would sign the profile back in');
  } finally {
    try { process.kill(spawned.pid); } catch { /* already stopped */ }
  }
});

test('logout cancels an unpersisted named-profile listener without creating the profile', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-logout-pending-profile-'));
  const configFile = join(home, 'config.json');
  const profileName = 'pending-work';
  const spawned = spawnFakeListener();
  const logoutSpec = authCommandSpecs.find((spec) => spec.command_path.join(' ') === 'logout');
  assert.equal(logoutSpec.allow_unknown_profile, true);

  writeFileSync(listenerStatePath(configFile, profileName), JSON.stringify({
    profile: profileName,
    api_base: 'https://api.notis.ai',
    pid: spawned.pid,
    identity_token: spawned.listenerIdentity,
    listener_script: spawned.listenerScript,
    port: 51998,
    authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=pending-profile',
    expires_at: Math.floor(Date.now() / 1000) + 600,
  }));
  writeFileSync(pendingAuthorizationPath(configFile, profileName), JSON.stringify({
    profile: profileName,
    verifier: 'pending-verifier',
    redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
    expires_at: Math.floor(Date.now() / 1000) + 600,
  }));

  try {
    await withConfigFileAsync(configFile, () => logoutOAuth(
      { profileName, apiBase: 'https://api.notis.ai', config: normalizeConfig({}) },
      {},
      async () => new Response('{}'),
    ));
    for (let attempt = 0; attempt < 50 && processIsAlive(spawned.pid); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(processIsAlive(spawned.pid), false);
    assert.equal(existsSync(listenerStatePath(configFile, profileName)), false);
    assert.equal(existsSync(pendingAuthorizationPath(configFile, profileName)), false);
    assert.equal(Object.hasOwn(loadConfig().profiles, profileName), false);
  } finally {
    try { process.kill(spawned.pid); } catch { /* already stopped */ }
  }
});

test('logout does not report an arbitrary missing profile as cleared', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-logout-missing-')), 'config.json');
  const result = await withConfigFileAsync(configFile, () => logoutOAuth(
    {
      profileName: 'definitely-missing',
      apiBase: 'https://api.notis.ai',
      config: normalizeConfig({}),
    },
    {},
    async () => new Response('{}'),
  ));
  assert.deepEqual(result.profiles, []);
  assert.equal(Object.hasOwn(loadConfig().profiles, 'definitely-missing'), false);
});

test('logout does not report a stored profile with no OAuth state as disconnected', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-logout-empty-profile-')), 'config.json');
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'local-label',
    profiles: {
      'local-label': { label: 'Local label', api_base: 'https://api.notis.ai' },
    },
  }));
  const one = await withConfigFileAsync(configFile, () => logoutOAuth(
    {
      profileName: 'local-label',
      apiBase: 'https://api.notis.ai',
      config: normalizeConfig({}),
    },
    {},
    async () => new Response('{}'),
  ));
  const all = await withConfigFileAsync(configFile, () => logoutOAuth(
    {
      profileName: 'local-label',
      apiBase: 'https://api.notis.ai',
      config: normalizeConfig({}),
    },
    { allProfiles: true },
    async () => new Response('{}'),
  ));
  assert.deepEqual(one.profiles, []);
  assert.deepEqual(all.profiles, []);
});

// CLI-034: a logout forgets what it learned from the account (its channel pin
// and a live API address) and keeps what someone chose (a custom or loopback
// address, dev fields, the label).
test('logout drops the channel pin and live API address but keeps chosen ones', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-logout-route-')), 'config.json');
  const grant = (apiBase) => ({
    api_base: apiBase,
    release_channel: 'nightly',
    oauth_access_token: makeJwt('route-user'),
    oauth_access_expires_at: future,
    oauth_user_id: 'route-user',
  });
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'nightly',
    profiles: {
      nightly: { ...grant('https://api-nightly.notis.ai'), label: 'Nightly' },
      beta: { ...grant('https://api-beta.notis.ai'), beta: true },
      stable: grant('https://api.notis.ai'),
      custom: grant('https://notis.example.com'),
      loopback: { ...grant('http://localhost:8123'), dev_workspace_root: '/tmp/worktree' },
      // No grant to sign out: the logout leaves its route alone.
      pinnedOnly: { api_base: 'https://api-nightly.notis.ai', release_channel: 'nightly' },
      // A worktree credential still holds the account: it keeps its route.
      worktree: { ...grant('https://api-nightly.notis.ai'), dev_access_token: 'dev-token' },
    },
  }));
  await withConfigFileAsync(configFile, () => logoutOAuth(
    { profileName: 'nightly', apiBase: 'https://api-nightly.notis.ai', config: normalizeConfig({}) },
    { allProfiles: true },
    async () => new Response('{}'),
  ));
  const stored = JSON.parse(readFileSync(configFile, 'utf-8')).profiles;
  for (const name of ['nightly', 'beta', 'stable', 'loopback']) {
    assert.equal(stored[name].release_channel, undefined, name);
    assert.equal(stored[name].oauth_access_token, undefined, name);
  }
  assert.equal(stored.custom.release_channel, 'nightly');
  assert.equal(stored.custom.oauth_access_token, undefined);
  assert.equal(stored.pinnedOnly.api_base, 'https://api-nightly.notis.ai');
  assert.equal(stored.pinnedOnly.release_channel, 'nightly');
  assert.equal(stored.worktree.api_base, 'https://api-nightly.notis.ai');
  assert.equal(stored.worktree.release_channel, 'nightly');
  assert.equal(stored.worktree.dev_access_token, 'dev-token');
  assert.equal(stored.nightly.api_base, undefined);
  assert.equal(stored.nightly.label, 'Nightly');
  assert.equal(stored.beta.api_base, undefined);
  assert.equal(stored.stable.api_base, undefined);
  assert.equal(stored.custom.api_base, 'https://notis.example.com');
  assert.equal(stored.loopback.api_base, 'http://localhost:8123');
  assert.equal(stored.loopback.dev_workspace_root, '/tmp/worktree');
});

test('a single-profile logout forgets only that profile\'s route (CLI-034)', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-logout-route-one-')), 'config.json');
  const grant = (userId) => ({
    api_base: 'https://api-nightly.notis.ai',
    release_channel: 'nightly',
    oauth_access_token: makeJwt(userId),
    oauth_access_expires_at: future,
    oauth_user_id: userId,
  });
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: { default: grant('route-one'), other: grant('route-two') },
  }));
  await withConfigFileAsync(configFile, () => logoutOAuth(
    { profileName: 'default', apiBase: 'https://api-nightly.notis.ai', config: normalizeConfig({}) },
    {},
    async () => new Response('{}'),
  ));
  const stored = JSON.parse(readFileSync(configFile, 'utf-8')).profiles;
  assert.equal(stored.default.api_base, undefined);
  assert.equal(stored.default.release_channel, undefined);
  assert.equal(stored.default.oauth_access_token, undefined);
  assert.equal(stored.other.api_base, 'https://api-nightly.notis.ai');
  assert.equal(stored.other.release_channel, 'nightly');
});

test('logout revokes an access-only OAuth profile before clearing it locally', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-logout-access-only-')), 'config.json');
  const accessToken = makeJwt('access-only-user');
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'access-only',
    profiles: {
      'access-only': {
        api_base: 'https://api.notis.ai',
        oauth_access_token: accessToken,
        oauth_access_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: 'https://mcp.notis.ai',
        oauth_api_base: 'https://api.notis.ai',
        oauth_resource: 'https://api.notis.ai/cli',
        oauth_user_id: 'access-only-user',
      },
    },
  }));
  const revoked = [];
  const result = await withConfigFileAsync(configFile, () => logoutOAuth(
    {
      profileName: 'access-only',
      apiBase: 'https://api.notis.ai',
      credentialKind: 'oauth',
      config: normalizeConfig({}),
    },
    {},
    async (url, init) => {
      assert.equal(String(url), 'https://mcp.notis.ai/oauth/revoke');
      revoked.push(new URLSearchParams(init.body).get('token'));
      return new Response('{}');
    },
  ));
  assert.deepEqual(result.profiles, ['access-only']);
  assert.deepEqual(revoked, [accessToken]);
  const stored = JSON.parse(readFileSync(configFile, 'utf-8'));
  assert.equal(stored.profiles['access-only'].oauth_access_token, undefined);
});

test('--all-profiles also cancels pending listeners that have no stored profile yet', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-logout-all-pending-'));
  const configFile = join(home, 'config.json');
  const profileName = 'pending-all';
  const spawned = spawnFakeListener();
  writeFileSync(listenerStatePath(configFile, profileName), JSON.stringify({
    profile: profileName,
    api_base: 'https://api.notis.ai',
    pid: spawned.pid,
    identity_token: spawned.listenerIdentity,
    listener_script: spawned.listenerScript,
    port: 51997,
    authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=pending-all',
    expires_at: Math.floor(Date.now() / 1000) + 600,
  }));

  try {
    await withConfigFileAsync(configFile, () => logoutOAuth(
      { profileName: 'default', apiBase: 'https://api.notis.ai', config: normalizeConfig({}) },
      { allProfiles: true },
      async () => new Response('{}'),
    ));
    for (let attempt = 0; attempt < 50 && processIsAlive(spawned.pid); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(processIsAlive(spawned.pid), false);
    assert.equal(existsSync(listenerStatePath(configFile, profileName)), false);
    assert.equal(Object.hasOwn(loadConfig().profiles, profileName), false);
  } finally {
    try { process.kill(spawned.pid); } catch { /* already stopped */ }
  }
});

test('--all-profiles waits for a new named listener publication before enumerating', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-logout-all-race-'));
  const configFile = join(home, 'config.json');
  const profileName = 'new-during-logout';
  const fake = spawnFakeListener();
  let spawnStartedResolve;
  const spawnStarted = new Promise((resolve) => { spawnStartedResolve = resolve; });
  let releaseSpawn;
  const spawnRelease = new Promise((resolve) => { releaseSpawn = resolve; });

  try {
    await withConfigFileAsync(configFile, async () => {
      const login = loginWithOAuth(
        loginRuntime({
          agentMode: true,
          profileName,
          config_file: configFile,
        }),
        {},
        null,
        cliMetadataFetch(),
        undefined,
        async () => {
          spawnStartedResolve();
          await spawnRelease;
          return {
            pid: fake.pid,
            port: 51996,
            redirectUri: 'http://127.0.0.1:51996/callback',
            identityToken: fake.listenerIdentity,
            scriptPath: fake.listenerScript,
          };
        },
      );
      await spawnStarted;
      let logoutFinished = false;
      const logout = logoutOAuth(
        { profileName: 'default', apiBase: 'https://api.notis.ai', config: normalizeConfig({}) },
        { allProfiles: true },
        async () => new Response('{}'),
      ).then((result) => {
        logoutFinished = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(logoutFinished, false, 'all-profile logout must wait on publication');
      releaseSpawn();
      await login;
      const result = await logout;
      assert.ok(result.profiles.includes(profileName));
    });

    for (let attempt = 0; attempt < 50 && processIsAlive(fake.pid); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(processIsAlive(fake.pid), false);
    assert.equal(existsSync(listenerStatePath(configFile, profileName)), false);
  } finally {
    releaseSpawn?.();
    try { process.kill(fake.pid); } catch { /* already stopped */ }
  }
});

test('a foreground authorization already in flight is cancelled by all-profile logout', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-logout-all-foreground-race-'));
  const configFile = join(home, 'config.json');
  const storedProfile = (userId, refreshToken) => ({
    api_base: 'https://api.notis.ai',
    oauth_access_token: makeJwt(userId),
    oauth_refresh_token: refreshToken,
    oauth_access_expires_at: future,
    oauth_refresh_expires_at: future,
    oauth_client_id: 'notis_cli',
    oauth_issuer: 'https://mcp.notis.ai',
    oauth_api_base: 'https://api.notis.ai',
    oauth_resource: 'https://api.notis.ai/cli',
    oauth_scopes: ['notis:read'],
    oauth_user_id: userId,
  });
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'first',
    profiles: {
      first: storedProfile('first-user', 'first-refresh'),
      second: storedProfile('second-user', 'second-refresh'),
    },
  }));

  await withConfigFileAsync(configFile, async () => {
    let callbackWaitStartedResolve;
    const callbackWaitStarted = new Promise((resolve) => {
      callbackWaitStartedResolve = resolve;
    });
    let releaseCallback;
    const callbackRelease = new Promise((resolve) => { releaseCallback = resolve; });
    let tokenRequests = 0;
    const login = loginWithOAuth(
      loginRuntime({ profileName: 'first', config_file: configFile }),
      { mode: 'browser', browser: false },
      null,
      async (url, init) => {
        if (String(url).endsWith('/oauth/token')) tokenRequests += 1;
        return cliMetadataFetch({ withToken: true })(url, init);
      },
      async () => ({
        redirectUri: 'http://127.0.0.1:51995/callback',
        waitForCode: async () => {
          callbackWaitStartedResolve();
          await callbackRelease;
          return 'foreground-code';
        },
        complete() {},
        fail() {},
        close: async () => {},
      }),
    );
    await callbackWaitStarted;
    assert.equal(existsSync(pendingAuthorizationPath(configFile, 'first')), true);
    const logout = logoutOAuth(
      {
        profileName: 'first',
        apiBase: 'https://api.notis.ai',
        credentialKind: 'oauth',
        config: normalizeConfig({}),
      },
      { allProfiles: true },
      async () => new Response('{}'),
    );
    await logout;
    releaseCallback();
    await assert.rejects(login, (error) => error?.code === 'oauth_listener_cancelled');
    assert.equal(tokenRequests, 0, 'logout must cancel before an OAuth grant is minted');
    assert.equal(loadConfig().profiles.first.oauth_access_token, undefined);
    assert.equal(loadConfig().profiles.second.oauth_access_token, undefined);
  });
});

test('a foreground post-exchange persistence failure revokes the issued grant', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-foreground-persist-failure-'));
  const configFile = join(home, 'config.json');
  const revoked = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return cliMetadataFetch()(url, init);
    }
    if (String(url).includes('/.well-known/oauth-authorization-server')) {
      return cliMetadataFetch()(url, init);
    }
    if (String(url).endsWith('/oauth/token')) {
      return new Response(JSON.stringify({
        access_token: makeJwt('unpersisted-foreground-user'),
        refresh_token: 'unpersisted-foreground-refresh',
        expires_in: 900,
      }));
    }
    if (String(url).endsWith('/oauth/revoke')) {
      revoked.push(new URLSearchParams(init.body).get('token'));
      return new Response('{}');
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  await withConfigFileAsync(configFile, async () => {
    await assert.rejects(
      loginWithOAuth(
        loginRuntime({ config_file: configFile }),
        { mode: 'browser', browser: false },
        null,
        fetchImpl,
        async () => ({
          redirectUri: 'http://127.0.0.1:51994/callback',
          waitForCode: async () => {
            mkdirSync(configFile);
            return 'foreground-code';
          },
          complete() {},
          fail() {},
          close: async () => {},
        }),
      ),
      (error) => error?.code !== 'oauth_listener_cancelled',
    );
  });
  assert.deepEqual(revoked, ['unpersisted-foreground-refresh']);
});

test('--all-profiles clears an unpersisted code-only authorization', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-logout-all-code-'));
  const configFile = join(home, 'config.json');
  const profileName = 'pending-code-only';
  writeFileSync(pendingAuthorizationPath(configFile, profileName), JSON.stringify({
    profile: profileName,
    verifier: 'pending-verifier',
    redirect_uri: 'https://app.notis.ai/cli-setup/code/bootstrap',
    expires_at: Math.floor(Date.now() / 1000) + 600,
  }));

  await withConfigFileAsync(configFile, () => logoutOAuth(
    { profileName: 'default', apiBase: 'https://api.notis.ai', config: normalizeConfig({}) },
    { allProfiles: true },
    async () => new Response('{}'),
  ));
  assert.equal(existsSync(pendingAuthorizationPath(configFile, profileName)), false);
  assert.equal(Object.hasOwn(loadConfig().profiles, profileName), false);
});

test('single-profile logout waits for code publication and clears the parked verifier', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-logout-code-race-'));
  const configFile = join(home, 'config.json');
  const profileName = 'pending-code-race';
  let spawnStartedResolve;
  const spawnStarted = new Promise((resolve) => { spawnStartedResolve = resolve; });
  let releaseSpawn;
  const spawnRelease = new Promise((resolve) => { releaseSpawn = resolve; });

  await withConfigFileAsync(configFile, async () => {
    const runtime = loginRuntime({
      agentMode: true,
      profileName,
      config_file: configFile,
    });
    const login = loginWithOAuth(
      runtime,
      {},
      null,
      cliMetadataFetch(),
      undefined,
      async () => {
        spawnStartedResolve();
        await spawnRelease;
        return null;
      },
    );
    await spawnStarted;

    let logoutFinished = false;
    const logout = logoutOAuth(
      { profileName, apiBase: 'https://api.notis.ai', config: normalizeConfig({}) },
      {},
      async () => new Response('{}'),
    ).then((result) => {
      logoutFinished = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(logoutFinished, false, 'logout must wait for code publication');

    releaseSpawn();
    const loginResult = await login;
    assert.equal(loginResult.agentAuthorization.hand_off, 'code');
    assert.equal(existsSync(pendingAuthorizationPath(configFile, profileName)), true);
    await logout;
    assert.equal(existsSync(pendingAuthorizationPath(configFile, profileName)), false);
    await assert.rejects(
      loginWithOAuth(runtime, { code: 'code-from-cleared-browser' }, null, async () => {
        throw new Error('a cleared authorization must fail before exchange');
      }),
      (error) => error?.code === 'oauth_pending_login_missing',
    );
  });
});

test('logout waits for an in-flight refresh, revokes the rotated grant, and clears it', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-oauth-logout-refresh-race-'));
  const configFile = join(home, 'config.json');
  const expiredAccessToken = makeJwt('oauth-user', 1);
  const rotatedAccessToken = makeJwt('oauth-user');
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: 'https://api.notis.ai',
        oauth_access_token: expiredAccessToken,
        oauth_refresh_token: 'old-refresh-token',
        oauth_access_expires_at: 1,
        oauth_refresh_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: 'https://mcp.notis.ai',
        oauth_api_base: 'https://api.notis.ai',
        oauth_resource: 'https://api.notis.ai/cli',
        oauth_scopes: ['notis:read'],
        oauth_user_id: 'oauth-user',
      },
    },
  }));
  let refreshStartedResolve;
  const refreshStarted = new Promise((resolve) => { refreshStartedResolve = resolve; });
  let releaseRefresh;
  const refreshRelease = new Promise((resolve) => { releaseRefresh = resolve; });

  await withConfigFileAsync(configFile, async () => {
    const runtime = {
      apiBase: 'https://api.notis.ai',
      profileName: 'default',
      credentialKind: 'oauth',
      oauthAccessToken: expiredAccessToken,
    };
    const refresh = refreshOAuthCredential(runtime, async () => {
      refreshStartedResolve();
      await refreshRelease;
      return new Response(JSON.stringify({
        access_token: rotatedAccessToken,
        refresh_token: 'rotated-refresh-token',
        expires_in: 3600,
        refresh_expires_in: 7200,
        scope: 'notis:read',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    await refreshStarted;

    let revokedToken;
    let logoutFinished = false;
    const logout = logoutOAuth(runtime, {}, async (_url, init) => {
      revokedToken = init.body.get('token');
      return new Response('{}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }).then((result) => {
      logoutFinished = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(logoutFinished, false, 'logout must wait for refresh persistence');
    assert.equal(revokedToken, undefined, 'logout must not revoke the stale pre-refresh grant');

    releaseRefresh();
    assert.equal(await refresh, true);
    await logout;
    assert.equal(revokedToken, 'rotated-refresh-token');
    const stored = loadConfig().profiles.default;
    assert.equal(stored.oauth_access_token, undefined);
    assert.equal(stored.oauth_refresh_token, undefined);
  });
});

test('a completed in-process login stops the listener a non-blocking run left behind', async () => {
  // Deleting the record alone strands a live child: nothing can find it again,
  // so opening its old URL would sign the profile back in after a logout.
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-supersede-')), 'config.json');
  const fake = spawnFakeListener();
  const stateFile = `${configFile}.login-listener.${createHash('sha256').update('default').digest('hex').slice(0, 16)}`;

  await withConfigFileAsync(configFile, async () => {
    writeFileSync(stateFile, JSON.stringify({
      profile: 'default',
      api_base: 'https://api.notis.ai',
      pid: fake.pid,
      identity_token: fake.listenerIdentity,
      listener_script: fake.listenerScript,
      port: 51991,
      authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=stale',
      expires_at: Math.floor(Date.now() / 1000) + 600,
    }));
    assert.equal(processIsAlive(fake.pid), true);

    await loginWithOAuth(
      loginRuntime({ outputMode: 'table', config_file: configFile }),
      { browser: false, timeoutMs: 5_000 },
      null,
      cliMetadataFetch({ withToken: true }),
      async () => ({
        redirectUri: 'http://127.0.0.1:51992/callback',
        waitForCode: async () => 'interactive-code',
        complete() {},
        fail() {},
        close: async () => {},
      }),
    );
  });

  for (let attempt = 0; attempt < 50 && processIsAlive(fake.pid); attempt += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
  assert.equal(processIsAlive(fake.pid), false, 'the superseded listener must be stopped, not just forgotten');
  assert.equal(existsSync(stateFile), false);
  const saved = JSON.parse(readFileSync(configFile, 'utf-8')).profiles.default;
  assert.equal(saved.oauth_user_id, 'detached-demo-user', 'the in-process login must really have completed');
});

test('a listener authorizing different scopes is replaced instead of reused', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-scopes-')), 'config.json');
  const fake = spawnFakeListener();
  const spawned = [];
  const spawnListener = async (runtime, payload) => {
    spawned.push(payload.scopes);
    return {
      pid: fake.pid,
      port: 51993,
      redirectUri: 'http://127.0.0.1:51993/callback',
      identityToken: fake.listenerIdentity,
      scriptPath: fake.listenerScript,
    };
  };

  const { first, second } = await withConfigFileAsync(configFile, async () => {
    const one = await loginWithOAuth(
      loginRuntime({ agentMode: true, config_file: configFile }),
      {}, null, cliMetadataFetch(), undefined, spawnListener,
    );
    const two = await loginWithOAuth(
      loginRuntime({ agentMode: true, config_file: configFile }),
      { scope: ['notis:read'] }, null, cliMetadataFetch(), undefined, spawnListener,
    );
    return { first: one, second: two };
  });

  assert.equal(spawned.length, 2, 'a narrower --scope must not reuse the earlier authorization');
  assert.deepEqual(spawned[1], ['notis:read']);
  assert.notEqual(second.agentAuthorization.authorize_url, first.agentAuthorization.authorize_url);
  assert.equal(
    new URL(second.agentAuthorization.authorize_url).searchParams.get('scope'),
    'notis:read',
  );
  try { process.kill(fake.pid); } catch { /* already stopped */ }
});

test('a recycled pid is not mistaken for a live listener', async () => {
  // This process is alive and is not a listener, which is exactly the shape a
  // reused pid has after a reboot leaves the record behind.
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-recycled-')), 'config.json');
  const stateFile = `${configFile}.login-listener.${createHash('sha256').update('default').digest('hex').slice(0, 16)}`;
  let spawns = 0;

  const result = await withConfigFileAsync(configFile, async () => {
    writeFileSync(stateFile, JSON.stringify({
      profile: 'default',
      api_base: 'https://api.notis.ai',
      pid: process.pid,
      port: 51994,
      authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=recycled',
      expires_at: Math.floor(Date.now() / 1000) + 600,
    }));
    return loginWithOAuth(
      loginRuntime({ agentMode: true, config_file: configFile }),
      {}, null, cliMetadataFetch(), undefined,
      async () => {
        spawns += 1;
        return { pid: 999_999, port: 51995, redirectUri: 'http://127.0.0.1:51995/callback' };
      },
    );
  });

  assert.equal(spawns, 1, 'a stale record on a recycled pid must not be handed back as live');
  assert.match(result.agentAuthorization.authorize_url, /51995/);
});

test('an explicit --timeout-seconds governs the detached listener', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-timeout-')), 'config.json');
  let handed = null;
  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    { timeoutSeconds: 90 },
    null,
    cliMetadataFetch(),
    undefined,
    async (runtime, payload) => {
      handed = payload.timeoutMs;
      return { pid: 999_998, port: 51996, redirectUri: 'http://127.0.0.1:51996/callback' };
    },
  ));

  assert.equal(handed, 90_000, 'the documented flag must reach the detached listener');
  assert.equal(result.agentAuthorization.expires_in, 90);
});

test('an explicit --timeout-seconds governs the parked code handoff', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-code-timeout-')), 'config.json');
  const startedAt = Math.floor(Date.now() / 1000);
  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({ outputMode: 'json', config_file: configFile }),
    { mode: 'code', timeoutSeconds: 90 },
    null,
    cliMetadataFetch(),
  ));
  const pending = JSON.parse(readFileSync(pendingAuthorizationPath(configFile), 'utf-8'));
  assert.equal(result.agentAuthorization.expires_in, 90);
  assert.ok(pending.expires_at >= startedAt + 89);
  assert.ok(pending.expires_at <= startedAt + 91);
});

test('a changed explicit timeout replaces a parked code authorization', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-code-timeout-retry-')), 'config.json');
  const { first, second } = await withConfigFileAsync(configFile, async () => ({
    first: await loginWithOAuth(
      loginRuntime({ outputMode: 'json', config_file: configFile }),
      { mode: 'code' },
      null,
      cliMetadataFetch(),
    ),
    second: await loginWithOAuth(
      loginRuntime({ outputMode: 'json', config_file: configFile }),
      { mode: 'code', timeoutSeconds: 30 },
      null,
      cliMetadataFetch(),
    ),
  }));
  assert.notEqual(second.agentAuthorization.authorize_url, first.agentAuthorization.authorize_url);
  assert.equal(second.agentAuthorization.expires_in, 30);
});

test('a changed explicit timeout replaces a detached listener authorization', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-listener-timeout-retry-')), 'config.json');
  const listeners = [spawnFakeListener(), spawnFakeListener()];
  let spawns = 0;
  const spawnListener = async () => {
    const child = listeners[spawns];
    const port = 51980 + spawns;
    spawns += 1;
    return {
      pid: child.pid,
      port,
      redirectUri: `http://127.0.0.1:${port}/callback`,
      identityToken: child.listenerIdentity,
      scriptPath: child.listenerScript,
    };
  };
  try {
    const { first, second } = await withConfigFileAsync(configFile, async () => ({
      first: await loginWithOAuth(
        loginRuntime({ agentMode: true, config_file: configFile }),
        {}, null, cliMetadataFetch(), undefined, spawnListener,
      ),
      second: await loginWithOAuth(
        loginRuntime({ agentMode: true, config_file: configFile }),
        { timeoutSeconds: 30 }, null, cliMetadataFetch(), undefined, spawnListener,
      ),
    }));
    assert.equal(spawns, 2);
    assert.notEqual(second.agentAuthorization.authorize_url, first.agentAuthorization.authorize_url);
    assert.equal(second.agentAuthorization.expires_in, 30);
  } finally {
    for (const child of listeners) {
      try { process.kill(child.pid); } catch { /* already stopped */ }
    }
  }
});

test('a timed-out listener does not delete a newer listener record', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-owner-')), 'config.json');
  const stateFile = `${configFile}.login-listener.${createHash('sha256').update('default').digest('hex').slice(0, 16)}`;
  await withConfigFileAsync(configFile, async () => {
    writeFileSync(stateFile, JSON.stringify({
      profile: 'default',
      api_base: 'https://api.notis.ai',
      pid: 4_242_424,
      port: 51997,
      authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=newer',
      expires_at: Math.floor(Date.now() / 1000) + 600,
    }));
    // An older child cleaning up must leave a record naming a different pid.
    clearListenerState({ profileName: 'default' }, { ownerPid: 111_111 });
    assert.equal(existsSync(stateFile), true, 'a stale child must not delete a newer record');
    clearListenerState({ profileName: 'default' }, { ownerPid: 4_242_424 });
    assert.equal(existsSync(stateFile), false, 'its own record must still be removed');
  });
});

test('a degraded login reuses its parked authorization instead of invalidating the URL already handed out', async () => {
  // The code a browser returns can only be redeemed against the verifier parked
  // with it, so re-minting one silently breaks the URL the user already has.
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-degrade-')), 'config.json');
  let listenerAttempts = 0;
  const login = () => loginWithOAuth(
    loginRuntime({ agentMode: true, config_file: configFile }),
    {}, null, cliMetadataFetch(), undefined, async () => {
      listenerAttempts += 1;
      if (listenerAttempts === 1) return null;
      return {
        pid: process.pid,
        port: 51_234,
        redirectUri: 'http://127.0.0.1:51234/callback',
        identityToken: 'must-not-be-published',
        scriptPath: '/tmp/login-listener.js',
      };
    },
  );

  const { first, second } = await withConfigFileAsync(configFile, async () => {
    const one = await login();
    const two = await login();
    return { first: one, second: two };
  });

  assert.equal(first.agentAuthorization.hand_off, 'code');
  assert.equal(second.agentAuthorization.hand_off, 'code');
  assert.equal(
    second.agentAuthorization.authorize_url,
    first.agentAuthorization.authorize_url,
    'a second degraded run must not re-mint the parked authorization',
  );
  assert.equal(listenerAttempts, 1, 'the retry must reuse the parked code before spawning a listener');
});

test('a host whose loopback the user cannot reach starts on the code flow', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-ssh-')), 'config.json');
  let spawned = false;
  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({
      agentMode: true,
      config_file: configFile,
      hostEnvironment: { SSH_CONNECTION: '10.0.0.2 51000 10.0.0.9 22' },
    }),
    {}, null, cliMetadataFetch(), undefined,
    async () => { spawned = true; return null; },
  ));
  assert.equal(spawned, false, 'no listener should be started for a browser that cannot reach it');
  assert.equal(result.agentAuthorization.hand_off, 'code');
  assert.equal(
    new URL(result.agentAuthorization.authorize_url).searchParams.get('redirect_uri'),
    'https://app.notis.ai/cli-setup/code/bootstrap',
  );
});

test('--mode browser still forces the loopback on a remote host', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-ssh-forced-')), 'config.json');
  const previous = process.env.SSH_CONNECTION;
  process.env.SSH_CONNECTION = '10.0.0.2 51000 10.0.0.9 22';
  let receiverCreated = false;
  try {
    await assert.rejects(
      withConfigFileAsync(configFile, () => loginWithOAuth(
        loginRuntime({ outputMode: 'json', config_file: configFile }),
        { mode: 'browser', browser: false, timeoutMs: 20 },
        { note() {} },
        cliMetadataFetch(),
        async (opts) => { receiverCreated = true; return createLoopbackReceiver(opts); },
      )),
      (error) => error.code === 'oauth_timeout',
    );
    assert.ok(receiverCreated, 'an explicit --mode browser must override the remote-host heuristic');
  } finally {
    if (previous === undefined) delete process.env.SSH_CONNECTION;
    else process.env.SSH_CONNECTION = previous;
  }
});

test('redeeming a code stops a listener an earlier run left in flight', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-redeem-stop-')), 'config.json');
  const fake = spawnFakeListener();
  const stateFile = `${configFile}.login-listener.${createHash('sha256').update('default').digest('hex').slice(0, 16)}`;

  await withConfigFileAsync(configFile, async () => {
    const started = await loginWithOAuth(
      loginRuntime({ agentMode: true, config_file: configFile }),
      {}, null, cliMetadataFetch(), undefined, async () => null,
    );
    assert.equal(started.agentAuthorization.hand_off, 'code');
    writeFileSync(stateFile, JSON.stringify({
      profile: 'default',
      api_base: 'https://api.notis.ai',
      pid: fake.pid,
      identity_token: fake.listenerIdentity,
      listener_script: fake.listenerScript,
      port: 51998,
      authorize_url: 'https://mcp.notis.ai/oauth/authorize?state=inflight',
      expires_at: Math.floor(Date.now() / 1000) + 600,
    }));
    await loginWithOAuth(
      loginRuntime({ agentMode: true, config_file: configFile }),
      { code: 'redeemed-code' },
      null,
      cliMetadataFetch({ withToken: true }),
    );
  });

  for (let attempt = 0; attempt < 50 && processIsAlive(fake.pid); attempt += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
  assert.equal(processIsAlive(fake.pid), false, 'redeeming a code must end an authorization still in flight');
});

test('a reused parked authorization reports the code hand-off it documents', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-handoff-')), 'config.json');
  const { first, second } = await withConfigFileAsync(configFile, async () => {
    const runtime = () => loginRuntime({ agentMode: true, config_file: configFile });
    const one = await loginWithOAuth(runtime(), { mode: 'code' }, null, cliMetadataFetch());
    const two = await loginWithOAuth(runtime(), { mode: 'code' }, null, cliMetadataFetch());
    return { first: one, second: two };
  });
  assert.equal(first.agentAuthorization.hand_off, 'code');
  assert.equal(second.agentAuthorization.hand_off, 'code', 'the reuse branch must not omit hand_off');
  assert.equal(second.agentAuthorization.authorize_url, first.agentAuthorization.authorize_url);
});

test('a non-interactive run that degrades returns the URL instead of prompting on stdin', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-noninteractive-')), 'config.json');
  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({ outputMode: 'table', nonInteractive: true, config_file: configFile }),
    { browser: false },
    { note() {} },
    cliMetadataFetch(),
    async () => { throw new Error('EACCES: cannot bind 127.0.0.1'); },
    async () => null,
  ));
  assert.equal(result.agentAuthorization.hand_off, 'code');
  assert.match(result.agentAuthorization.redeem_command, /login --code <code>$/);
});

test('an explicit code hand-off never prompts during a non-interactive run', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-noninteractive-code-')), 'config.json');
  let readCodeCalls = 0;
  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({ outputMode: 'table', nonInteractive: true, config_file: configFile }),
    { mode: 'code' },
    null,
    cliMetadataFetch(),
    undefined,
    undefined,
    async () => {
      readCodeCalls += 1;
      throw new Error('non-interactive login must not read stdin');
    },
  ));
  assert.equal(readCodeCalls, 0);
  assert.equal(result.agentAuthorization.hand_off, 'code');
  assert.match(result.agentAuthorization.redeem_command, /login --code <code>$/);
});

test('a remote auto hand-off never prompts during a non-interactive run', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-noninteractive-remote-')), 'config.json');
  let readCodeCalls = 0;
  const result = await withConfigFileAsync(configFile, () => loginWithOAuth(
    loginRuntime({
      outputMode: 'table',
      nonInteractive: true,
      config_file: configFile,
      hostEnvironment: { SSH_CONNECTION: '203.0.113.1 12345 203.0.113.2 22' },
      hostPlatform: 'linux',
    }),
    {},
    null,
    cliMetadataFetch(),
    undefined,
    undefined,
    async () => {
      readCodeCalls += 1;
      throw new Error('non-interactive login must not read stdin');
    },
  ));
  assert.equal(readCodeCalls, 0);
  assert.equal(result.agentAuthorization.hand_off, 'code');
  assert.match(result.agentAuthorization.redeem_command, /login --code <code>$/);
});

test('OAuth sign-in and refresh send this computer id and name', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-device-'));
  const configFile = join(home, 'config.json');
  const computerId = '9b2f7c1e-4d3a-4f6b-8a1c-2e5d7f9a0b3c';
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: 'https://api.notis.ai',
        oauth_access_token: makeJwt('oauth-user', 1),
        oauth_refresh_token: 'refresh-token',
        oauth_access_expires_at: 1,
        oauth_refresh_expires_at: future,
        oauth_client_id: 'notis_cli',
        oauth_issuer: 'https://mcp.notis.ai',
        oauth_api_base: 'https://api.notis.ai',
        oauth_resource: 'https://api.notis.ai/cli',
        oauth_scopes: ['notis:read'],
        oauth_user_id: 'oauth-user',
      },
    },
  }));
  writeFileSync(join(home, 'computer.json'), JSON.stringify({
    version: 1,
    computer_id: computerId,
    name: 'Studio Mac',
  }));
  const previousConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  try {
    const authorizeUrl = new URL(buildAuthorizeUrl({
      authorizationEndpoint: 'https://mcp.notis.ai/oauth/authorize',
      clientId: 'notis_cli',
      resource: 'https://api.notis.ai/cli',
    }, {
      redirectUri: 'http://127.0.0.1:53682/callback',
      challenge: 'challenge',
      state: 'state',
      scopes: ['notis:read'],
    }));
    assert.equal(authorizeUrl.searchParams.get('device_id'), computerId);
    assert.equal(authorizeUrl.searchParams.get('device_name'), 'Studio Mac');

    let sent = null;
    const refreshed = await refreshOAuthCredential({
      apiBase: 'https://api.notis.ai',
      profileName: 'default',
      credentialKind: 'oauth',
      oauthAccessToken: makeJwt('oauth-user', 1),
    }, async (_url, init) => {
      sent = init.body;
      return new Response(JSON.stringify({
        access_token: makeJwt('oauth-user'),
        refresh_token: 'rotated-refresh-token',
        expires_in: 3600,
        refresh_expires_in: 7200,
        scope: 'notis:read',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    assert.equal(refreshed, true);
    assert.equal(sent.get('device_id'), computerId);
    assert.equal(sent.get('device_name'), 'Studio Mac');
  } finally {
    if (previousConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = previousConfig;
  }
});

test('CLI matching code uses the public challenge shared with the consent server', () => {
  // RFC 7636 appendix B, shared with server/tests/test_mcp_oauth_cli_approval.py.
  assert.equal(cliMatchingCode('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'), 'FBVY-PAJF');
});

test('a headless link sign-in hands over only the link and finishes once the person approves', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-')), 'config.json');
  const tokenCalls = [];
  let approved = false;
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api-nightly.notis.ai/cli',
        authorization_servers: ['https://api-nightly.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app-nightly.notis.ai/cli-setup/code/bootstrap',
        notis_cli_approval_grant_type: 'urn:notis:params:oauth:grant-type:cli-approval',
        notis_cli_approval_interval: 1,
      }));
    }
    if (String(url).endsWith('/oauth/token')) {
      const body = new URLSearchParams(init.body);
      tokenCalls.push(body);
      if (!approved) {
        if (tokenCalls.length === 2) approved = true;
        return new Response(JSON.stringify({ error: 'authorization_pending', error_description: 'not yet' }), { status: 400 });
      }
      return new Response(JSON.stringify({
        access_token: makeJwt('headless-user'),
        refresh_token: 'refresh-token',
        expires_in: 900,
        scope: 'notis:read notis:write',
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api-nightly.notis.ai/oauth/authorize',
      token_endpoint: 'https://api-nightly.notis.ai/oauth/token',
      revocation_endpoint: 'https://api-nightly.notis.ai/oauth/revoke',
    }));
  };
  const runtime = () => ({
    agentMode: true,
    apiBase: 'https://api-nightly.notis.ai',
    profileName: 'default',
    config: normalizeConfig({}),
    config_file: configFile,
  });

  const started = await loginWithOAuth(runtime(), { mode: 'link' }, null, fetchImpl);
  assert.equal(started.agentAuthorization.hand_off, 'approval');
  assert.match(started.agentAuthorization.approval_command, /@notis_ai\/cli@nightly -- notis --profile 'default' login --approved$/);
  // The comparison is visual. There is no code to redeem by hand.
  assert.equal(started.agentAuthorization.redeem_command, undefined);
  const challenge = new URL(started.agentAuthorization.authorize_url).searchParams.get('code_challenge');
  const authorization = started.agentAuthorization;
  assert.match(authorization.matching_code, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  assert.equal(authorization.matching_code, cliMatchingCode(challenge));
  assert.equal(new URL(authorization.authorize_url).searchParams.has('matching_code'), false);
  assert.doesNotMatch(JSON.stringify(authorization), /verifier/);
  const presentation = loginAgentAuthorizationPresentation(authorization);
  assert.ok(presentation.renderHuman().includes(authorization.authorize_url));
  assert.ok(presentation.renderHuman().includes(authorization.matching_code));
  assert.match(presentation.renderHuman(), /give the person both/i);
  assert.match(presentation.humanSummary, /authorize_url.*matching_code.*never ask.*back/i);
  const resumed = await loginWithOAuth(runtime(), { mode: 'link' }, null, fetchImpl);
  assert.equal(resumed.agentAuthorization.authorize_url, authorization.authorize_url);
  assert.equal(resumed.agentAuthorization.matching_code, authorization.matching_code);
  // The Portal shows "approved, go back to your agent" after consent.
  assert.match(new URL(started.agentAuthorization.authorize_url).searchParams.get('state'), /^notis-link\./);

  const signedIn = await loginWithOAuth(runtime(), { approved: true, approvalIntervalMs: 5 }, null, fetchImpl);
  assert.equal(signedIn.profile.oauth_user_id, 'headless-user');
  assert.equal(tokenCalls.length, 3);
  for (const call of tokenCalls) {
    assert.equal(call.get('grant_type'), 'urn:notis:params:oauth:grant-type:cli-approval');
    assert.equal(call.get('code'), null);
    assert.equal(call.get('redirect_uri'), 'https://app-nightly.notis.ai/cli-setup/code/bootstrap');
    assert.equal(createHash('sha256').update(call.get('code_verifier')).digest('base64url'), challenge);
  }
  // The single-use verifier is gone once the sign-in landed.
  await assert.rejects(
    loginWithOAuth(runtime(), { approved: true, approvalIntervalMs: 5 }, null, fetchImpl),
    /No pending authorization/,
  );
});

test('a parked code-flow URL is not reused as a link sign-in, and degraded loopback keeps the link prefix', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-')), 'config.json');
  let advertiseApprovalGrant = false;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api-nightly.notis.ai/cli',
        authorization_servers: ['https://api-nightly.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app-nightly.notis.ai/cli-setup/code/bootstrap',
        ...(advertiseApprovalGrant
          ? { notis_cli_approval_grant_type: 'urn:notis:params:oauth:grant-type:cli-approval' }
          : {}),
      }));
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api-nightly.notis.ai/oauth/authorize',
      token_endpoint: 'https://api-nightly.notis.ai/oauth/token',
      revocation_endpoint: 'https://api-nightly.notis.ai/oauth/revoke',
    }));
  };
  const runtime = () => ({
    agentMode: true,
    apiBase: 'https://api-nightly.notis.ai',
    profileName: 'default',
    config: normalizeConfig({}),
    config_file: configFile,
  });

  // First start when server does not advertise approval grant: plain state + redeem_command.
  const codeStart = await loginWithOAuth(runtime(), { mode: 'code' }, null, fetchImpl);
  assert.equal(codeStart.agentAuthorization.hand_off, 'code');
  assert.match(codeStart.agentAuthorization.redeem_command, /login --code <code>$/);
  const codeState = new URL(codeStart.agentAuthorization.authorize_url).searchParams.get('state');
  assert.doesNotMatch(codeState, /^notis-link\./);

  // Once the server advertises the approval grant, the parked non-prefixed URL must not be reused.
  advertiseApprovalGrant = true;
  const linkStart = await loginWithOAuth(runtime(), { mode: 'link' }, null, fetchImpl);
  assert.equal(linkStart.agentAuthorization.hand_off, 'approval');
  assert.ok(linkStart.agentAuthorization.matching_code);
  assert.equal(linkStart.agentAuthorization.redeem_command, undefined);
  const linkState = new URL(linkStart.agentAuthorization.authorize_url).searchParams.get('state');
  assert.match(linkState, /^notis-link\./);
  assert.notEqual(linkState, codeState);

  // A loopback auto-mode start that degrades when the local callback cannot bind also gets the link prefix.
  const degradedConfig = join(mkdtempSync(join(tmpdir(), 'notis-oauth-degraded-')), 'config.json');
  const degradedStart = await loginWithOAuth(
    { ...runtime(), config_file: degradedConfig },
    { mode: 'auto' },
    null,
    fetchImpl,
    undefined,
    async () => null,
  );
  assert.equal(degradedStart.agentAuthorization.hand_off, 'approval');
  assert.ok(degradedStart.agentAuthorization.matching_code);
  assert.equal(degradedStart.agentAuthorization.redeem_command, undefined);
  assert.match(new URL(degradedStart.agentAuthorization.authorize_url).searchParams.get('state'), /^notis-link\./);

  // Explicit --mode link is non-blocking even in an interactive terminal without --json or agentMode.
  const ttyConfig = join(mkdtempSync(join(tmpdir(), 'notis-oauth-tty-link-')), 'config.json');
  const ttyLinkStart = await loginWithOAuth(
    {
      agentMode: false,
      outputMode: 'table',
      nonInteractive: false,
      apiBase: 'https://api-nightly.notis.ai',
      profileName: 'default',
      config: normalizeConfig({}),
      config_file: ttyConfig,
    },
    { mode: 'link' },
    null,
    fetchImpl,
  );
  assert.equal(ttyLinkStart.agentAuthorization.hand_off, 'approval');
  assert.equal(ttyLinkStart.agentAuthorization.redeem_command, undefined);
  assert.match(new URL(ttyLinkStart.agentAuthorization.authorize_url).searchParams.get('state'), /^notis-link\./);

  // An interactive --mode code run must not reuse that parked notis-link. URL; it prompts with a plain state.
  let promptedAuthorizeUrl = null;
  await assert.rejects(
    loginWithOAuth(
      {
        agentMode: false,
        outputMode: 'table',
        nonInteractive: false,
        apiBase: 'https://api-nightly.notis.ai',
        profileName: 'default',
        config: normalizeConfig({}),
        config_file: ttyConfig,
      },
      { mode: 'code' },
      { notice: (msg) => { if (String(msg).includes('oauth/authorize')) promptedAuthorizeUrl = String(msg); } },
      fetchImpl,
      undefined,
      undefined,
      async () => { throw new Error('stop_after_prompt'); },
    ),
    /stop_after_prompt/,
  );
  assert.ok(promptedAuthorizeUrl, 'interactive --mode code should print its authorize URL and prompt');
  const promptedUrl = promptedAuthorizeUrl.match(/https:\/\/\S+/)?.[0];
  assert.doesNotMatch(new URL(promptedUrl).searchParams.get('state'), /^notis-link\./);
});

test('waiting for an approval that never comes stops with a command to keep waiting', async () => {
  const configFile = join(mkdtempSync(join(tmpdir(), 'notis-oauth-')), 'config.json');
  let tokenError = 'authorization_pending';
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/.well-known/oauth-protected-resource/cli')) {
      return new Response(JSON.stringify({
        resource: 'https://api-nightly.notis.ai/cli',
        authorization_servers: ['https://api-nightly.notis.ai'],
        notis_cli_client_id: 'notis_cli',
        notis_cli_copy_paste_redirect_uri: 'https://app-nightly.notis.ai/cli-setup/code/bootstrap',
        notis_cli_approval_grant_type: 'urn:notis:params:oauth:grant-type:cli-approval',
      }));
    }
    if (String(url).endsWith('/oauth/token')) {
      return new Response(JSON.stringify({ error: tokenError }), { status: 400 });
    }
    return new Response(JSON.stringify({
      authorization_endpoint: 'https://api-nightly.notis.ai/oauth/authorize',
      token_endpoint: 'https://api-nightly.notis.ai/oauth/token',
      revocation_endpoint: 'https://api-nightly.notis.ai/oauth/revoke',
    }));
  };
  const runtime = () => ({
    agentMode: true,
    apiBase: 'https://api-nightly.notis.ai',
    profileName: 'default',
    config: normalizeConfig({}),
    config_file: configFile,
  });
  await loginWithOAuth(runtime(), { mode: 'link' }, null, fetchImpl);
  await assert.rejects(
    loginWithOAuth(runtime(), { approved: true, wait: 0, approvalIntervalMs: 5 }, null, fetchImpl),
    (error) => error.code === 'oauth_approval_pending',
  );
  // An approval nobody collected in time can never land: say so, with a fresh start.
  tokenError = 'expired_token';
  await assert.rejects(
    loginWithOAuth(runtime(), { approved: true, wait: 5, approvalIntervalMs: 5 }, null, fetchImpl),
    (error) => error.code === 'oauth_approval_expired' && /login --mode link/.test(JSON.stringify(error.hints)),
  );
});

test('OAuth access expiry clamps to JWT exp and triggers proactive refresh inside the lead window', () => {
  const now = 2_000_000_000;
  // Stored expiry overshoots the JWT exp by +1s (round-trip after minting).
  const profile = {
    oauth_access_token: makeJwt('oauth-user', now + 30),
    oauth_access_expires_at: now + 31,
  };
  assert.equal(getOAuthAccessExpiration(profile), now + 30);
  assert.equal(credentialIsExpired({ credentialKind: 'oauth' }, profile, now), false);
  assert.equal(credentialIsExpired({ credentialKind: 'oauth' }, profile, now + 30), true);
  assert.equal(oauthAccessNeedsRefresh(profile, now), true);

  // Outside the proactive lead window, neither expired nor due for refresh.
  const freshProfile = {
    oauth_access_token: makeJwt('oauth-user', now + OAUTH_PROACTIVE_REFRESH_LEAD_SECONDS + 1),
    oauth_access_expires_at: now + OAUTH_PROACTIVE_REFRESH_LEAD_SECONDS + 2,
  };
  assert.equal(oauthAccessNeedsRefresh(freshProfile, now), false);
  assert.equal(oauthAccessNeedsRefresh(freshProfile, now + 1), true);
  // Missing stored expiry still fails closed even if the JWT carries an exp.
  assert.equal(getOAuthAccessExpiration({ oauth_access_token: makeJwt('oauth-user', now + 900) }), null);
  assert.equal(credentialIsExpired({ credentialKind: 'oauth' }, { oauth_access_token: makeJwt('oauth-user', now + 900) }, now), true);
});

test('refreshOAuthCredential clamps persisted oauth_access_expires_at to the JWT exp claim', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-exp-clamp-'));
  mkdirSync(join(home, '.notis'), { recursive: true });
  const configFile = join(home, '.notis', 'config.json');
  const now = Math.floor(Date.now() / 1000);
  const serverJwtExp = now + 898; // Simulates 2s round-trip / clock skew after minting a 900s JWT.
  const rotatedToken = makeJwt('oauth-user', serverJwtExp);
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: 'https://api-nightly.notis.ai',
        oauth_api_base: 'https://api-nightly.notis.ai',
        oauth_issuer: 'https://api-nightly.notis.ai',
        oauth_resource: 'https://api-nightly.notis.ai/cli',
        oauth_client_id: 'notis_cli',
        oauth_access_token: makeJwt('oauth-user', now + 10),
        oauth_refresh_token: 'initial-refresh',
        oauth_access_expires_at: now + 11,
        oauth_refresh_expires_at: now + 7200,
      },
    },
  }));
  const fetchImpl = async () => new Response(JSON.stringify({
    access_token: rotatedToken,
    refresh_token: 'rotated-refresh',
    token_type: 'Bearer',
    expires_in: 900,
    refresh_expires_in: 7200,
    scope: 'notis:read',
  }));
  const prevConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  const prevJwt = process.env.NOTIS_JWT;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  delete process.env.NOTIS_JWT;
  try {
    const runtime = resolveRuntimeProfile({ profile: 'default', apiBase: 'https://api-nightly.notis.ai' });
    assert.equal(await refreshOAuthCredential(runtime, fetchImpl), true);
    const saved = getProfile(loadConfig(), 'default');
    assert.equal(saved.oauth_access_token, rotatedToken);
    assert.equal(saved.oauth_access_expires_at, serverJwtExp);
    assert.equal(runtime.oauthAccessExpiresAt, serverJwtExp);
  } finally {
    if (prevConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = prevConfig;
    if (prevJwt === undefined) delete process.env.NOTIS_JWT;
    else process.env.NOTIS_JWT = prevJwt;
  }
});

test('ensureFreshOAuthCredential proactively refreshes inside the lead window and shares one refresh across concurrent callers', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-proactive-'));
  mkdirSync(join(home, '.notis'), { recursive: true });
  const configFile = join(home, '.notis', 'config.json');
  const now = Math.floor(Date.now() / 1000);
  const rotatedToken = makeJwt('oauth-user', now + 900);
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: 'https://api-nightly.notis.ai',
        oauth_api_base: 'https://api-nightly.notis.ai',
        oauth_issuer: 'https://api-nightly.notis.ai',
        oauth_resource: 'https://api-nightly.notis.ai/cli',
        oauth_client_id: 'notis_cli',
        oauth_access_token: makeJwt('oauth-user', now + 30),
        oauth_refresh_token: 'initial-refresh',
        oauth_access_expires_at: now + 30,
        oauth_refresh_expires_at: now + 7200,
      },
      access_only: {
        api_base: 'https://api-nightly.notis.ai',
        oauth_api_base: 'https://api-nightly.notis.ai',
        oauth_access_token: makeJwt('oauth-user', now + 30),
        oauth_access_expires_at: now + 30,
      },
    },
  }));
  let refreshCalls = 0;
  const fetchImpl = async () => {
    refreshCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 40));
    return new Response(JSON.stringify({
      access_token: rotatedToken,
      refresh_token: 'rotated-refresh',
      token_type: 'Bearer',
      expires_in: 900,
      refresh_expires_in: 7200,
      scope: 'notis:read',
    }));
  };
  const prevConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  const prevJwt = process.env.NOTIS_JWT;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  delete process.env.NOTIS_JWT;
  try {
    const r1 = resolveRuntimeProfile({ profile: 'default', apiBase: 'https://api-nightly.notis.ai' });
    const r2 = resolveRuntimeProfile({ profile: 'default', apiBase: 'https://api-nightly.notis.ai' });
    const [ok1, ok2] = await Promise.all([
      ensureFreshOAuthCredential(r1, fetchImpl),
      ensureFreshOAuthCredential(r2, fetchImpl),
    ]);
    assert.equal(ok1, true);
    assert.equal(ok2, true);
    assert.equal(refreshCalls, 1);
    assert.equal(r1.jwt, rotatedToken);
    assert.equal(r2.jwt, rotatedToken);

    // An access-only profile still inside its valid lifetime remains usable even in the lead window.
    const accessOnly = resolveRuntimeProfile({ profile: 'access_only', apiBase: 'https://api-nightly.notis.ai' });
    assert.equal(await ensureFreshOAuthCredential(accessOnly, fetchImpl), true);
    assert.equal(refreshCalls, 1);
  } finally {
    if (prevConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = prevConfig;
    if (prevJwt === undefined) delete process.env.NOTIS_JWT;
    else process.env.NOTIS_JWT = prevJwt;
  }
});

test('refreshOAuthCredential preserves fail-closed expiry when expires_in is missing, zero, negative, or invalid', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-bad-exp-'));
  mkdirSync(join(home, '.notis'), { recursive: true });
  const configFile = join(home, '.notis', 'config.json');
  const now = Math.floor(Date.now() / 1000);
  const jwtWithFutureExp = makeJwt('oauth-user', now + 900);
  const prevConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  const prevJwt = process.env.NOTIS_JWT;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  delete process.env.NOTIS_JWT;
  try {
    for (const badExpiresIn of [0, -1, 'invalid', '', true, [900], null, undefined]) {
      writeFileSync(configFile, JSON.stringify({
        current_profile: 'default',
        profiles: {
          default: {
            api_base: 'https://api-nightly.notis.ai',
            oauth_api_base: 'https://api-nightly.notis.ai',
            oauth_issuer: 'https://api-nightly.notis.ai',
            oauth_resource: 'https://api-nightly.notis.ai/cli',
            oauth_client_id: 'notis_cli',
            oauth_access_token: makeJwt('oauth-user', 1),
            oauth_refresh_token: 'initial-refresh',
            oauth_access_expires_at: 1,
            oauth_refresh_expires_at: now + 7200,
          },
        },
      }));
      const fetchImpl = async () => new Response(JSON.stringify({
        access_token: jwtWithFutureExp,
        refresh_token: 'rotated-refresh',
        token_type: 'Bearer',
        ...(badExpiresIn === undefined ? {} : { expires_in: badExpiresIn }),
        refresh_expires_in: 7200,
        scope: 'notis:read',
      }));
      const runtime = resolveRuntimeProfile({ profile: 'default', apiBase: 'https://api-nightly.notis.ai' });
      assert.equal(await refreshOAuthCredential(runtime, fetchImpl), false);
      const saved = getProfile(loadConfig(), 'default');
      assert.equal(
        credentialIsExpired({ credentialKind: 'oauth' }, saved, Math.floor(Date.now() / 1000)),
        true,
        `expires_in=${String(badExpiresIn)} must fail closed`,
      );
      const freshCheckRuntime = resolveRuntimeProfile({ profile: 'default', apiBase: 'https://api-nightly.notis.ai' });
      assert.equal(await ensureFreshOAuthCredential(freshCheckRuntime, fetchImpl), false);
    }
  } finally {
    if (prevConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = prevConfig;
    if (prevJwt === undefined) delete process.env.NOTIS_JWT;
    else process.env.NOTIS_JWT = prevJwt;
  }
});

test('refreshOAuthCredential adopts a concurrent unexpired access-only replacement inside the lead window', async () => {
  const home = mkdtempSync(join(tmpdir(), 'notis-cli-oauth-access-only-replace-'));
  mkdirSync(join(home, '.notis'), { recursive: true });
  const configFile = join(home, '.notis', 'config.json');
  const now = Math.floor(Date.now() / 1000);
  const expiredToken = makeJwt('oauth-user', 1);
  const replacementToken = makeJwt('oauth-user', now + 30);
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: 'https://api-nightly.notis.ai',
        oauth_api_base: 'https://api-nightly.notis.ai',
        oauth_access_token: replacementToken,
        oauth_access_expires_at: now + 30,
      },
    },
  }));
  const prevConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  const prevJwt = process.env.NOTIS_JWT;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  delete process.env.NOTIS_JWT;
  try {
    const runtime = {
      apiBase: 'https://api-nightly.notis.ai',
      profileName: 'default',
      jwt: expiredToken,
      credentialKind: 'oauth',
      credentialSource: 'oauth',
      oauthAccessToken: expiredToken,
      oauthAccessExpiresAt: 1,
      timeoutMs: 5000,
    };
    const fetchImpl = async () => {
      throw new Error('should not call token endpoint for access-only replacement');
    };
    assert.equal(await refreshOAuthCredential(runtime, fetchImpl), true);
    assert.equal(runtime.jwt, replacementToken);
    assert.equal(runtime.oauthAccessToken, replacementToken);
  } finally {
    if (prevConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = prevConfig;
    if (prevJwt === undefined) delete process.env.NOTIS_JWT;
    else process.env.NOTIS_JWT = prevJwt;
  }
});
