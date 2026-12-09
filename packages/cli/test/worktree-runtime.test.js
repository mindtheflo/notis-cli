import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const profilesUrl = pathToFileURL(
  resolve(import.meta.dirname, '../src/runtime/profiles.js'),
).href;
const transportUrl = pathToFileURL(
  resolve(import.meta.dirname, '../src/runtime/transport.js'),
).href;
const cliPath = resolve(import.meta.dirname, '../bin/notis.js');

const DEV_PROFILE = 'dev-worktree';

function makeJwt(subject) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: subject })}.signature`;
}

/**
 * Lay out a worktree exactly as ./dev.sh does: a routing policy and a live
 * lease naming its synthetic dev profile, alongside whatever real accounts
 * the developer already has in shared config.
 */
function makeWorktree(prefix, {
  expectedUserId,
  devJwt,
  apiBase = 'http://localhost:4311',
  lease = {},
  otherProfiles = {},
  currentProfile = 'default',
  devPid = process.pid,
}) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const home = mkdtempSync(join(tmpdir(), `${prefix}home-`));
  const context = join(root, '.context');
  const configFile = join(home, '.notis', 'config.json');
  mkdirSync(context, { recursive: true });
  mkdirSync(dirname(configFile), { recursive: true });

  writeFileSync(
    configFile,
    JSON.stringify({
      current_profile: currentProfile,
      profiles: {
        default: {},
        ...otherProfiles,
      },
    }),
  );
  writeFileSync(
    join(context, 'notis-routing.json'),
    JSON.stringify({ version: 1, mode: 'local-only', workspace_root: root }),
  );
  writeFileSync(
    join(context, 'notis-runtime.json'),
    JSON.stringify({
      version: 1,
      mode: 'local-only',
      api_base: apiBase,
      profile: DEV_PROFILE,
      workspace_root: root,
      bridge_instance_id: 'bridge-a',
      dev_pid: devPid,
      expected_user_id: expectedUserId,
      dev_access_token: devJwt,
      dev_access_expires_at: 4_102_444_800,
      ...lease,
    }),
  );

  return { root, home, context, configFile };
}

function runRuntimeProbe(cwd, env = {}, globalOptions = {}) {
  const source = `
    import { resolveRuntimeProfile } from ${JSON.stringify(profilesUrl)};
    try {
      const runtime = resolveRuntimeProfile(${JSON.stringify(globalOptions)}, { requireAuth: true });
      console.log(JSON.stringify({
        apiBase: runtime.apiBase,
        profileName: runtime.profileName,
        profileSource: runtime.profileSource,
        jwt: runtime.jwt,
        credentialSource: runtime.credentialSource,
        bridge: runtime.worktreeRuntime?.bridge_instance_id,
        appDevSessionsFile: runtime.worktreeRuntime?.app_dev_sessions_file,
        desktopDeepLinkScheme: runtime.worktreeRuntime?.desktop_deep_link_scheme,
      }));
    } catch (error) {
      console.log(JSON.stringify({ code: error.code, message: error.message }));
      process.exitCode = error.exitCode || 1;
    }
  `;
  return spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: mkdtempSync(join(tmpdir(), 'notis-cli-runtime-home-')),
      ...env,
    },
    encoding: 'utf8',
  });
}

function runRuntimeProbeWithKillError(cwd, pid, code) {
  const source = `
    const originalKill = process.kill;
    process.kill = (candidatePid, signal) => {
      if (candidatePid === ${JSON.stringify(pid)} && signal === 0) {
        const error = new Error(${JSON.stringify(`synthetic ${code}`)});
        error.code = ${JSON.stringify(code)};
        throw error;
      }
      return originalKill(candidatePid, signal);
    };
    const { resolveRuntimeProfile } = await import(${JSON.stringify(profilesUrl)});
    try {
      const runtime = resolveRuntimeProfile({}, { requireAuth: true });
      console.log(JSON.stringify({
        apiBase: runtime.apiBase,
        profileName: runtime.profileName,
        profileSource: runtime.profileSource,
      }));
    } catch (error) {
      console.log(JSON.stringify({ code: error.code, message: error.message }));
      process.exitCode = error.exitCode || 1;
    }
  `;
  return spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: mkdtempSync(join(tmpdir(), 'notis-cli-runtime-home-')),
    },
    encoding: 'utf8',
  });
}

function runRefreshProbe(
  cwd,
  home,
  runtimeFile,
  replacementJwt,
  replacementExpectedUserId = null,
) {
  const source = `
    import { readFileSync, writeFileSync } from 'node:fs';
    import { resolveRuntimeProfile } from ${JSON.stringify(profilesUrl)};
    import { httpRequest } from ${JSON.stringify(transportUrl)};
    const runtime = resolveRuntimeProfile({}, { requireAuth: true });
    const runtimeLease = JSON.parse(readFileSync(${JSON.stringify(runtimeFile)}, 'utf-8'));
    runtimeLease.dev_access_token = ${JSON.stringify(replacementJwt)};
    if (${JSON.stringify(replacementExpectedUserId)} !== null) {
      runtimeLease.expected_user_id = ${JSON.stringify(replacementExpectedUserId)};
    }
    writeFileSync(${JSON.stringify(runtimeFile)}, JSON.stringify(runtimeLease));
    try {
      await httpRequest({ runtime, method: 'GET', path: '/health' });
    } catch (error) {
      console.log(JSON.stringify({ code: error.code, message: error.message }));
      process.exitCode = error.exitCode || 1;
    }
  `;
  return spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd,
    env: { PATH: process.env.PATH, HOME: home },
    encoding: 'utf8',
  });
}

function runCliProbe(cwd, args, env = {}) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: mkdtempSync(join(tmpdir(), 'notis-cli-probe-home-')),
      // Keeps `profile use` from starting a real background skills sync.
      NODE_ENV: 'test',
      ...env,
    },
    encoding: 'utf8',
  });
}

test('CLI selects the active local-only runtime and ignores inherited remote credentials', () => {
  const expectedUserId = '5a41ca1b-0d25-4111-baa3-fcc1a10e3092';
  const { root, home, context } = makeWorktree('notis-worktree-runtime-', {
    expectedUserId,
    devJwt: makeJwt(expectedUserId),
    lease: { desktop_deep_link_scheme: 'notis-dev-bridge-a' },
  });
  const nested = join(root, 'packages', 'feature');
  mkdirSync(nested, { recursive: true });

  const result = runRuntimeProbe(nested, {
    HOME: home,
    NOTIS_API_BASE: 'https://api-beta.notis.ai',
    NOTIS_JWT: 'personal-jwt',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    apiBase: 'http://localhost:4311',
    profileName: DEV_PROFILE,
    profileSource: 'worktree',
    jwt: makeJwt(expectedUserId),
    credentialSource: 'worktree',
    bridge: 'bridge-a',
    desktopDeepLinkScheme: 'notis-dev-bridge-a',
  });
});

test('CLI reads the worktree token from notis-runtime-secrets.json of the same dev session', () => {
  const expectedUserId = '5a41ca1b-0d25-4111-baa3-fcc1a10e3092';
  // dev.sh now writes a lease without any token; the token lives in its secrets file.
  const { root, home, context } = makeWorktree('notis-worktree-secrets-', {
    expectedUserId,
    devJwt: undefined,
    lease: { dev_session_id: 'session-a' },
  });
  const secretsFile = join(context, 'notis-runtime-secrets.json');
  writeFileSync(secretsFile, JSON.stringify({ dev_session_id: 'session-b', dev_access_token: makeJwt(expectedUserId) }));
  const stale = runRuntimeProbe(root, { HOME: home });
  assert.notEqual(stale.status, 0, 'secrets of another dev session are never borrowed');
  assert.equal(JSON.parse(stale.stdout).code, 'dev_runtime_unavailable');

  writeFileSync(secretsFile, JSON.stringify({ dev_session_id: 'session-a', dev_access_token: makeJwt(expectedUserId) }));
  const result = runRuntimeProbe(root, { HOME: home });
  assert.equal(result.status, 0, result.stderr);
  const runtime = JSON.parse(result.stdout);
  assert.equal(runtime.jwt, makeJwt(expectedUserId));
  assert.equal(runtime.credentialSource, 'worktree');
});

test('CLI accepts an active worktree supervisor hidden by a sandbox EPERM probe', () => {
  const expectedUserId = 'approved-test-user';
  const inaccessiblePid = 424_242;
  const { root } = makeWorktree('notis-worktree-sandboxed-pid-', {
    expectedUserId,
    devJwt: makeJwt(expectedUserId),
    devPid: inaccessiblePid,
  });

  const result = runRuntimeProbeWithKillError(root, inaccessiblePid, 'EPERM');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    apiBase: 'http://localhost:4311',
    profileName: DEV_PROFILE,
    profileSource: 'worktree',
  });
});

test('CLI still rejects a worktree supervisor missing with ESRCH', () => {
  const expectedUserId = 'approved-test-user';
  const missingPid = 424_243;
  const { root } = makeWorktree('notis-worktree-missing-pid-', {
    expectedUserId,
    devJwt: makeJwt(expectedUserId),
    devPid: missingPid,
  });

  const result = runRuntimeProbeWithKillError(root, missingPid, 'ESRCH');

  assert.equal(result.status, 4, result.stderr);
  assert.equal(JSON.parse(result.stdout).code, 'dev_runtime_unavailable');
});

/**
 * A loopback backend in its own process (a dev stack in another pid
 * namespace): the runtime probe blocks this test process while it runs.
 */
async function startLocalBackend(status) {
  const source = `
    import { createServer } from 'node:http';
    const server = createServer((request, response) => {
      response.writeHead(request.url === '/openapi.json' ? ${Number(status)} : 404, { 'content-type': 'application/json' });
      response.end('{}');
    });
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `;
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const port = await new Promise((resolvePort, reject) => {
    child.once('error', reject);
    child.stdout.once('data', (chunk) => resolvePort(Number(String(chunk).trim())));
  });
  return { port, stop: () => child.kill('SIGKILL') };
}

async function startFlakyBackend(failingAnswers, failingStatus = 503) {
  // Answers /openapi.json with failingStatus for its first failingAnswers
  // requests, then 200; /__hits reports how many schema requests arrived.
  const source = `
    import { createServer } from 'node:http';
    let hits = 0;
    const server = createServer((request, response) => {
      if (request.url === '/__hits') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(String(hits));
        return;
      }
      if (request.url !== '/openapi.json') {
        response.writeHead(404);
        response.end();
        return;
      }
      hits += 1;
      response.writeHead(hits <= ${Number(failingAnswers)} ? ${Number(failingStatus)} : 200, { 'content-type': 'application/json' });
      response.end('{}');
    });
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `;
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const port = await new Promise((resolvePort, reject) => {
    child.once('error', reject);
    child.stdout.once('data', (chunk) => resolvePort(Number(String(chunk).trim())));
  });
  return {
    port,
    hits: async () => Number(await (await fetch(`http://127.0.0.1:${port}/__hits`)).text()),
    stop: () => child.kill('SIGKILL'),
  };
}

async function closedLoopbackPort() {
  const { createServer } = await import('node:net');
  const server = createServer();
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address();
  await new Promise((closed) => server.close(closed));
  return port;
}

test('CLI accepts a worktree supervisor in another pid namespace when its local API answers', async () => {
  const expectedUserId = 'approved-test-user';
  const hiddenPid = 424_244;
  const backend = await startLocalBackend(200);
  try {
    const apiBase = `http://127.0.0.1:${backend.port}`;
    const { root } = makeWorktree('notis-worktree-other-namespace-', {
      expectedUserId,
      devJwt: makeJwt(expectedUserId),
      devPid: hiddenPid,
      apiBase,
    });

    const result = runRuntimeProbeWithKillError(root, hiddenPid, 'ESRCH');

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      apiBase,
      profileName: DEV_PROFILE,
      profileSource: 'worktree',
    });
  } finally {
    backend.stop();
  }
});

test('CLI still rejects an invisible worktree supervisor when its local API does not answer', async () => {
  const expectedUserId = 'approved-test-user';
  const hiddenPid = 424_245;
  const failing = await startLocalBackend(503);
  try {
    for (const apiBase of [
      `http://127.0.0.1:${await closedLoopbackPort()}`,
      `http://127.0.0.1:${failing.port}`,
    ]) {
      const { root } = makeWorktree('notis-worktree-other-namespace-dead-', {
        expectedUserId,
        devJwt: makeJwt(expectedUserId),
        devPid: hiddenPid,
        apiBase,
      });

      const result = runRuntimeProbeWithKillError(root, hiddenPid, 'ESRCH');

      assert.equal(result.status, 4, result.stdout + result.stderr);
      assert.equal(JSON.parse(result.stdout).code, 'dev_runtime_unavailable');
    }
  } finally {
    failing.stop();
  }
});

test('CLI accepts an invisible worktree supervisor whose local API fails one probe and then answers', async () => {
  // VIEW-091: right after a Space create the preview backend can be busy for a
  // moment; one failed schema probe must not refuse `notis spaces deploy`.
  const expectedUserId = 'approved-test-user';
  const hiddenPid = 424_246;
  const backend = await startFlakyBackend(1);
  try {
    const apiBase = `http://127.0.0.1:${backend.port}`;
    const { root } = makeWorktree('notis-worktree-other-namespace-flaky-', {
      expectedUserId,
      devJwt: makeJwt(expectedUserId),
      devPid: hiddenPid,
      apiBase,
    });

    const result = runRuntimeProbeWithKillError(root, hiddenPid, 'ESRCH');

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      apiBase,
      profileName: DEV_PROFILE,
      profileSource: 'worktree',
    });
    assert.equal(await backend.hits(), 2);
  } finally {
    backend.stop();
  }
});

test('CLI rejects an invisible worktree supervisor whose local API fails every probe attempt', async () => {
  const expectedUserId = 'approved-test-user';
  const hiddenPid = 424_247;
  const backend = await startFlakyBackend(Number.MAX_SAFE_INTEGER);
  try {
    const apiBase = `http://127.0.0.1:${backend.port}`;
    const { root } = makeWorktree('notis-worktree-other-namespace-always-failing-', {
      expectedUserId,
      devJwt: makeJwt(expectedUserId),
      devPid: hiddenPid,
      apiBase,
    });

    const started = Date.now();
    const result = runRuntimeProbeWithKillError(root, hiddenPid, 'ESRCH');

    assert.equal(result.status, 4, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).code, 'dev_runtime_unavailable');
    assert.equal(await backend.hits(), 3);
    assert.ok(Date.now() - started < 8000, 'the probe stays within its ~5 s budget');
  } finally {
    backend.stop();
  }
});

test('CLI does not count a redirect from an invisible worktree supervisor\'s local API as an answer', async () => {
  const expectedUserId = 'approved-test-user';
  const hiddenPid = 424_248;
  const backend = await startFlakyBackend(Number.MAX_SAFE_INTEGER, 302);
  try {
    const apiBase = `http://127.0.0.1:${backend.port}`;
    const { root } = makeWorktree('notis-worktree-other-namespace-redirect-', {
      expectedUserId,
      devJwt: makeJwt(expectedUserId),
      devPid: hiddenPid,
      apiBase,
    });

    const result = runRuntimeProbeWithKillError(root, hiddenPid, 'ESRCH');

    assert.equal(result.status, 4, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).code, 'dev_runtime_unavailable');
  } finally {
    backend.stop();
  }
});

test('profile list includes the active lease-backed worktree profile without persisting it', () => {
  const expectedUserId = 'approved-test-user';
  const { root, home, configFile } = makeWorktree('notis-worktree-profile-list-', {
    expectedUserId,
    devJwt: makeJwt(expectedUserId),
    // Simulate a stub left by an older process that normalized unknown dev_*
    // fields away. The live lease must remain the source of truth.
    otherProfiles: { [DEV_PROFILE]: { api_base: 'http://localhost:9999' } },
  });
  const nested = join(root, 'packages', 'cli');
  mkdirSync(nested, { recursive: true });

  const result = runCliProbe(nested, ['profile', 'list', '--json'], { HOME: home });

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout).data;
  assert.equal(payload.effective_profile, DEV_PROFILE);
  assert.equal(payload.effective_profile_source, 'worktree');
  const devEntry = payload.profiles.find((entry) => entry.name === DEV_PROFILE);
  assert.deepEqual(devEntry, {
    name: DEV_PROFILE,
    active: false,
    api_base: 'http://localhost:4311',
    label: './dev.sh worktree',
    credential_kind: 'dev',
    user_id: expectedUserId,
    authenticated: true,
    dev_runtime_live: true,
  });
  assert.deepEqual(
    JSON.parse(readFileSync(configFile, 'utf8')).profiles[DEV_PROFILE],
    { api_base: 'http://localhost:9999' },
  );
});

// The synthetic worktree profile and shared account profiles remain visible
// together, so an agent inside the checkout can still reach a real account when
// the task calls for it.
test('naming another profile escapes the worktree pin without disturbing the dev profile', () => {
  const expectedUserId = 'approved-test-user';
  const { root, home, configFile } = makeWorktree('notis-worktree-escape-', {
    expectedUserId,
    devJwt: makeJwt(expectedUserId),
    otherProfiles: {
      personal: {
        api_base: 'https://api.notis.ai',
        oauth_access_token: makeJwt('real-user'),
        oauth_access_expires_at: 4_102_444_800,
        oauth_user_id: 'real-user',
        oauth_api_base: 'https://api.notis.ai',
      },
    },
  });
  const nested = join(root, 'server');
  mkdirSync(nested, { recursive: true });

  const result = runRuntimeProbe(nested, { HOME: home }, { profile: 'personal' });

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.apiBase, 'https://api.notis.ai');
  assert.equal(payload.profileName, 'personal');
  assert.equal(payload.profileSource, 'explicit');
  assert.equal(payload.credentialSource, 'oauth');

  const config = JSON.parse(readFileSync(configFile, 'utf-8'));
  assert.equal(config.profiles[DEV_PROFILE], undefined);
});

test('profile use reports the live worktree override and explicit escape command', () => {
  const expectedUserId = 'approved-test-user';
  const { root, home, configFile } = makeWorktree('notis-worktree-profile-use-', {
    expectedUserId,
    devJwt: makeJwt(expectedUserId),
    otherProfiles: {
      personal: {
        api_base: 'https://api.notis.ai',
        oauth_access_token: makeJwt('real-user'),
        oauth_access_expires_at: 4_102_444_800,
        oauth_user_id: 'real-user',
      },
    },
  });
  const nested = join(root, 'packages', 'cli');
  mkdirSync(nested, { recursive: true });

  const result = runCliProbe(
    nested,
    ['profile', 'use', 'personal', '--json'],
    { HOME: home },
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.data.active_profile, 'personal');
  assert.equal(payload.data.effective_profile, DEV_PROFILE);
  assert.equal(payload.data.effective_profile_source, 'worktree');
  assert.match(payload.human_summary, /still uses "dev-worktree"/);
  assert.deepEqual(payload.hints[0], {
    command: "notis --profile 'personal' whoami",
    reason: 'Use and confirm this account explicitly inside the active worktree',
  });
  assert.equal(JSON.parse(readFileSync(configFile, 'utf8')).current_profile, 'personal');
});

test('logout rejects the synthetic worktree profile without touching shared config', () => {
  const expectedUserId = 'approved-test-user';
  const { root, home, configFile } = makeWorktree('notis-worktree-logout-', {
    expectedUserId,
    devJwt: makeJwt(expectedUserId),
    otherProfiles: {
      personal: {
        api_base: 'https://api.notis.ai',
        oauth_access_token: makeJwt('real-user'),
        oauth_access_expires_at: 4_102_444_800,
        oauth_user_id: 'real-user',
      },
    },
  });
  const nested = join(root, 'packages', 'cli');
  mkdirSync(nested, { recursive: true });
  const before = readFileSync(configFile, 'utf8');

  const result = runCliProbe(nested, ['logout', '--json'], { HOME: home });

  assert.equal(result.status, 3, result.stderr);
  assert.equal(JSON.parse(result.stdout).error.code, 'oauth_profile_is_dev_managed');
  assert.equal(readFileSync(configFile, 'utf8'), before);
});

test('CLI rejects a dev credential for a different dev user', () => {
  const { root, home } = makeWorktree('notis-worktree-identity-', {
    expectedUserId: 'approved-test-user',
    devJwt: makeJwt('wrong-user'),
  });
  const nested = join(root, 'server');
  mkdirSync(nested, { recursive: true });

  const result = runRuntimeProbe(nested, { HOME: home });

  assert.equal(result.status, 3);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.code, 'dev_runtime_identity_mismatch');
  assert.match(payload.message, /test identity/);
});

test('CLI rejects a refreshed dev credential for a different dev user', () => {
  const expectedUserId = 'approved-test-user';
  const { root, home, context } = makeWorktree('notis-worktree-refresh-', {
    expectedUserId,
    devJwt: makeJwt(expectedUserId),
  });
  const nested = join(root, 'packages', 'cli');
  mkdirSync(nested, { recursive: true });

  const result = runRefreshProbe(
    nested,
    home,
    join(context, 'notis-runtime.json'),
    makeJwt('wrong-user'),
  );

  assert.equal(result.status, 3, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.code, 'dev_runtime_identity_mismatch');
  assert.match(payload.message, /refreshed dev credential/);
});

test('CLI refuses to cross identities when the worktree restarts for another user', () => {
  const expectedUserId = 'approved-test-user';
  const replacementUserId = 'different-test-user';
  const { root, home, context } = makeWorktree('notis-worktree-restart-identity-', {
    expectedUserId,
    devJwt: makeJwt(expectedUserId),
  });
  const nested = join(root, 'packages', 'cli');
  mkdirSync(nested, { recursive: true });

  const result = runRefreshProbe(
    nested,
    home,
    join(context, 'notis-runtime.json'),
    makeJwt(replacementUserId),
    replacementUserId,
  );

  assert.equal(result.status, 3, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.code, 'dev_runtime_identity_mismatch');
  assert.match(payload.message, /different test user/);
});

test('active worktree JWT expiry overrides stale shared-profile expiry', async () => {
  const { credentialIsExpired } = await import(profilesUrl);
  const { getActiveWorktreeCredentialProfile } = await import(transportUrl);
  const futureExpiry = Math.floor(Date.now() / 1000) + 3_600;
  const runtime = {
    credentialKind: 'worktree',
    jwt: makeJwt('approved-test-user').replace(
      Buffer.from(JSON.stringify({ sub: 'approved-test-user' })).toString('base64url'),
      Buffer.from(JSON.stringify({ sub: 'approved-test-user', exp: futureExpiry })).toString('base64url'),
    ),
    worktreeRuntime: {},
  };

  const effectiveProfile = getActiveWorktreeCredentialProfile(runtime, {
    dev_access_expires_at: 1,
  });

  assert.equal(effectiveProfile.dev_access_expires_at, futureExpiry);
  assert.equal(credentialIsExpired(runtime, effectiveProfile), false);
});

test('CLI fails closed when a local-only worktree has no active runtime lease', () => {
  const root = mkdtempSync(join(tmpdir(), 'notis-worktree-stale-'));
  const nested = join(root, 'server');
  mkdirSync(join(root, '.context'), { recursive: true });
  mkdirSync(nested, { recursive: true });
  writeFileSync(
    join(root, '.context', 'notis-routing.json'),
    JSON.stringify({ version: 1, mode: 'local-only', workspace_root: root }),
  );

  const result = runRuntimeProbe(nested, {
    NOTIS_API_BASE: 'https://api-beta.notis.ai',
    NOTIS_JWT: 'personal-jwt',
  });

  assert.equal(result.status, 4);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.code, 'dev_runtime_unavailable');
  assert.match(payload.message, /local-only/);
});

test('a stopped nested worktree never inherits an active ancestor lease', () => {
  const { root, home } = makeWorktree('notis-worktree-ancestor-', {
    expectedUserId: 'outer-test-user',
    devJwt: makeJwt('outer-test-user'),
  });
  const inner = join(root, '.context', 'inner-worktree');
  const nested = join(inner, 'packages', 'feature');
  mkdirSync(join(inner, '.context'), { recursive: true });
  mkdirSync(nested, { recursive: true });
  writeFileSync(
    join(inner, '.context', 'notis-routing.json'),
    JSON.stringify({ version: 1, mode: 'local-only', workspace_root: inner }),
  );
  const env = {
    HOME: home,
    NOTIS_API_BASE: 'https://api-beta.notis.ai',
    NOTIS_JWT: 'personal-jwt',
  };

  const outer = runRuntimeProbe(root, env);
  assert.equal(outer.status, 0, outer.stderr);
  assert.equal(JSON.parse(outer.stdout).profileName, DEV_PROFILE);

  const listed = runCliProbe(nested, ['profile', 'list', '--json'], env);
  assert.equal(listed.status, 0, listed.stderr);
  const payload = JSON.parse(listed.stdout);
  assert.equal(payload.data.worktree_runtime_unavailable, true);
  assert.equal(payload.data.effective_profile, null);

  const routed = runRuntimeProbe(nested, env);
  assert.equal(routed.status, 4, routed.stderr);
  assert.equal(JSON.parse(routed.stdout).code, 'dev_runtime_unavailable');
});

test('a nested worktree uses its own live lease and rejects its stale lease', () => {
  const { root, home, context } = makeWorktree('notis-worktree-nested-live-', {
    expectedUserId: 'outer-test-user',
    devJwt: makeJwt('outer-test-user'),
  });
  const inner = join(root, 'worktrees', 'inner');
  const innerContext = join(inner, '.context');
  const nested = join(inner, 'packages', 'feature');
  mkdirSync(innerContext, { recursive: true });
  mkdirSync(nested, { recursive: true });
  writeFileSync(
    join(innerContext, 'notis-routing.json'),
    JSON.stringify({ version: 1, mode: 'local-only', workspace_root: inner }),
  );
  const lease = {
    ...JSON.parse(readFileSync(join(context, 'notis-runtime.json'), 'utf8')),
    workspace_root: inner,
    profile: 'dev-inner',
    api_base: 'http://localhost:4312',
    expected_user_id: 'inner-test-user',
    dev_access_token: makeJwt('inner-test-user'),
  };
  writeFileSync(join(innerContext, 'notis-runtime.json'), JSON.stringify(lease));

  const active = runRuntimeProbe(nested, { HOME: home });
  assert.equal(active.status, 0, active.stderr);
  assert.equal(JSON.parse(active.stdout).apiBase, 'http://localhost:4312');
  assert.equal(JSON.parse(active.stdout).profileName, 'dev-inner');
  assert.equal(JSON.parse(active.stdout).jwt, makeJwt('inner-test-user'));

  writeFileSync(
    join(innerContext, 'notis-runtime.json'),
    JSON.stringify({ ...lease, dev_pid: -1 }),
  );
  const stopped = runRuntimeProbe(nested, { HOME: home });
  assert.equal(stopped.status, 4, stopped.stderr);
  assert.equal(JSON.parse(stopped.stdout).code, 'dev_runtime_unavailable');
});

test('a stopped worktree lists and saves profiles without claiming they are effective', () => {
  const root = mkdtempSync(join(tmpdir(), 'notis-worktree-listable-'));
  const home = mkdtempSync(join(tmpdir(), 'notis-worktree-listable-home-'));
  const nested = join(root, 'server');
  mkdirSync(join(root, '.context'), { recursive: true });
  mkdirSync(nested, { recursive: true });
  mkdirSync(join(home, '.notis'), { recursive: true });
  writeFileSync(
    join(root, '.context', 'notis-routing.json'),
    JSON.stringify({ version: 1, mode: 'local-only', workspace_root: root }),
  );
  writeFileSync(
    join(home, '.notis', 'config.json'),
    JSON.stringify({
      current_profile: 'default',
      profiles: {
        default: {},
        personal: {
          api_base: 'https://api.notis.ai',
          oauth_access_token: makeJwt('personal-user'),
          oauth_access_expires_at: 4_102_444_800,
          oauth_user_id: 'personal-user',
        },
      },
    }),
  );

  const result = runCliProbe(nested, ['profile', 'list', '--json'], { HOME: home });

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.data.profiles.map((entry) => entry.name), ['default', 'personal']);
  assert.equal(payload.data.effective_profile, null);
  assert.equal(payload.data.effective_profile_source, 'worktree-unavailable');
  assert.equal(payload.data.effective_credential_kind, null);
  assert.equal(payload.data.worktree_runtime_unavailable, true);
  assert.equal(payload.hints[0].command, 'notis --profile <name> <command>');

  const switched = runCliProbe(nested, ['profile', 'use', 'personal', '--json'], { HOME: home });
  assert.equal(switched.status, 0, switched.stderr);
  const switchedPayload = JSON.parse(switched.stdout);
  assert.equal(switchedPayload.data.effective_profile, null);
  assert.equal(switchedPayload.data.effective_profile_source, 'worktree-unavailable');
  assert.equal(switchedPayload.data.effective_credential_kind, undefined);
  assert.equal(switchedPayload.data.worktree_runtime_unavailable, true);
  assert.equal(switchedPayload.hints[0].command, "notis --profile 'personal' whoami");
  assert.equal(JSON.parse(readFileSync(join(home, '.notis', 'config.json'), 'utf8')).current_profile, 'personal');

  const explicit = runCliProbe(
    nested,
    ['--profile', 'personal', 'profile', 'list', '--json'],
    { HOME: home },
  );
  assert.equal(explicit.status, 0, explicit.stderr);
  const explicitPayload = JSON.parse(explicit.stdout);
  assert.equal(explicitPayload.data.effective_profile, 'personal');
  assert.equal(explicitPayload.data.effective_profile_source, 'explicit');
  assert.equal(explicitPayload.data.worktree_runtime_unavailable, false);

  const doctor = runCliProbe(
    nested,
    [
      '--profile', 'personal',
      '--api-base', 'http://127.0.0.1:9',
      '--timeout-ms', '20',
      'doctor',
      '--json',
    ],
    { HOME: home },
  );
  assert.equal(doctor.status, 0, doctor.stderr);
  const doctorPayload = JSON.parse(doctor.stdout);
  assert.equal(doctorPayload.data.profile, 'personal');
  assert.equal(doctorPayload.data.profile_source, 'explicit');
  assert.equal(doctorPayload.data.checks.routing, 'detached');
  assert.ok(doctorPayload.hints.some(
    (hint) => /bypasses this stopped worktree/.test(hint.message || ''),
  ));
});

test('a stopped local-only worktree blocks unauthenticated network commands', () => {
  const root = mkdtempSync(join(tmpdir(), 'notis-worktree-doctor-stopped-'));
  const home = mkdtempSync(join(tmpdir(), 'notis-worktree-doctor-home-'));
  const nested = join(root, 'packages', 'cli');
  mkdirSync(join(root, '.context'), { recursive: true });
  mkdirSync(join(home, '.notis'), { recursive: true });
  mkdirSync(nested, { recursive: true });
  writeFileSync(
    join(root, '.context', 'notis-routing.json'),
    JSON.stringify({ version: 1, mode: 'local-only', workspace_root: root }),
  );
  writeFileSync(
    join(home, '.notis', 'config.json'),
    JSON.stringify({
      current_profile: 'default',
      profiles: {
        default: {
          api_base: 'http://127.0.0.1:1',
          oauth_access_token: makeJwt('real-user'),
          oauth_access_expires_at: 4_102_444_800,
          oauth_user_id: 'real-user',
        },
      },
    }),
  );

  const result = runCliProbe(nested, ['doctor', '--json'], { HOME: home });

  assert.equal(result.status, 4, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, 'dev_runtime_unavailable');
  assert.doesNotMatch(payload.error.message, /connect|fetch/i);
});

test('CLI renders a structured error when a local-only runtime is stopped', () => {
  const root = mkdtempSync(join(tmpdir(), 'notis-worktree-stopped-'));
  const nested = join(root, 'packages', 'cli');
  mkdirSync(join(root, '.context'), { recursive: true });
  mkdirSync(nested, { recursive: true });
  writeFileSync(
    join(root, '.context', 'notis-routing.json'),
    JSON.stringify({ version: 1, mode: 'local-only', workspace_root: root }),
  );

  const result = runCliProbe(nested, ['tools', 'toolkits', '--json'], {
    NOTIS_API_BASE: 'https://api-beta.notis.ai',
    NOTIS_JWT: 'personal-jwt',
  });

  assert.equal(result.status, 4, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.command, 'tools toolkits');
  assert.equal(payload.error.code, 'dev_runtime_unavailable');
  assert.equal(result.stderr, '');

  const tableResult = runCliProbe(nested, ['tools', 'toolkits', '--output', 'table']);
  assert.equal(tableResult.status, 4);
  assert.match(tableResult.stderr, /Start \.\/dev\.sh in this worktree/);
  assert.doesNotMatch(tableResult.stderr, /undefined/);
});
