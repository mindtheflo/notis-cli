// Unified Notis Machine Daemon (D4 + D5):
// - Runs identically on CLI Mac/Linux machines, Desktop, and dev servers.
// - Connects outbound WebSocket to `/ws/shell-bridge` using a revocable `notis_mach_...` token.
// - Executes local shell commands, forwards `acp_rpc` calls to the user-space `acp-controller`,
//   and hosts the authenticated `127.0.0.1` loopback fast-lane server (<50ms start, 60fps stream)
//   backed by a durable local journal + 1.5s coalesced async write-behind DB sync.

import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createConnection as createNetConnection } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

export const DAEMON_VERSION = '1.0.0';
export const DEFAULT_SYNC_COALESCE_MS = 1500;
const DEFAULT_EXEC_TIMEOUT_MS = 1_800_000;
const DEFAULT_MAX_OUTPUT_CHARS = 200_000;
const MAX_SYNC_BATCH_SIZE = 200;
const MAX_RECEIPT_CACHE_ENTRIES = 256;
const RECONNECT_BASE_DELAY_MS = 1500;
const RECONNECT_MAX_DELAY_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 20_000;

export const DEFAULT_MACHINE_CAPABILITIES = Object.freeze({
  shell: true,
  acp_controller: true,
  fast_lane: true,
  central_ai_proxy: true,
});

function sha256(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

/**
 * Derive the per-machine loopback fast-lane signing key shared between the backend
 * (which stores ``machine_token_hash = sha256(machineToken)``) and the local daemon.
 */
export function deriveFastLaneSigningKey(machineToken, computerId) {
  const tokenHash = sha256(machineToken);
  return createHmac('sha256', tokenHash).update(`notis-fast-lane-v1:${computerId}`).digest('hex');
}

function stableShellRequestDigest(action) {
  const payload = {
    commands: Array.isArray(action?.commands) ? action.commands : [],
    working_directory: action?.working_directory ?? null,
    timeout_ms: action?.timeout_ms ?? null,
    max_output_length: action?.max_output_length ?? null,
  };
  return sha256(JSON.stringify(payload));
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function isAllowedLoopbackOrigin(origin) {
  // Non-browser loopback callers omit Origin; sandboxed iframes send literal 'null' and must be rejected.
  if (origin === undefined || origin === '') return true;
  if (origin === 'null') return false;
  if (origin.startsWith('notis-app://')) return true;
  try {
    const parsed = new URL(origin);
    if (isLoopbackHost(parsed.hostname)) return true;
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:' && (host === 'app.notis.ai' || host === 'app-nightly.notis.ai' || host === 'app-beta.notis.ai' || host.endsWith('.notis.ai'))) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function buildBridgeWebSocketUrl(apiBase) {
  const normalized = String(apiBase || '').trim().replace(/\/+$/, '');
  if (!normalized) {
    throw new Error('api_base is required to connect machine daemon');
  }
  if (normalized.startsWith('https://')) {
    return `wss://${normalized.slice('https://'.length)}/ws/shell-bridge`;
  }
  if (normalized.startsWith('http://')) {
    const parsed = new URL(normalized);
    if (!isLoopbackHost(parsed.hostname)) {
      throw new Error(`Refusing insecure ws:// bridge URL for non-loopback host: ${parsed.hostname}`);
    }
    return `ws://${normalized.slice('http://'.length)}/ws/shell-bridge`;
  }
  if (normalized.startsWith('ws://') || normalized.startsWith('wss://')) {
    return normalized.endsWith('/ws/shell-bridge') ? normalized : `${normalized}/ws/shell-bridge`;
  }
  return `wss://${normalized}/ws/shell-bridge`;
}

/**
 * Durable local write-behind event journal (D5).
 *
 * Appends same-device turn events locally so the hot path never blocks on remote DB writes,
 * coalesces progress snapshots to at most one sync batch per `coalesceMs` (default 1.5s),
 * and retires records only after the backend explicitly ACKs their `event_id`.
 */
export class DurableEventJournal {
  constructor({ filePath, coalesceMs = DEFAULT_SYNC_COALESCE_MS, syncBatch = null } = {}) {
    this.filePath = filePath || null;
    this.coalesceMs = Math.max(50, Number(coalesceMs) || DEFAULT_SYNC_COALESCE_MS);
    this.syncBatch = syncBatch;
    this.pending = new Map();
    this.ackedCount = 0;
    this.lastSyncAt = null;
    this.lastError = null;
    this._timer = null;
    this._flushing = false;
    this._needsAnotherFlush = false;
    this._lastSnapshotDiskWriteAt = 0;
    this._loadFromDisk();
  }

  _loadFromDisk() {
    if (!this.filePath || !existsSync(this.filePath)) return;
    try {
      const lines = readFileSync(this.filePath, 'utf8').split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        const entry = JSON.parse(line);
        if (entry?.op === 'append' && entry.event?.event_id) {
          if (entry.event.type === 'progress_snapshot' && entry.event.turn_id) {
            for (const [existingId, existing] of this.pending.entries()) {
              if (existing.type === 'progress_snapshot' && existing.turn_id === entry.event.turn_id) {
                this.pending.delete(existingId);
              }
            }
          }
          this.pending.set(entry.event.event_id, entry.event);
        } else if (entry?.op === 'ack' && Array.isArray(entry.event_ids)) {
          for (const id of entry.event_ids) {
            this.pending.delete(id);
          }
        }
      }
    } catch {
      // Corrupt partial trailing line is ignored; remaining records stay intact.
    }
  }

  _persist(record) {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  }

  _compactDisk() {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const lines = [];
    for (const event of this.pending.values()) {
      lines.push(JSON.stringify({ op: 'append', event }));
    }
    writeFileSync(temp, lines.length ? `${lines.join('\n')}\n` : '', { mode: 0o600 });
    renameSync(temp, this.filePath);
  }

  enqueue(event) {
    const normalized = {
      event_id: event.event_id || `evt_${randomUUID().replace(/-/g, '')}`,
      type: event.type || 'progress_snapshot',
      thread_id: event.thread_id || null,
      turn_id: event.turn_id || null,
      turn_epoch: Number.isInteger(event.turn_epoch) ? event.turn_epoch : 0,
      payload: event.payload ?? {},
      created_at: event.created_at || new Date().toISOString(),
    };

    // Coalesce repeated progress_snapshot events for the same turn so background DB writes
    // stay bounded (<= 1 snapshot per coalescing window per active turn).
    if (normalized.type === 'progress_snapshot' && normalized.turn_id) {
      for (const [existingId, existing] of this.pending.entries()) {
        if (existing.type === 'progress_snapshot' && existing.turn_id === normalized.turn_id) {
          this.pending.delete(existingId);
        }
      }
    }

    this.pending.set(normalized.event_id, normalized);
    // Durable turn boundaries hit disk immediately; high-frequency progress snapshots coalesce in memory
    // and write to disk at most once per 250ms so 60fps streaming never stalls on synchronous disk I/O.
    if (normalized.type !== 'progress_snapshot') {
      this._persist({ op: 'append', event: normalized });
    } else {
      const now = Date.now();
      if (now - this._lastSnapshotDiskWriteAt >= 250) {
        this._lastSnapshotDiskWriteAt = now;
        this._persist({ op: 'append', event: normalized });
      }
    }
    this._scheduleFlush(normalized.type === 'turn_completed');
    return normalized;
  }

  _scheduleFlush(immediate = false) {
    if (!this.syncBatch || this.pending.size === 0) return;
    if (immediate) {
      if (this._timer) {
        clearTimeout(this._timer);
        this._timer = null;
      }
      void this.flush();
      return;
    }
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      void this.flush();
    }, this.coalesceMs);
    this._timer.unref?.();
  }

  async flush() {
    if (!this.syncBatch || this.pending.size === 0) {
      return { acked: [], pending: this.pending.size };
    }
    if (this._flushing) {
      this._needsAnotherFlush = true;
      return { acked: [], pending: this.pending.size };
    }
    this._flushing = true;
    const batch = Array.from(this.pending.values()).slice(0, MAX_SYNC_BATCH_SIZE);
    let syncFailed = false;
    try {
      const result = await this.syncBatch(batch);
      const ackedIds = Array.isArray(result?.acked_ids)
        ? result.acked_ids
        : Array.isArray(result?.acked)
          ? result.acked
          : [];
      const retired = [];
      for (const id of ackedIds) {
        if (this.pending.delete(id)) {
          retired.push(id);
        }
      }
      if (retired.length > 0) {
        this.ackedCount += retired.length;
        this.lastSyncAt = new Date().toISOString();
        this.lastError = null;
        if (this.pending.size === 0) {
          this._compactDisk();
        } else {
          this._persist({ op: 'ack', event_ids: retired });
        }
      }
      return { acked: retired, pending: this.pending.size };
    } catch (error) {
      syncFailed = true;
      this.lastError = String(error?.message || error);
      // Keep records durable and retry on next coalesced cycle (no dead ends).
      if (!this._timer) {
        this._timer = setTimeout(() => {
          this._timer = null;
          void this.flush();
        }, Math.min(this.coalesceMs * 2, 10_000));
        this._timer.unref?.();
      }
      return { acked: [], pending: this.pending.size, error: this.lastError };
    } finally {
      this._flushing = false;
      if (!syncFailed && (this._needsAnotherFlush || this.pending.size > 0) && !this._timer) {
        this._needsAnotherFlush = false;
        this._scheduleFlush(false);
      }
    }
  }

  status() {
    return {
      pending: this.pending.size,
      acked: this.ackedCount,
      last_sync_at: this.lastSyncAt,
      last_error: this.lastError,
    };
  }

  close() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }
}

/**
 * Send one JSON-RPC envelope over a Unix domain socket to the local user-space `acp-controller`.
 */
export function callUnixAcpSocket(socketPath, payload, { timeoutMs = 25_000 } = {}) {
  const encoded = Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8');
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = createNetConnection(socketPath);
    let buffer = Buffer.alloc(0);
    let settled = false;
    socket.setTimeout(timeoutMs, () => {
      socket.destroy(new Error('acp_socket_timeout'));
    });
    socket.once('connect', () => socket.write(encoded));
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const newline = buffer.indexOf(10);
      if (newline >= 0 && !settled) {
        settled = true;
        try {
          resolvePromise(JSON.parse(buffer.subarray(0, newline).toString('utf8')));
        } catch {
          rejectPromise(new Error('acp_socket_invalid_json'));
        }
        socket.destroy();
      }
    });
    socket.once('error', (error) => {
      if (!settled) {
        settled = true;
        rejectPromise(error);
      }
    });
    socket.once('close', () => {
      if (!settled) {
        settled = true;
        rejectPromise(new Error('acp_socket_closed'));
      }
    });
  });
}

function escapeSeatbeltPath(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function canonicalDirPath(dir) {
  const resolved = resolve(String(dir || tmpdir()));
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isPathInsideRoot(candidatePath, rootPath) {
  const cand = canonicalDirPath(candidatePath);
  const root = canonicalDirPath(rootPath);
  if (cand === root) return true;
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return cand.startsWith(prefix);
}

function buildMacSeatbeltProfile(sandboxRoot) {
  const canonicalRoot = canonicalDirPath(sandboxRoot);
  const canonicalTmp = canonicalDirPath(tmpdir());
  const writableRoots = Array.from(new Set([
    canonicalRoot,
    resolve(sandboxRoot),
    canonicalTmp,
    resolve(tmpdir()),
    '/tmp',
    '/private/tmp',
    '/var/folders',
    '/private/var/folders',
  ]));
  const writeRules = writableRoots
    .map((dir) => `  (subpath "${escapeSeatbeltPath(dir)}")`)
    .join('\n');
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty")',
    writeRules,
    ')',
  ].join('\n');
}

/**
 * Signal a shell command and everything it started. POSIX shell children run in their own
 * process group (spawned with `detached`), so a cancel or timeout reaches the command the
 * shell forked too: dash (`/bin/sh` on Linux) forks `sleep 5` instead of exec'ing it, and
 * killing only the shell left the grandchild holding the output pipe until it exited.
 */
export function killShellCommandTree(child, signal = 'SIGTERM') {
  if (!child) return;
  if (process.platform !== 'win32' && child.pid && child._notisProcessGroup) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Group already gone, or not a group leader: fall back to the direct child.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Ignore already-exited process.
  }
}

function isAllowedSandboxedWorkingDirectory(cwd, sandboxRoot) {
  const allowedRoots = [sandboxRoot, tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
  return allowedRoots.some((root) => isPathInsideRoot(cwd, root));
}

function runSingleShellCommand(command, { cwd, sandboxRoot, env, timeoutMs, maxOutputChars, privilegeMode = 'sandboxed', onChunk, registerChild, isCancelled }) {
  return new Promise((resolvePromise) => {
    const effectiveSandboxRoot = sandboxRoot || cwd;
    const shell = process.platform === 'win32'
      ? (process.env.ComSpec || 'cmd.exe')
      : '/bin/sh';
    // Non-login shell avoids slow interactive rc/profile initialization (~150-400ms on macOS)
    // and keeps same-device local command start latency well below 50ms.
    let spawnBin = shell;
    let spawnArgs = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command];
    if (privilegeMode === 'sandboxed') {
      if (!isAllowedSandboxedWorkingDirectory(cwd, effectiveSandboxRoot)) {
        resolvePromise({
          stdout: '',
          stderr: `sandbox_working_directory_outside_root: working_directory '${cwd}' is outside sandbox root '${effectiveSandboxRoot}'.`,
          outcome: { type: 'exit', exit_code: 126 },
        });
        return;
      }
      if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
        spawnBin = '/usr/bin/sandbox-exec';
        spawnArgs = ['-p', buildMacSeatbeltProfile(effectiveSandboxRoot), shell, '-c', command];
      } else {
        resolvePromise({
          stdout: '',
          stderr: 'sandbox_unavailable_use_full_access: OS sandbox is unavailable on this host; switch privilege_mode to full_access to execute shell commands.',
          outcome: { type: 'exit', exit_code: 126 },
        });
        return;
      }
    }
    const child = spawn(spawnBin, spawnArgs, {
      cwd,
      env: { ...process.env, ...(env || {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      // Own process group on POSIX so cancel and timeout reach what the shell started.
      detached: process.platform !== 'win32',
    });
    if (process.platform !== 'win32') child._notisProcessGroup = true;
    registerChild?.(child);

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const appendLimited = (current, chunk) => {
      if (current.length >= maxOutputChars) return current;
      const remaining = maxOutputChars - current.length;
      return current + chunk.slice(0, remaining);
    };

    child.stdout.on('data', (buf) => {
      const text = buf.toString('utf8');
      stdout = appendLimited(stdout, text);
      onChunk?.('stdout', text);
    });
    child.stderr.on('data', (buf) => {
      const text = buf.toString('utf8');
      stderr = appendLimited(stderr, text);
      onChunk?.('stderr', text);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killShellCommandTree(child, 'SIGTERM');
      setTimeout(() => {
        killShellCommandTree(child, 'SIGKILL');
      }, 3000).unref?.();
    }, timeoutMs);
    timer.unref?.();

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ stdout, stderr, outcome });
    };

    child.once('error', (error) => {
      stderr = appendLimited(stderr, String(error?.message || error));
      finish({ type: 'exit', exit_code: 127 });
    });
    child.once('close', (code) => {
      if (timedOut) {
        finish({ type: 'timeout' });
      } else if (isCancelled?.()) {
        finish({ type: 'exit', exit_code: 130 });
      } else {
        finish({ type: 'exit', exit_code: code ?? 1 });
      }
    });
  });
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Verify a short-lived HMAC-signed fast-lane lease token (`fl1.<payload_b64>.<sig_b64>`).
 */
export function verifyFastLaneLease(token, { secret, expectedComputerId, nowMs = Date.now() }) {
  if (typeof token !== 'string' || !secret) return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'fl1') return null;
  const [, payloadB64, sigB64] = parts;
  const expectedSig = createHmac('sha256', secret).update(`fl1.${payloadB64}`).digest('base64url');
  if (!safeEqual(sigB64, expectedSig)) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!claims || typeof claims !== 'object') return null;
  if (expectedComputerId && claims.computer_id !== expectedComputerId) return null;
  // Fail closed: require an explicit, finite, unexpired exp claim.
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp * 1000 <= nowMs) {
    return null;
  }
  return claims;
}

/**
 * Localhost fast-lane HTTP + NDJSON streaming server (`127.0.0.1:<port>`).
 *
 * Allows Portal/Electron on the same computer to start turns in <50ms and stream output
 * frames at 60fps (<16ms) while the DurableEventJournal syncs asynchronously in the background.
 */
export class LocalFastLaneServer {
  constructor({
    computerId,
    loopbackSecret,
    journal,
    acpRpcHandler = null,
    port = 0,
    capabilities = DEFAULT_MACHINE_CAPABILITIES,
    privilegeMode = 'sandboxed',
    defaultWorkingDirectory = null,
  }) {
    this.computerId = computerId;
    this.loopbackSecret = loopbackSecret || randomBytes(32).toString('base64url');
    this.journal = journal;
    this.acpRpcHandler = acpRpcHandler;
    this.requestedPort = Number.isInteger(port) && port >= 0 ? port : 0;
    this.capabilities = { ...DEFAULT_MACHINE_CAPABILITIES, ...(capabilities || {}) };
    this.privilegeMode = privilegeMode;
    this.defaultWorkingDirectory = defaultWorkingDirectory || tmpdir();
    this.startedAt = Date.now();
    this.server = null;
    this.port = null;
    this.threadEpochs = new Map();
    this._verifiedLeaseCache = new Map();
  }

  _corsHeaders(req) {
    const origin = req.headers.origin;
    const allowed = isAllowedLoopbackOrigin(origin);
    const headers = {
      'Cache-Control': 'no-store',
      'X-Notis-Computer-Id': this.computerId,
    };
    if (allowed && origin) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type, X-Notis-Fast-Lane-Lease';
    }
    return { allowed, headers };
  }

  _verifyCachedLease(token) {
    const now = Date.now();
    const cached = this._verifiedLeaseCache.get(token);
    if (cached) {
      if (typeof cached.exp !== 'number' || !Number.isFinite(cached.exp) || cached.exp * 1000 <= now) {
        this._verifiedLeaseCache.delete(token);
        return null;
      }
      return cached;
    }
    const claims = verifyFastLaneLease(token, {
      secret: this.loopbackSecret,
      expectedComputerId: this.computerId,
      nowMs: now,
    });
    if (claims) {
      if (this._verifiedLeaseCache.size >= 64) {
        this._verifiedLeaseCache.delete(this._verifiedLeaseCache.keys().next().value);
      }
      this._verifiedLeaseCache.set(token, claims);
    }
    return claims;
  }

  _authenticate(req) {
    const leaseHeader = String(req.headers['x-notis-fast-lane-lease'] || '').trim();
    if (leaseHeader) {
      const claims = this._verifyCachedLease(leaseHeader);
      if (claims) return { ok: true, claims };
    }
    const auth = String(req.headers.authorization || '').trim();
    if (auth.toLowerCase().startsWith('bearer ')) {
      const token = auth.slice(7).trim();
      if (safeEqual(token, this.loopbackSecret)) {
        return { ok: true, claims: { computer_id: this.computerId } };
      }
      const claims = this._verifyCachedLease(token);
      if (claims) return { ok: true, claims };
    }
    return { ok: false, claims: null };
  }

  async _readJson(req) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > 2 * 1024 * 1024) {
        throw new Error('request_body_too_large');
      }
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    return raw ? JSON.parse(raw) : {};
  }

  async start() {
    if (this.server) return this.port;
    this.server = createHttpServer((req, res) => {
      void this._handleRequest(req, res).catch((error) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: String(error?.message || error) }));
        } else if (!res.writableEnded) {
          res.end();
        }
      });
    });
    await new Promise((resolvePromise, rejectPromise) => {
      this.server.once('error', rejectPromise);
      this.server.listen(this.requestedPort, '127.0.0.1', () => {
        this.server.off('error', rejectPromise);
        const addr = this.server.address();
        this.port = typeof addr === 'object' && addr ? addr.port : this.requestedPort;
        resolvePromise();
      });
    });
    return this.port;
  }

  async stop() {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise((resolvePromise) => srv.close(() => resolvePromise()));
  }

  async _handleRequest(req, res) {
    const { allowed, headers } = this._corsHeaders(req);
    if (!allowed) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'origin_not_allowed' }));
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        computer_id: this.computerId,
        daemon_version: DAEMON_VERSION,
        capabilities: this.capabilities,
        fast_lane_port: this.port,
        uptime_ms: Date.now() - this.startedAt,
        journal: this.journal.status(),
      }));
      return;
    }

    const auth = this._authenticate(req);
    if (!auth.ok) {
      res.writeHead(401, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'fast_lane_auth_required' }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/journal/status') {
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...this.journal.status() }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/acp') {
      const body = await this._readJson(req);
      if (!this.acpRpcHandler) {
        res.writeHead(501, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'acp_controller_not_configured' }));
        return;
      }
      const reply = await this.acpRpcHandler(body);
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: reply }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/turns/start') {
      const startedMonotonic = performance.now();
      const body = await this._readJson(req);
      const threadId = String(body.thread_id || '').trim() || `local_${randomUUID()}`;
      const turnId = String(body.turn_id || '').trim() || `turn_${randomUUID()}`;
      const requestedEpoch = Number.isInteger(body.turn_epoch) ? body.turn_epoch : 0;
      const currentEpoch = this.threadEpochs.get(threadId) ?? -1;

      if (requestedEpoch < currentEpoch) {
        res.writeHead(409, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: false,
          error: 'stale_turn_epoch',
          current_epoch: currentEpoch,
          requested_epoch: requestedEpoch,
        }));
        return;
      }
      const nextEpoch = Math.max(requestedEpoch, currentEpoch + 1);
      this.threadEpochs.set(threadId, nextEpoch);

      const commands = Array.isArray(body.commands)
        ? body.commands.map(String).filter(Boolean)
        : (typeof body.command === 'string' && body.command.trim() ? [body.command.trim()] : []);
      const cwd = typeof body.working_directory === 'string' && body.working_directory.trim()
        ? resolve(body.working_directory.trim())
        : this.defaultWorkingDirectory;

      // Disable Nagle's algorithm so small streaming NDJSON deltas flush immediately (<16ms).
      req.socket?.setNoDelay?.(true);
      res.writeHead(200, {
        ...headers,
        'Content-Type': 'application/x-ndjson',
        'X-Accel-Buffering': 'no',
      });
      const emit = (frame) => {
        if (!res.writableEnded) {
          res.write(`${JSON.stringify(frame)}\n`);
        }
      };

      const startLatencyMs = Math.round((performance.now() - startedMonotonic) * 100) / 100;
      emit({
        type: 'turn_started',
        thread_id: threadId,
        turn_id: turnId,
        turn_epoch: nextEpoch,
        computer_id: this.computerId,
        start_latency_ms: startLatencyMs,
        fast_lane: true,
      });

      // Persist asynchronously in local durable journal — zero blocking remote DB round-trip!
      this.journal.enqueue({
        type: 'turn_started',
        thread_id: threadId,
        turn_id: turnId,
        turn_epoch: nextEpoch,
        payload: {
          computer_id: this.computerId,
          commands,
          prompt: body.prompt ?? null,
          start_latency_ms: startLatencyMs,
        },
      });

      const outputs = [];
      let accumulatedText = '';
      for (const command of commands) {
        const result = await runSingleShellCommand(command, {
          cwd,
          sandboxRoot: this.defaultWorkingDirectory,
          env: body.env,
          privilegeMode: this.privilegeMode,
          timeoutMs: Math.min(Number(body.timeout_ms) || DEFAULT_EXEC_TIMEOUT_MS, DEFAULT_EXEC_TIMEOUT_MS),
          maxOutputChars: Math.min(Number(body.max_output_length) || DEFAULT_MAX_OUTPUT_CHARS, DEFAULT_MAX_OUTPUT_CHARS),
          onChunk: (stream, text) => {
            accumulatedText += text;
            emit({
              type: 'output_delta',
              thread_id: threadId,
              turn_id: turnId,
              stream,
              text,
              ts_ms: Date.now(),
            });
            this.journal.enqueue({
              type: 'progress_snapshot',
              thread_id: threadId,
              turn_id: turnId,
              turn_epoch: nextEpoch,
              payload: { output_chars: accumulatedText.length },
            });
          },
        });
        outputs.push(result);
      }

      const totalLatencyMs = Math.round((performance.now() - startedMonotonic) * 100) / 100;
      const completedPayload = {
        computer_id: this.computerId,
        output: outputs,
        total_latency_ms: totalLatencyMs,
        start_latency_ms: startLatencyMs,
      };
      this.journal.enqueue({
        type: 'turn_completed',
        thread_id: threadId,
        turn_id: turnId,
        turn_epoch: nextEpoch,
        payload: completedPayload,
      });

      emit({
        type: 'turn_completed',
        thread_id: threadId,
        turn_id: turnId,
        turn_epoch: nextEpoch,
        ...completedPayload,
      });
      res.end();
      return;
    }

    res.writeHead(404, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not_found' }));
  }
}

/**
 * Unified Notis Machine Daemon.
 */
export class NotisMachineDaemon {
  constructor({
    apiBase,
    machineToken,
    computerId,
    computerName,
    registrationSource = 'cli',
    privilegeMode = 'sandboxed',
    capabilities = DEFAULT_MACHINE_CAPABILITIES,
    fastLaneEnabled = true,
    fastLanePort = 0,
    loopbackSecret = null,
    journalPath = null,
    acpSocketPath = null,
    acpRpcHandler = null,
    syncBatch = null,
    defaultWorkingDirectory = null,
    webSocketFactory = null,
    onStateChange = null,
    logger = null,
  }) {
    this.apiBase = String(apiBase || '').trim().replace(/\/+$/, '');
    this.machineToken = String(machineToken || '').trim();
    this.computerId = String(computerId || '').trim();
    this.computerName = String(computerName || 'Computer').trim();
    this.registrationSource = registrationSource;
    this.privilegeMode = privilegeMode;
    this.capabilities = { ...DEFAULT_MACHINE_CAPABILITIES, ...(capabilities || {}) };
    this.fastLaneEnabled = fastLaneEnabled !== false;
    this.acpSocketPath = acpSocketPath || null;
    this.acpRpcHandler = acpRpcHandler || (acpSocketPath ? (payload) => callUnixAcpSocket(acpSocketPath, payload) : null);
    this.defaultWorkingDirectory = defaultWorkingDirectory || tmpdir();
    this.webSocketFactory = webSocketFactory || ((url, opts) => new globalThis.WebSocket(url, opts));
    this.onStateChange = onStateChange;
    this.logger = logger || (() => {});

    this.journal = new DurableEventJournal({
      filePath: journalPath,
      syncBatch: syncBatch || ((events) => this._defaultSyncBatch(events)),
    });
    this.fastLane = this.fastLaneEnabled
      ? new LocalFastLaneServer({
        computerId: this.computerId,
        loopbackSecret: loopbackSecret || deriveFastLaneSigningKey(this.machineToken, this.computerId),
        journal: this.journal,
        acpRpcHandler: this.acpRpcHandler,
        port: fastLanePort,
        capabilities: this.capabilities,
        privilegeMode: this.privilegeMode,
        defaultWorkingDirectory: this.defaultWorkingDirectory,
      })
      : null;

    this.socket = null;
    this.state = 'stopped';
    this.stopping = false;
    this.reconnectAttempts = 0;
    this._reconnectTimer = null;
    this._heartbeatTimer = null;
    this._activeChildren = new Map();
    this._activeDurableRuns = new Map();
    this._receiptCache = new Map();
  }

  _setState(next) {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange?.(next);
  }

  get localEndpointPort() {
    return this.fastLane?.port ?? null;
  }

  get loopbackSecret() {
    return this.fastLane?.loopbackSecret ?? null;
  }

  async _defaultSyncBatch(events) {
    if (!this.apiBase || !this.machineToken) {
      return { acked_ids: [] };
    }
    const response = await fetch(`${this.apiBase}/portal_environments/sync_events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.machineToken}`,
      },
      body: JSON.stringify({
        computer_id: this.computerId,
        events,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`sync_events_http_${response.status}`);
    }
    return response.json();
  }

  _buildHeaders() {
    return {
      Authorization: `Bearer ${this.machineToken}`,
      'X-Notis-Platform': process.platform,
      'X-Notis-Computer-Id': this.computerId,
      'X-Notis-Computer-Name': encodeURIComponent(this.computerName),
      'X-Notis-Registration-Source': this.registrationSource,
      'X-Notis-Privilege-Mode': this.privilegeMode,
      'X-Notis-Capabilities': JSON.stringify(this.capabilities),
      'X-Notis-Daemon-Version': DAEMON_VERSION,
      ...(this.localEndpointPort ? { 'X-Notis-Local-Port': String(this.localEndpointPort) } : {}),
    };
  }

  async start() {
    this.stopping = false;
    if (this.fastLane) {
      await this.fastLane.start();
    }
    await this._connect();
    return {
      computer_id: this.computerId,
      local_endpoint_port: this.localEndpointPort,
      state: this.state,
    };
  }

  async stop() {
    this.stopping = true;
    this._clearTimers();
    for (const child of this._activeChildren.values()) {
      killShellCommandTree(child, 'SIGTERM');
    }
    this._activeChildren.clear();
    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      try {
        sock.close(1000, 'daemon_stopped');
      } catch {
        // Ignore.
      }
    }
    await this.journal.flush().catch(() => {});
    this.journal.close();
    if (this.fastLane) {
      await this.fastLane.stop();
    }
    this._setState('stopped');
  }

  _clearTimers() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }

  _sendJson(payload) {
    if (!this.socket || this.socket.readyState !== 1) return false;
    this.socket.send(JSON.stringify(payload));
    return true;
  }

  _sendComputerStatus() {
    this._sendJson({
      type: 'computer_status',
      computer_id: this.computerId,
      name: this.computerName,
      computer_name: this.computerName,
      idle_seconds: 0,
      approval_required: this.privilegeMode === 'sandboxed',
      registration_source: this.registrationSource,
      privilege_mode: this.privilegeMode,
      local_endpoint_port: this.localEndpointPort,
      daemon_version: DAEMON_VERSION,
      capabilities: this.capabilities,
    });
  }

  _handleFatalRevocation() {
    this.stopping = true;
    this._clearTimers();
    if (this.fastLane) {
      void this.fastLane.stop().catch(() => {});
    }
    this._setState('revoked');
  }

  async _connect() {
    if (this.stopping) return;
    this._setState('connecting');
    const wsUrl = buildBridgeWebSocketUrl(this.apiBase);
    const headers = this._buildHeaders();

    await new Promise((resolvePromise, rejectPromise) => {
      let opened = false;
      const socket = this.webSocketFactory(wsUrl, { headers });
      this.socket = socket;

      const onOpen = () => {
        opened = true;
        this.reconnectAttempts = 0;
        this._setState('connected');
        this._sendComputerStatus();
        this._heartbeatTimer = setInterval(() => {
          this._sendJson({ type: 'ping', ts: Date.now() });
        }, HEARTBEAT_INTERVAL_MS);
        this._heartbeatTimer.unref?.();
        resolvePromise();
      };

      const onMessage = (event) => {
        const raw = typeof event === 'string'
          ? event
          : typeof event?.data === 'string'
            ? event.data
            : Buffer.isBuffer(event?.data)
              ? event.data.toString('utf8')
              : String(event?.data ?? event ?? '');
        void this._handleMessage(raw).catch((err) => {
          this.logger('daemon_message_error', String(err?.message || err));
        });
      };

      const onClose = (event) => {
        const code = typeof event === 'number' ? event : Number(event?.code ?? 1006);
        this._clearTimers();
        if (this.socket === socket) {
          this.socket = null;
        }
        if (code === 1008) {
          // Revoked token or feature flag disabled: halt fast lane and stop reconnecting even pre-open.
          this._handleFatalRevocation();
          if (!opened) {
            rejectPromise(new Error('bridge_revoked_1008'));
          }
          return;
        }
        if (!opened) {
          this._setState('disconnected');
          rejectPromise(new Error(`bridge_closed_${code}`));
          return;
        }
        if (this.stopping) {
          this._setState('stopped');
          return;
        }
        this._setState('disconnected');
        this._scheduleReconnect();
      };

      const onError = (event) => {
        const message = String(event?.error?.message || event?.message || 'websocket_error');
        this.logger('daemon_ws_error', message);
        if (/\b(401|403)\b/.test(message)) {
          this._handleFatalRevocation();
        }
        if (!opened) {
          rejectPromise(new Error(message));
        }
      };

      if (typeof socket.addEventListener === 'function') {
        socket.addEventListener('open', onOpen);
        socket.addEventListener('message', onMessage);
        socket.addEventListener('close', onClose);
        socket.addEventListener('error', onError);
      } else if (typeof socket.on === 'function') {
        socket.on('open', onOpen);
        socket.on('message', onMessage);
        socket.on('close', (code) => onClose({ code }));
        socket.on('error', onError);
      }
    });
  }

  _scheduleReconnect() {
    if (this.stopping || this._reconnectTimer) return;
    const delay = Math.min(RECONNECT_BASE_DELAY_MS * (2 ** this.reconnectAttempts), RECONNECT_MAX_DELAY_MS);
    this.reconnectAttempts += 1;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      void this._connect().catch(() => {
        if (!this.stopping) this._scheduleReconnect();
      });
    }, delay);
    this._reconnectTimer.unref?.();
  }

  async _handleMessage(raw) {
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    if (!payload || typeof payload !== 'object') return;

    if (payload.type === 'ping') {
      this._sendJson({ type: 'pong' });
      return;
    }

    if (payload.type === 'bridge_capabilities') {
      if (payload.privilege_mode === 'sandboxed' || payload.privilege_mode === 'full_access') {
        this._applyPrivilegeMode(payload.privilege_mode);
      }
      this._sendComputerStatus();
      return;
    }

    if (payload.type === 'computer_config') {
      if (payload.privilege_mode === 'sandboxed' || payload.privilege_mode === 'full_access') {
        this._applyPrivilegeMode(payload.privilege_mode);
      }
      this._sendComputerStatus();
      return;
    }

    if (payload.type === 'exec_ack') {
      if (typeof payload.request_id === 'string') {
        const existing = this._receiptCache.get(payload.request_id);
        const expectedDigest = typeof payload.receipt_digest === 'string' && payload.receipt_digest.trim()
          ? payload.receipt_digest.trim()
          : null;
        if (existing && (!expectedDigest || existing.receipt_digest === expectedDigest)) {
          this._receiptCache.delete(payload.request_id);
        }
      }
      return;
    }

    if (payload.type === 'cancel' || payload.type === 'exec_cancel') {
      const reqId = String(payload.request_id || '');
      const callId = String(payload.call_id || reqId);
      const activeRun = this._activeDurableRuns.get(reqId);
      if (activeRun) activeRun.cancelled = true;
      const child = this._activeChildren.get(reqId);
      if (child) {
        killShellCommandTree(child, 'SIGTERM');
        this._activeChildren.delete(reqId);
      }
      if (payload.type === 'exec_cancel' && !activeRun) {
        const cached = this._receiptCache.get(reqId);
        if (cached) {
          this._sendJson(cached);
        } else {
          this._sendJson({ type: 'result', request_id: reqId, call_id: callId, state_unavailable: true });
        }
      }
      return;
    }

    if (payload.type === 'exec_start') {
      void this._handleDurableExec(payload, false);
      return;
    }

    if (payload.type === 'exec_attach') {
      void this._handleDurableExec(payload, true);
      return;
    }

    if (payload.type === 'acp_rpc') {
      const requestId = String(payload.request_id || randomUUID());
      if (!this.acpRpcHandler) {
        this._sendJson({
          type: 'result',
          kind: 'acp_rpc',
          request_id: requestId,
          status: 'error',
          error: 'acp_controller_not_configured',
        });
        return;
      }
      try {
        const result = await this.acpRpcHandler(payload.envelope ?? payload.rpc ?? {});
        this._sendJson({
          type: 'result',
          kind: 'acp_rpc',
          request_id: requestId,
          status: 'ok',
          output: result,
        });
      } catch (error) {
        this._sendJson({
          type: 'result',
          kind: 'acp_rpc',
          request_id: requestId,
          status: 'error',
          error: String(error?.message || error),
        });
      }
      return;
    }

    if (payload.type === 'exec') {
      await this._handleExec(payload);
    }
  }

  _applyPrivilegeMode(nextMode) {
    if (nextMode !== 'sandboxed' && nextMode !== 'full_access') return;
    this.privilegeMode = nextMode;
    if (this.fastLane) {
      this.fastLane.privilegeMode = nextMode;
    }
  }

  _storeReceipt(requestId, reply) {
    if (this._receiptCache.size >= MAX_RECEIPT_CACHE_ENTRIES) {
      this._receiptCache.delete(this._receiptCache.keys().next().value);
    }
    this._receiptCache.set(requestId, reply);
  }

  async _handleDurableExec(payload, attachOnly) {
    const requestId = String(payload.request_id || '');
    const callId = String(payload.call_id || requestId);
    const action = payload.action && typeof payload.action === 'object' ? payload.action : {};
    const requestDigest = String(payload.durable_request_digest || stableShellRequestDigest(action));

    const cached = this._receiptCache.get(requestId);
    if (cached) {
      if (cached.request_digest === requestDigest) {
        this._sendJson(cached);
      } else {
        this._sendJson({ type: 'result', request_id: requestId, call_id: callId, state_unavailable: true });
      }
      return;
    }

    const active = this._activeDurableRuns.get(requestId);
    if (active) {
      if (active.digest !== requestDigest) {
        this._sendJson({ type: 'result', request_id: requestId, call_id: callId, state_unavailable: true });
        return;
      }
      const reply = await active.promise;
      this._sendJson(reply);
      return;
    }

    if (attachOnly) {
      this._sendJson({ type: 'result', request_id: requestId, call_id: callId, state_unavailable: true });
      return;
    }

    const runState = { digest: requestDigest, cancelled: false, promise: null };
    runState.promise = this._runExecPayload(payload, requestId, callId, action, requestDigest, runState)
      .finally(() => {
        if (this._activeDurableRuns.get(requestId) === runState) {
          this._activeDurableRuns.delete(requestId);
        }
      });
    this._activeDurableRuns.set(requestId, runState);
    const reply = await runState.promise;
    this._sendJson(reply);
  }

  async _runExecPayload(payload, requestId, callId, action, requestDigest, runState = null) {
    const commands = Array.isArray(action.commands) ? action.commands.map(String).filter(Boolean) : [];
    const cwd = typeof action.working_directory === 'string' && action.working_directory.trim()
      ? resolve(action.working_directory.trim())
      : this.defaultWorkingDirectory;
    const timeoutMs = Math.min(Number(action.timeout_ms) || DEFAULT_EXEC_TIMEOUT_MS, DEFAULT_EXEC_TIMEOUT_MS);
    const maxOutputChars = Math.min(Number(action.max_output_length) || DEFAULT_MAX_OUTPUT_CHARS, DEFAULT_MAX_OUTPUT_CHARS);

    const outputs = [];
    for (const command of commands) {
      if (runState?.cancelled) {
        break;
      }
      const res = await runSingleShellCommand(command, {
        cwd,
        sandboxRoot: this.defaultWorkingDirectory,
        env: action.env,
        privilegeMode: this.privilegeMode,
        timeoutMs,
        maxOutputChars,
        isCancelled: () => Boolean(runState?.cancelled),
        registerChild: (child) => {
          this._activeChildren.set(requestId, child);
        },
      });
      this._activeChildren.delete(requestId);
      outputs.push(res);
      if (runState?.cancelled) {
        break;
      }
    }

    const receiptDigest = sha256(JSON.stringify({ requestId, requestDigest, outputs }));
    const reply = {
      type: 'result',
      request_id: requestId,
      call_id: callId,
      output: outputs,
      max_output_length: maxOutputChars,
      request_digest: requestDigest,
      receipt_digest: receiptDigest,
    };
    this._storeReceipt(requestId, reply);
    return reply;
  }

  async _handleExec(payload) {
    const requestId = String(payload.request_id || randomUUID());
    const callId = String(payload.call_id || requestId);
    const action = payload.action && typeof payload.action === 'object' ? payload.action : {};
    const requestDigest = payload.durable_request_digest || stableShellRequestDigest(action);

    const cached = this._receiptCache.get(requestId);
    if (cached && cached.request_digest === requestDigest) {
      this._sendJson(cached);
      return;
    }

    const reply = await this._runExecPayload(payload, requestId, callId, action, requestDigest);
    this._sendJson(reply);
  }
}

export function defaultDaemonJournalPath(configDir = join(homedir(), '.notis')) {
  return join(configDir, 'machine-journal.ndjson');
}
