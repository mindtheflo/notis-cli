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
