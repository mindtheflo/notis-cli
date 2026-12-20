import assert from 'node:assert/strict';
import test from 'node:test';
import { proxyTokenCommand } from '../src/command-specs/ai-proxy.js';

test('the credential helper writes only a validated proxy token', async t => {
  const runtime = {
    apiBase: 'https://fixture.invalid', jwt: 'fixture', credentialKind: 'env',
    profileName: 'fixture', timeoutMs: 5000,
  };
  const token = 'p1.fixture.signature';
  let reply = { token };
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(String(url), 'https://fixture.invalid/ai_proxy/cli-token');
    assert.equal(request.method, 'POST');
    return Response.json(reply);
  });
  const output = t.mock.method(process.stdout, 'write', () => true);
  assert.equal(await proxyTokenCommand.handler({ runtime }), 0);
  assert.equal(output.mock.calls[0].arguments[0], token + '\n');
  reply = { token: 'malformed\ncredential' };
  await assert.rejects(proxyTokenCommand.handler({ runtime }), /invalid AI proxy credential/);
  assert.equal(output.mock.callCount(), 1);
});

test('the credential helper retries transient upstream errors and fails fast on 401', async t => {
  const runtime = {
    apiBase: 'https://fixture.invalid', jwt: 'fixture', credentialKind: 'env',
    profileName: 'fixture', timeoutMs: 5000,
  };
  const token = 'p1.retried.signature';
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    if (calls === 1) return new Response('bad gateway', { status: 502 });
    if (calls === 2) throw new TypeError('fetch failed');
    return Response.json({ token });
  });
  const origWrite = process.stdout.write.bind(process.stdout);
  const written = [];
  t.mock.method(process.stdout, 'write', (chunk, ...args) => {
    if (typeof chunk === 'string') {
      written.push(chunk);
      return true;
    }
    return origWrite(chunk, ...args);
  });
  assert.equal(await proxyTokenCommand.handler({ runtime }), 0);
  assert.equal(calls, 3);
  assert.deepEqual(written, [token + '\n']);

  let authCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    authCalls += 1;
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  });
  await assert.rejects(proxyTokenCommand.handler({ runtime }), /unauthorized|401/);
  assert.equal(authCalls, 1);

  let unconfiguredCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    unconfiguredCalls += 1;
    return Response.json({ error: 'central_ai_proxy_unconfigured' }, { status: 503 });
  });
  await assert.rejects(proxyTokenCommand.handler({ runtime }), /central_ai_proxy_unconfigured/);
  assert.equal(unconfiguredCalls, 1);

  let noRetryCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    noRetryCalls += 1;
    return new Response('bad gateway', { status: 502 });
  });
  await assert.rejects(proxyTokenCommand.handler({ runtime: { ...runtime, retry: false } }), /502|bad gateway/i);
  assert.equal(noRetryCalls, 1);
});

test('the credential helper proactively refreshes a near-expiry OAuth access token before calling /ai_proxy/cli-token', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { resolveRuntimeProfile } = await import('../src/runtime/profiles.js');

  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const makeJwt = (sub, exp) => `${encode({ alg: 'none', typ: 'at+jwt' })}.${encode({ sub, exp })}.sig`;

  const origin = 'https://fixture.invalid';
  const now = Math.floor(Date.now() / 1000);
  const nearExpiryJwt = makeJwt('oauth-user', now + 30);
  const refreshedJwt = makeJwt('oauth-user', now + 900);
  const calls = [];

  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const parsed = new URL(String(url));
    const auth = init.headers?.Authorization || init.headers?.authorization || null;
    calls.push({ method: init.method || 'GET', path: parsed.pathname, auth });
    if (parsed.pathname === '/oauth/token') {
      return Response.json({
        access_token: refreshedJwt,
        refresh_token: 'rotated-refresh',
        token_type: 'Bearer',
        expires_in: 900,
        refresh_expires_in: 7200,
        scope: 'notis:read',
      });
    }
    if (parsed.pathname === '/ai_proxy/cli-token') {
      if (auth !== `Bearer ${refreshedJwt}`) {
        return Response.json({ error: 'unauthorized' }, { status: 401 });
      }
      return Response.json({ token: 'p1.fresh.signature' });
    }
    return new Response('not found', { status: 404 });
  });

  const home = mkdtempSync(join(tmpdir(), 'notis-cli-ai-proxy-oauth-'));
  mkdirSync(join(home, '.notis'), { recursive: true });
  const configFile = join(home, '.notis', 'config.json');
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: origin,
        oauth_api_base: origin,
        oauth_issuer: origin,
        oauth_resource: `${origin}/cli`,
        oauth_client_id: 'notis_cli',
        oauth_access_token: nearExpiryJwt,
        oauth_refresh_token: 'initial-refresh',
        // Simulate a stored expiry slightly past JWT exp, still inside the proactive lead window.
        oauth_access_expires_at: now + 31,
        oauth_refresh_expires_at: now + 7200,
        oauth_user_id: 'oauth-user',
      },
    },
  }));

  const prevConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  const prevHome = process.env.HOME;
  const prevJwt = process.env.NOTIS_JWT;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  process.env.HOME = home;
  delete process.env.NOTIS_JWT;
  const written = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, 'write', (chunk, ...args) => {
    if (typeof chunk === 'string') {
      written.push(chunk);
      return true;
    }
    return origWrite(chunk, ...args);
  });
  try {
    const runtime = resolveRuntimeProfile({ profile: 'default', apiBase: origin, timeoutMs: 5000 });
    assert.equal(await proxyTokenCommand.handler({ runtime }), 0);
    assert.deepEqual(written, ['p1.fresh.signature\n']);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      ['POST /oauth/token', 'POST /ai_proxy/cli-token'],
    );
    assert.equal(calls[1].auth, `Bearer ${refreshedJwt}`);
  } finally {
    if (prevConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = prevConfig;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevJwt === undefined) delete process.env.NOTIS_JWT;
    else process.env.NOTIS_JWT = prevJwt;
  }
});

test('the credential helper never sends an expired runtime JWT after concurrent profile rotation', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const makeJwt = (sub, exp) => `${encode({ alg: 'none', typ: 'at+jwt' })}.${encode({ sub, exp })}.sig`;

  const origin = 'https://fixture.invalid';
  const now = Math.floor(Date.now() / 1000);
  const expiredRuntimeJwt = makeJwt('oauth-user', now - 10);
  const rotatedDiskJwt = makeJwt('oauth-user', now + 900);
  const calls = [];

  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const parsed = new URL(String(url));
    const auth = init.headers?.Authorization || init.headers?.authorization || null;
    calls.push({ method: init.method || 'GET', path: parsed.pathname, auth });
    if (parsed.pathname === '/ai_proxy/cli-token') {
      if (auth !== `Bearer ${rotatedDiskJwt}`) {
        return Response.json({ error: 'unauthorized' }, { status: 401 });
      }
      return Response.json({ token: 'p1.adopted.signature' });
    }
    return new Response('unexpected', { status: 500 });
  });

  const home = mkdtempSync(join(tmpdir(), 'notis-cli-ai-proxy-rotated-'));
  mkdirSync(join(home, '.notis'), { recursive: true });
  const configFile = join(home, '.notis', 'config.json');
  writeFileSync(configFile, JSON.stringify({
    current_profile: 'default',
    profiles: {
      default: {
        api_base: origin,
        oauth_api_base: origin,
        oauth_issuer: origin,
        oauth_resource: `${origin}/cli`,
        oauth_client_id: 'notis_cli',
        oauth_access_token: rotatedDiskJwt,
        oauth_refresh_token: 'rotated-refresh',
        oauth_access_expires_at: now + 900,
        oauth_refresh_expires_at: now + 7200,
        oauth_user_id: 'oauth-user',
      },
    },
  }));

  const prevConfig = process.env.NOTIS_CLI_CONFIG_FILE;
  const prevHome = process.env.HOME;
  const prevJwt = process.env.NOTIS_JWT;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile;
  process.env.HOME = home;
  delete process.env.NOTIS_JWT;
  const written = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, 'write', (chunk, ...args) => {
    if (typeof chunk === 'string') {
      written.push(chunk);
      return true;
    }
    return origWrite(chunk, ...args);
  });
  try {
    // Runtime still holds an expired JWT paired with a stale optimistic expiry,
    // while another process already rotated the stored profile on disk.
    const runtime = {
      apiBase: origin,
      profileName: 'default',
      jwt: expiredRuntimeJwt,
      credentialKind: 'oauth',
      credentialSource: 'oauth',
      oauthAccessToken: expiredRuntimeJwt,
      oauthAccessExpiresAt: now + 120,
      timeoutMs: 5000,
    };
    assert.equal(await proxyTokenCommand.handler({ runtime }), 0);
    assert.deepEqual(written, ['p1.adopted.signature\n']);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      ['POST /ai_proxy/cli-token'],
    );
    assert.equal(calls[0].auth, `Bearer ${rotatedDiskJwt}`);
  } finally {
    if (prevConfig === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = prevConfig;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevJwt === undefined) delete process.env.NOTIS_JWT;
    else process.env.NOTIS_JWT = prevJwt;
  }
});
