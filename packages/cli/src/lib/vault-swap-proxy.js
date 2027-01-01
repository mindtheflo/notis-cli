// An explicit proxy for one Vault child. No system trust changes or global
// dispatcher changes: calls to Notis keep the parent's original egress route.
import { execFileSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import tls from 'node:tls';
import { prepareRequestCredential } from '../runtime/transport.js';
import { deadlineDispatcher } from '../runtime/http-agent.js';

const MAX_BODY = 10 * 1024 * 1024;
const LOOPBACK = '127.0.0.1';
const HOP = new Set(['connection', 'host', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate',
  'keep-alive', 'te', 'trailer', 'transfer-encoding', 'content-length', 'upgrade', 'expect']);

function certificateAuthority(dir) {
  function openssl(...args) {
    try {
      return execFileSync('openssl', args, { cwd: dir, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      throw new Error('Vault protected keys require OpenSSL to create temporary certificates.');
    }
  }
  const keyArgs = ['-newkey', 'rsa:2048', '-nodes', '-sha256'];
  writeFileSync(join(dir, 'ca.conf'), [
    '[req]', 'distinguished_name=dn', '[dn]', '[ca]', 'basicConstraints=critical,CA:TRUE,pathlen:0',
    'keyUsage=critical,keyCertSign,cRLSign', 'subjectKeyIdentifier=hash',
  ].join('\n') + '\n');
  // LibreSSL can create -keyout files with the ambient umask (often 0644).
  const privateFile = name => writeFileSync(join(dir, name), '', { flag: 'wx', mode: 0o600 });
  privateFile('ca.key');
  openssl('req', '-config', 'ca.conf', '-x509', '-new', ...keyArgs, '-days', '1', '-extensions', 'ca',
    '-subj', '/CN=Notis Vault ' + randomBytes(8).toString('hex'), '-keyout', 'ca.key', '-out', 'ca.pem');
  const bundle = join(dir, 'bundle.pem');
  const roots = new Set(tls.getCACertificates?.('default') ?? tls.rootCertificates);
  for (const root of tls.getCACertificates?.('system') ?? []) roots.add(root);
  for (const file of new Set([process.env.NODE_EXTRA_CA_CERTS, process.env.SSL_CERT_FILE,
    process.env.REQUESTS_CA_BUNDLE, process.env.CURL_CA_BUNDLE, '/etc/ssl/certs/ca-certificates.crt', '/etc/ssl/cert.pem'])) {
    if (!file) continue;
    try { roots.add(readFileSync(file, 'utf8')); } catch { /* optional platform trust store */ }
  }
  roots.add(readFileSync(join(dir, 'ca.pem'), 'utf8'));
  // The macOS curl/LibreSSL loader rejects duplicate certificates. PEM
  // wrapping differs between Node, Keychain and the system CA file.
  const certs = new Set();
  for (const source of roots) {
    for (const cert of source.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) || []) {
      try { certs.add(new X509Certificate(cert).toString()); } catch { /* skip malformed optional roots */ }
    }
  }
  writeFileSync(bundle, [...certs].join('\n') + '\n', { mode: 0o600 });

  function leaf(host) {
    writeFileSync(join(dir, 'leaf.conf'), [
      'basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature',
      'authorityKeyIdentifier=keyid', 'subjectKeyIdentifier=hash',
      'extendedKeyUsage=serverAuth', 'subjectAltName=DNS:' + host,
    ].join('\n') + '\n');
    privateFile('leaf.key');
    try {
      openssl('req', '-config', 'ca.conf', '-new', ...keyArgs, '-subj', '/CN=Notis Vault',
        '-keyout', 'leaf.key', '-out', 'leaf.csr');
      const cert = openssl('x509', '-req', '-sha256', '-days', '1', '-in', 'leaf.csr', '-extfile', 'leaf.conf',
        '-CA', 'ca.pem', '-CAkey', 'ca.key', '-set_serial', '0x' + randomBytes(16).toString('hex'));
      return { cert, key: readFileSync(join(dir, 'leaf.key')) };
    } finally {
      rmSync(join(dir, 'leaf.key'), { force: true });
    }
  }
  return { bundle, leaf };
}

function relayOptions(proxy) {
  const headers = {};
  if (proxy.username || proxy.password) {
    const auth = decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password);
    headers['proxy-authorization'] = 'Basic ' + Buffer.from(auth).toString('base64');
  }
  return { hostname: proxy.hostname.replace(/^\[|\]$/g, ''), port: proxy.port || undefined, headers };
}

function wireTunnel(socket, upstream, head, pending) {
  if (socket.destroyed) return upstream.destroy();
  // A clean FIN can arrive while the other socket still has queued writes.
  socket.once('close', hadError => hadError ? upstream.destroy() : upstream.end());
  upstream.on('error', () => socket.destroy());
  upstream.once('close', hadError => hadError ? socket.destroy() : socket.end());
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  if (pending?.length) socket.write(pending);
  if (head.length) upstream.write(head);
  socket.pipe(upstream).pipe(socket);
}

function tunnel(socket, host, port, authority, head, relay) {
  if (!relay) {
    const upstream = net.connect(port, host, () => {
      socket.off('close', cancel);
      wireTunnel(socket, upstream, head);
    });
    const cancel = () => upstream.destroy();
    socket.once('close', cancel);
    upstream.on('error', () => socket.destroy());
    return;
  }
  const options = relayOptions(relay);
  const transport = relay.protocol === 'https:' ? https : http;
  const request = transport.request({
    ...options, method: 'CONNECT', path: authority, agent: false, timeout: 15000,
    headers: { ...options.headers, host: authority },
  });
  const cancel = () => request.destroy();
  socket.once('close', cancel);
  request.on('timeout', () => request.destroy());
  request.on('error', () => socket.destroy());
  request.once('connect', (res, upstream, pending) => {
    socket.off('close', cancel);
    if (res.statusCode !== 200) {
      upstream.destroy();
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    wireTunnel(socket, upstream, head, pending);
  });
  request.end();
}

// Ordinary absolute-form HTTP also needs to keep working when HTTP_PROXY is set.
function passHttp(req, res, relay, hosts, bypass) {
  const target = URL.parse(req.url);
  if (target?.protocol !== 'http:' || target.username || target.password || hosts.has(normalizeHost(target.hostname))) {
    res.writeHead(403).end();
    return;
  }
  if (bypass(normalizeHost(target.hostname), Number(target.port || 80))) relay = null;
  const destination = relay || target;
  const transport = destination.protocol === 'https:' ? https : http;
  const options = relayOptions(destination);
  const headers = { ...req.headers, host: target.host };
  delete headers['proxy-authorization'];
  delete headers['proxy-connection'];
  const upstream = transport.request({
    ...options, agent: false, method: req.method, headers: { ...headers, ...options.headers },
    path: relay ? target.href : target.pathname + target.search,
  }, response => {
    res.writeHead(response.statusCode, response.headers);
    response.on('error', () => res.destroy()).pipe(res);
  });
  res.once('close', () => upstream.destroy());
  upstream.on('error', () => res.headersSent ? res.destroy() : res.writeHead(502).end());
  req.pipe(upstream);
}

// A policy refusal says what to use instead. Everything else stays opaque.
const POLICY = {
  provider_write_not_allowed: 'This key cannot make this change. On Render, use `notis env` for settings, `notis render deploy` for an exact commit and `notis render job create` for a job.',
  provider_path_not_allowed: 'This key cannot open this address.',
  provider_check_unavailable: 'Notis could not check this address. Try again in a minute.',
};

function refusal(body) {
  let code;
  try { code = JSON.parse(body).error; } catch { /* Not a Notis refusal. */ }
  return JSON.stringify(Object.hasOwn(POLICY, code ?? '') ? { error: code, message: POLICY[code] } : { error: 'vault_proxy_refused' });
}

async function forward(runtime, api, host, req, res) {
  if (normalizeHost((req.headers.host || '').replace(/:443$/, '')) !== host ||
      !req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) {
    res.writeHead(403).end();
    return;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) {
      res.writeHead(413, { connection: 'close' }).end();
      return;
    }
    chunks.push(chunk);
  }
  const pairs = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const key = req.rawHeaders[i].toLowerCase();
    if (!HOP.has(key)) pairs.push([key, req.rawHeaders[i + 1]]);
  }
  const timeout = Math.max(runtime.timeoutMs || 0, 45000);
  await prepareRequestCredential(runtime, true, timeout);
  if (!runtime.jwt) throw new Error('Missing CLI credential');
  if (res.destroyed) return;
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  // An upstream 401 or redirect belongs to the provider. Never retry a write
  // or follow a Location with the CLI credential or forwarded request headers.
  const response = await fetch(api, {
    method: 'POST', redirect: 'manual', dispatcher: await deadlineDispatcher(),
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]),
    headers: {
      authorization: 'Bearer ' + runtime.jwt,
      'content-type': 'application/octet-stream',
      'x-notis-vault-target-url': 'https://' + host + req.url,
      'x-notis-vault-target-method': req.method,
      'x-notis-vault-target-headers': JSON.stringify(pairs),
    },
    body: Buffer.concat(chunks, size),
  });
  const metadata = response.headers.get('x-notis-vault-response-headers');
  const body = Buffer.from(await response.arrayBuffer());
  if (!metadata) {
    res.writeHead(response.ok ? 502 : response.status, { 'content-type': 'application/json' }).end(refusal(body));
    return;
  }
  for (const [key, value] of JSON.parse(metadata)) {
    if (!HOP.has(key.toLowerCase())) res.appendHeader(key, value);
  }
  res.writeHead(response.status).end(body);
}

function normalizeHost(host) {
  return host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

// Keep bypass rules inside the shim. A wildcard or suffix in the child's
// NO_PROXY could otherwise take a protected destination out of interception.
function parentBypass(raw) {
  const rules = raw.toLowerCase().split(/[\s,]+/).filter(Boolean).map(rule => {
    const [, name, port] = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(rule) || [null, rule];
    return { name: normalizeHost(name.replace(/^\*\./, '.')), port: Number(port) };
  });
  return (host, port) => rules.some(rule => (!rule.port || rule.port === port) &&
    (rule.name === '*' || host === rule.name || (rule.name.startsWith('.') && host.endsWith(rule.name))));
}

function parentProxy(raw) {
  if (!raw) return null;
  try {
    const proxy = new URL(raw.includes('://') ? raw : 'http://' + raw);
    if (!['http:', 'https:'].includes(proxy.protocol)) throw new Error();
    relayOptions(proxy); // Validate percent escapes before accepting connections.
    return proxy;
  } catch {
    throw new Error('Invalid Vault egress proxy. Use an HTTP or HTTPS proxy address.');
  }
}

export async function startVaultSwapProxy(runtime, payload) {
  const hosts = new Set(Object.values(payload.standin_hosts).flat());
  if (!hosts.size || [...hosts].some(h => typeof h !== 'string' || h.length > 253 ||
      !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z0-9][a-z0-9-]*$/.test(h))) throw new Error('Invalid protected Vault host.');
  if (payload.swap_proxy_path && payload.swap_proxy_path !== '/vault_proxy') throw new Error('Invalid Vault proxy path.');
  const api = new URL(runtime.apiBase + '/vault_proxy');
  // The Cloud adapter speaks both SOCKS5 and HTTP on the same socket.
  const all = process.env.all_proxy || process.env.ALL_PROXY;
  const fallback = /^socks5h?:\/\/127\.0\.0\.1:1080\/?$/i.test(all)
    ? 'http://127.0.0.1:1080' : all;
  const relay = parentProxy(process.env.https_proxy || process.env.HTTPS_PROXY ||
    process.env.http_proxy || process.env.HTTP_PROXY || fallback);
  const httpRelay = parentProxy(process.env.http_proxy || process.env.HTTP_PROXY) || relay;
  const bypass = parentBypass(process.env.no_proxy ?? process.env.NO_PROXY ?? '');
  const password = randomBytes(24).toString('hex');
  const authorization = 'Basic ' + Buffer.from('notis:' + password).toString('base64');
  const sockets = new Set();
  const endpoints = new Map();
  const server = http.createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== authorization) {
      res.writeHead(407, { 'proxy-authenticate': 'Basic realm="Vault"', connection: 'close' }).end();
      return;
    }
    passHttp(req, res, httpRelay, hosts, bypass);
  });
  let dir;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    process.off('exit', close);
    server.close();
    for (const socket of sockets) socket.destroy();
    endpoints.clear();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  // Before the child starts there is no signal forwarder yet.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  function interrupted(signal) {
    close();
    process.exit(128 + constants.signals[signal]);
  }
  process.once('exit', close);
  for (const signal of signals) process.once(signal, interrupted);
  try {
    dir = mkdtempSync(join(tmpdir(), 'notis-vault-'));
    chmodSync(dir, 0o700);
    const ca = certificateAuthority(dir);
    server.on('connection', socket => {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
      socket.once('close', () => sockets.delete(socket));
    });
    server.on('connect', (req, socket, head) => {
      if (req.headers['proxy-authorization'] !== authorization) {
        socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Vault"\r\n\r\n');
        return;
      }
      const match = /^(\[[0-9a-f:]+\]|[a-z0-9._-]+):(\d{1,5})$/i.exec(req.url);
      if (!match || !Number(match[2]) || Number(match[2]) > 65535) return socket.destroy();
      const host = normalizeHost(match[1]);
      const port = Number(match[2]);
      if (port !== 443 || !hosts.has(host)) {
        return tunnel(socket, host, port, req.url, head, bypass(host, port) ? null : relay);
      }
      try {
        if (!endpoints.has(host)) {
          const endpoint = https.createServer({ ...ca.leaf(host), ALPNProtocols: ['http/1.1'] }, (request, res) => {
            forward(runtime, api, host, request, res).catch(() => {
              if (res.headersSent) res.destroy();
              else res.writeHead(502).end();
            });
          });
          endpoints.set(host, endpoint);
        }
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) socket.unshift(head);
        endpoints.get(host).emit('connection', socket);
      } catch {
        socket.destroy();
      }
    });
    server.listen(0, LOOPBACK);
    await once(server, 'listening');
    // Deliver signals queued during synchronous certificate generation
    // before removing setup handlers and handing off to the child.
    await setImmediate();
    const url = 'http://notis:' + password + '@' + LOOPBACK + ':' + server.address().port;
    const local = [LOOPBACK, 'localhost', '::1', '[::1]'];
    const apiHost = normalizeHost(api.hostname);
    if ((!relay || bypass(apiHost, Number(api.port || (api.protocol === 'https:' ? 443 : 80)))) &&
        ![...hosts].some(h => h === apiHost || h.endsWith('.' + apiHost))) local.push(api.hostname);
    const noProxy = local.join(',');
    return {
      close,
      env: {
        HTTP_PROXY: url, HTTPS_PROXY: url, ALL_PROXY: url, http_proxy: url, https_proxy: url, all_proxy: url,
        NO_PROXY: noProxy, no_proxy: noProxy, NODE_USE_ENV_PROXY: '1',
        NODE_EXTRA_CA_CERTS: ca.bundle, SSL_CERT_FILE: ca.bundle, REQUESTS_CA_BUNDLE: ca.bundle, CURL_CA_BUNDLE: ca.bundle,
        // The boat CLI trusts neither the system store nor SSL_CERT_FILE behind a proxy.
        BOAT_CA_CERTIFICATE: ca.bundle,
      },
    };
  } catch (error) {
    close();
    throw error;
  } finally {
    for (const signal of signals) process.off(signal, interrupted);
  }
}
