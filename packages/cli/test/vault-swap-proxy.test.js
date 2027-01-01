import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { vaultCommandSpecs } from '../src/command-specs/vault.js';
import { startVaultSwapProxy } from '../src/lib/vault-swap-proxy.js';

const exec = promisify(execFile);
const token = 'ntk_si_' + 'a'.repeat(43);
const payload = {
  variables: { DEMO: token }, standin_hosts: { DEMO: ['api.example.test'] }, swap_proxy_path: '/vault_proxy',
};
const runtime = { credentialKind: 'env', jwt: 'cli-credential', timeoutMs: 10000, cliVersion: 'test' };

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return 'http://127.0.0.1:' + server.address().port;
}

function environment(t, changes = {}) {
  const original = process.env;
  process.env = { ...original, NO_PROXY: '', ...changes };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'no_proxy']) {
    if (!(key in changes)) delete process.env[key];
  }
  t.after(() => { process.env = original; });
}

async function start(t, apiBase = 'https://api.notis.test') {
  const proxy = await startVaultSwapProxy({ ...runtime, apiBase }, payload);
  t.after(proxy.close);
  return proxy;
}

test('curl verifies the ephemeral chain and receives provider status, bytes and duplicate headers', async t => {
  environment(t);
  const calls = [];
  const api = await listen(t, http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ headers: req.headers, url: req.url, method: req.method, body: Buffer.concat(chunks) });
    res.writeHead(401, { 'x-notis-vault-response-headers': JSON.stringify([
      ['content-type', 'text/plain'], ['set-cookie', 'a=1'], ['set-cookie', 'b=2'],
    ]) }).end('scrubbed');
  }));
  const { env, close } = await start(t, api);
  assert.match(env.HTTPS_PROXY, /^http:\/\/notis:[0-9a-f]{48}@127\.0\.0\.1:\d+$/);
  for (const key of ['HTTP_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY']) assert.equal(env[key], env.HTTPS_PROXY);
  assert.equal(env.NODE_USE_ENV_PROXY, '1');
  for (const key of ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE', 'BOAT_CA_CERTIFICATE']) assert.equal(env[key], env.CURL_CA_BUNDLE);
  assert.equal(statSync(dirname(env.SSL_CERT_FILE)).mode & 0o777, 0o700);
  assert.equal(statSync(join(dirname(env.SSL_CERT_FILE), 'ca.key')).mode & 0o777, 0o600);
  assert.ok(readFileSync(env.SSL_CERT_FILE, 'utf8').match(/BEGIN CERTIFICATE/g).length > 1);
  const { stdout } = await exec('curl', ['-siS', '--max-time', '8', '-X', 'PATCH', '-d', 'body',
    '-H', 'Authorization: Bearer ' + token, 'https://api.example.test/path?a=one%20two'], { env: { ...process.env, ...env } });
  assert.match(stdout, /HTTP\/1\.1 401/);
  assert.match(stdout, /set-cookie: a=1\r\nset-cookie: b=2/i);
  assert.match(stdout, /scrubbed$/);
  assert.equal(calls.length, 1, 'provider 401 must never replay a write');
  const [{ headers, url, method, body }] = calls;
  assert.equal(url, '/vault_proxy');
  assert.equal(method, 'POST');
  assert.equal(headers.authorization, 'Bearer cli-credential');
  assert.equal(headers['x-notis-vault-target-method'], 'PATCH');
  assert.equal(headers['x-notis-vault-target-url'], 'https://api.example.test/path?a=one%20two');
  assert.equal(Object.fromEntries(JSON.parse(headers['x-notis-vault-target-headers'])).authorization, 'Bearer ' + token);
  assert.equal(body.toString(), 'body');
  close();
  assert.ok(!existsSync(dirname(env.SSL_CERT_FILE)));
  await assert.rejects(once(net.connect(Number(new URL(env.HTTPS_PROXY).port), '127.0.0.1'), 'connect'), /ECONNREFUSED/);
});

function proxyHeaders(proxy) {
  return { 'proxy-authorization': 'Basic ' + Buffer.from('notis:' + new URL(proxy).password).toString('base64') };
}

async function connected(proxy, authority) {
  const req = http.request(proxy, { agent: false, headers: proxyHeaders(proxy), method: 'CONNECT', path: authority });
  req.end();
  const [res, socket] = await once(req, 'connect');
  assert.equal(res.statusCode, 200);
  return socket;
}

test('non-matching subdomains stay opaque and chain through the original relay', async t => {
  const seen = [];
  const relay = http.createServer();
  relay.on('connect', (req, socket) => {
    seen.push(req.url);
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    socket.pipe(socket);
  });
  const url = await listen(t, relay);
  environment(t, { HTTPS_PROXY: new URL(url).host, NO_PROXY: '127.0.0.1,api.example.test' });
  const proxy = await start(t);
  assert.ok(!proxy.env.no_proxy.includes('api.notis.test'));
  assert.ok(!proxy.env.no_proxy.includes('api.example.test'));
  const apiSocket = await connected(proxy.env.HTTPS_PROXY, 'api.notis.test:443');
  apiSocket.destroy();
  const socket = await connected(proxy.env.HTTPS_PROXY, 'sub.api.example.test:443');
  socket.write(Buffer.from([0, 1, 255, 42]));
  assert.deepEqual((await once(socket, 'data'))[0], Buffer.from([0, 1, 255, 42]));
  assert.deepEqual(seen, ['api.notis.test:443', 'sub.api.example.test:443']);
  const closed = once(socket, 'close');
  proxy.close();
  await closed;
});

test('a clean CONNECT close drains the last bytes to a slow reader', { timeout: 5000 }, async t => {
  environment(t);
  const tail = Buffer.alloc(32768, 0x61);
  const origin = net.createServer(socket => socket.once('data', () => socket.end(tail)));
  const destination = new URL(await listen(t, origin));
  const { env } = await start(t);
  const socket = await connected(env.HTTPS_PROXY, destination.host);
  t.after(() => socket.destroy());
  // Hold the first downstream write in flight across the origin's FIN.
  // A paused reader alone can fit the entire tail in OS buffers on loopback.
  const write = net.Socket.prototype._write;
  const proxyPort = socket.remotePort;
  let delayed = false;
  t.mock.method(net.Socket.prototype, '_write', function (chunk, encoding, done) {
    if (this.localPort !== proxyPort || delayed) return write.call(this, chunk, encoding, done);
    delayed = true;
    setTimeout(() => write.call(this, chunk, encoding, done), 100);
  });
  socket.write('download');
  const chunks = [];
  for await (const chunk of socket) chunks.push(chunk);
  assert.ok(delayed);
  const result = Buffer.concat(chunks);
  assert.equal(result.length, tail.length);
  assert.deepEqual(result, tail);
});

test('direct CONNECT works without a relay and plain HTTP to a protected host is refused', async t => {
  environment(t);
  const echo = net.createServer(socket => socket.pipe(socket));
  const destination = new URL(await listen(t, echo));
  const proxy = await start(t);
  const socket = await connected(proxy.env.HTTPS_PROXY, destination.host);
  socket.write('unmodified');
  assert.equal((await once(socket, 'data'))[0].toString(), 'unmodified');
  socket.destroy();
  const req = http.request(proxy.env.HTTP_PROXY, { method: 'GET', headers: proxyHeaders(proxy.env.HTTP_PROXY),
    path: 'http://api.example.test./test' });
  req.end();
  const [res] = await once(req, 'response');
  assert.equal(res.statusCode, 403);
  res.resume();
});

test('Vault run and env install a fresh proxy only for protected keys and clean up on child exit', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'vault-child-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shell = join(dir, 'shell');
  const output = join(dir, 'result');
  writeFileSync(shell, '#!/bin/sh\nprintf "%s\\n%s\\n" "$SSL_CERT_FILE" "$HTTPS_PROXY" > "$OUTPUT"\n', { mode: 0o700 });
  environment(t, { SHELL: shell, OUTPUT: output, SSL_CERT_FILE: '' });
  let response = payload;
  const apiBase = await listen(t, http.createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify(response));
  }));
  const paths = new Set();
  for (const command of ['run', 'env', 'run']) {
    const spec = vaultCommandSpecs.find(x => x.command_path[1] === command);
    const protectedKey = paths.size < 2;
    if (!protectedKey) response = { variables: { DEMO: 'regular-key' } };
    const code = await spec.handler({ runtime: { ...runtime, apiBase }, options: { key: ['DEMO'] }, args: { command: [shell] } });
    assert.equal(code, 0);
    const [bundle, proxy] = readFileSync(output, 'utf8').split('\n');
    if (protectedKey) {
      assert.match(proxy, /^http:\/\/notis:[0-9a-f]{48}@127\.0\.0\.1:/);
      assert.ok(bundle && !existsSync(dirname(bundle)));
      paths.add(bundle);
    } else {
      assert.equal(proxy, '');
      assert.equal(bundle, '');
    }
  }
  assert.equal(paths.size, 2);
});

test('SIGTERM forwarded to the command removes the private CA directory', { timeout: 15000 }, async t => {
  environment(t);
  const apiBase = await listen(t, http.createServer((req, res) => { req.resume(); res.end(JSON.stringify(payload)); }));
  const source = [
    'import { vaultCommandSpecs } from ' + JSON.stringify(new URL('../src/command-specs/vault.js', import.meta.url).href),
    'const spec = vaultCommandSpecs.find(x => x.command_path[1] === "run")',
    'const runtime = ' + JSON.stringify({ ...runtime, apiBase }),
    'const command = [process.execPath, "-e", "console.log(process.env.SSL_CERT_FILE); console.log(String(1).repeat(256)); setInterval(()=>{},1000)"]',
    'process.exitCode = await spec.handler({ runtime, options:{key:["DEMO"]}, args:{command} })',
  ].join(';\n');
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const [path] = await once(createInterface({ input: child.stdout }), 'line');
  assert.match(path, /notis-vault-.*bundle\.pem$/);
  assert.ok(existsSync(path));
  child.kill('SIGTERM');
  assert.equal((await once(child, 'close'))[0], 143);
  assert.ok(!existsSync(dirname(path)));
});

test('strict TLS verifies the leaf, including a trailing-dot CONNECT, despite a parent wildcard', async t => {
  environment(t, { HTTPS_PROXY: '127.0.0.1:1', NO_PROXY: '*' });
  const proxy = await start(t);
  const dir = dirname(proxy.env.SSL_CERT_FILE);
  assert.match(proxy.env.NO_PROXY, /api\.notis\.test/);
  assert.ok(!proxy.env.NO_PROXY.includes('*'));
  const socket = await connected(proxy.env.HTTPS_PROXY, 'API.EXAMPLE.TEST.:443');
  const secure = tls.connect({ socket, servername: 'api.example.test', ca: readFileSync(proxy.env.SSL_CERT_FILE) });
  await once(secure, 'secureConnect');
  assert.equal(secure.authorized, true);
  writeFileSync(join(dir, 'verify.pem'), secure.getPeerX509Certificate().toString());
  secure.destroy();
  assert.ok(!existsSync(join(dir, 'leaf.key')));
  const { stdout } = await exec('openssl', ['verify', '-x509_strict', '-CAfile', 'ca.pem', 'verify.pem'], { cwd: dir });
  assert.match(stdout, /OK/);
});

test('rejects unauthenticated HTTP and CONNECT and never passes the local credential to the relay', async t => {
  const calls = [];
  const relay = http.createServer((req, res) => {
    calls.push(req.headers['proxy-authorization']);
    res.end('relay');
  });
  const url = await listen(t, relay);
  environment(t, { HTTPS_PROXY: url });
  const { env } = await start(t);
  const bare = new URL(env.HTTP_PROXY).origin;
  const connect = http.request(bare, { method: 'CONNECT', path: 'api.example.test:443' });
  connect.end();
  const [response, socket] = await once(connect, 'connect');
  assert.equal(response.statusCode, 407);
  socket.destroy();
  for (const [headers, expected] of [[{}, 407], [proxyHeaders(env.HTTP_PROXY), 200]]) {
    const req = http.request(bare, { headers, path: 'http://other.example.test/' });
    req.end();
    const [res] = await once(req, 'response');
    assert.equal(res.statusCode, expected);
    res.resume();
  }
  assert.deepEqual(calls, [undefined]);
});

test('parent bypass rules still apply inside the shim to HTTP and CONNECT', async t => {
  const echo = net.createServer(socket => socket.pipe(socket));
  const destination = new URL(await listen(t, echo));
  const web = await listen(t, http.createServer((req, res) => res.end('direct')));
  environment(t, { HTTPS_PROXY: '127.0.0.1:1', NO_PROXY: 'api.notis.test,127.0.0.1' });
  const { env } = await start(t);
  assert.ok(env.NO_PROXY.includes('api.notis.test'));
  const socket = await connected(env.HTTPS_PROXY, destination.host);
  socket.write('opaque');
  assert.equal((await once(socket, 'data'))[0].toString(), 'opaque');
  socket.destroy();
  const req = http.request(new URL(env.HTTP_PROXY).origin, { path: web + '/', headers: proxyHeaders(env.HTTP_PROXY) });
  req.end();
  const [res] = await once(req, 'response');
  assert.equal((await once(res, 'data'))[0].toString(), 'direct');
});

test('bad relay credentials fail before listening and a broken optional CA cannot poison the trust bundle', async t => {
  environment(t, { HTTPS_PROXY: 'http://bad%xx:secret@localhost' });
  await assert.rejects(start(t), { message: 'Invalid Vault egress proxy. Use an HTTP or HTTPS proxy address.' });
  delete process.env.HTTPS_PROXY;
  const dir = mkdtempSync(join(tmpdir(), 'vault-trust-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.SSL_CERT_FILE = join(dir, 'broken.pem');
  writeFileSync(process.env.SSL_CERT_FILE, '-----BEGIN CERTIFICATE-----\ninvalid\n-----END CERTIFICATE-----');
  const { env } = await start(t);
  assert.ok(!readFileSync(env.SSL_CERT_FILE, 'utf8').includes('invalid'));
});

test('termination during OpenSSL startup removes the new directory', { timeout: 10000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'vault-interrupt-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'openssl'), [
    '#!/bin/sh', 'pwd > "$PROBE"', 'kill -TERM "$PPID"', 'PATH="$SAVED_PATH" exec openssl "$@"',
  ].join('\n'), { mode: 0o700 });
  const source = [
    'import { startVaultSwapProxy } from ' + JSON.stringify(new URL('../src/lib/vault-swap-proxy.js', import.meta.url).href),
    'const proxy = await startVaultSwapProxy({apiBase:"https://api.notis.test"}, ' + JSON.stringify(payload) + ')',
    'setTimeout(proxy.close, 1000)',
  ].join(';\n');
  const probe = join(dir, 'probe');
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    env: { PATH: dir + ':' + process.env.PATH, SAVED_PATH: process.env.PATH, PROBE: probe },
  });
  const [code] = await once(child, 'close');
  assert.equal(code, 143);
  const created = readFileSync(probe, 'utf8').trim();
  assert.match(created, /notis-vault-/);
  assert.ok(!existsSync(created));
});
