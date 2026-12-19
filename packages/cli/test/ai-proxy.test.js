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
