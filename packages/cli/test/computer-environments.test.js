import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  installMachineService,
  readMachineCredentials,
  removeMachineCredentials,
  renderLaunchdPlist,
  renderSystemdUnit,
  uninstallMachineService,
  writeMachineCredentials,
} from '../src/runtime/machine-credentials.js';
import {
  DurableEventJournal,
  LocalFastLaneServer,
  NotisMachineDaemon,
  buildBridgeWebSocketUrl,
  deriveFastLaneSigningKey,
  verifyFastLaneLease,
} from '../src/runtime/machine-daemon.js';

function signLease(claims, secret) {
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sigB64 = createHmac('sha256', secret).update(`fl1.${payloadB64}`).digest('base64url');
  return `fl1.${payloadB64}.${sigB64}`;
}

class FakeWebSocket extends EventEmitter {
  constructor(url, opts) {
    super();
    this.url = url;
    this.opts = opts;
    this.readyState = 0;
    this.sent = [];
    queueMicrotask(() => {
      this.readyState = 1;
      this.emit('open');
    });
  }
  send(data) {
    this.sent.push(JSON.parse(String(data)));
  }
  close(code = 1000, reason = '') {
    this.readyState = 3;
    this.emit('close', code, reason);
  }
  receive(payload) {
    this.emit('message', JSON.stringify(payload));
  }
}

test('machine credentials persist with 0600 permissions per API origin and install OS services cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notis-machine-creds-'));
  try {
    const configFile = join(dir, 'config.json');
    const saved = writeMachineCredentials({
      computer_id: 'comp-mac-1',
      computer_name: 'Studio Mac',
      machine_token: ['notis', 'mach', 'secret', 'token', '1'].join('_'),
      api_base: 'https://api-nightly.notis.ai',
      registration_source: 'cli',
      privilege_mode: 'full_access',
      use_central_ai_proxy: true,
    }, { configFile });

    assert.equal(saved.computer_id, 'comp-mac-1');
    const fileMode = statSync(join(dir, 'machine.json')).mode & 0o777;
    assert.equal(fileMode, 0o600);

    const readBack = readMachineCredentials({ configFile, apiBase: 'https://api-nightly.notis.ai/' });
    assert.equal(readBack.machine_token, ['notis', 'mach', 'secret', 'token', '1'].join('_'));
    assert.equal(readBack.privilege_mode, 'full_access');

    assert.equal(removeMachineCredentials({ configFile, apiBase: 'https://api-nightly.notis.ai', computerId: 'comp-mac-1' }), true);
    assert.equal(readMachineCredentials({ configFile, apiBase: 'https://api-nightly.notis.ai' }), null);

    const plist = renderLaunchdPlist({ nodePath: '/usr/local/bin/node', cliPath: '/usr/local/bin/notis', profileName: 'beta' });
    assert.match(plist, /ai\.notis\.machine-daemon/);
    assert.match(plist, /<string>computer<\/string>/);
    assert.match(plist, /<string>start<\/string>/);

    const unit = renderSystemdUnit({ nodePath: '/usr/bin/node', cliPath: '/usr/bin/notis' });
    assert.match(unit, /ExecStart="\/usr\/bin\/node" "\/usr\/bin\/notis" "computer" "start"/);

    const installed = installMachineService({ platform: 'darwin', home: dir, nodePath: '/usr/bin/node', cliPath: '/usr/bin/notis' });
    assert.equal(installed.supported, true);
    assert.equal(installed.manager, 'launchd');
    assert.match(readFileSync(installed.path, 'utf8'), /ai\.notis\.machine-daemon/);

    const uninstalled = uninstallMachineService({ platform: 'darwin', home: dir });
    assert.equal(uninstalled.removed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DurableEventJournal coalesces progress snapshots, survives offline failures, and retires strictly on ACK', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notis-journal-'));
  const journalPath = join(dir, 'machine-journal.ndjson');
  try {
    let online = false;
    const syncedBatches = [];
    const journal = new DurableEventJournal({
      filePath: journalPath,
      coalesceMs: 1500,
      syncBatch: async (events) => {
        if (!online) throw new Error('network_offline');
        syncedBatches.push(events);
        return { acked_ids: events.map((e) => e.event_id) };
      },
    });

    journal.enqueue({ type: 'turn_started', thread_id: 't1', turn_id: 'turn1', turn_epoch: 1 });
    journal.enqueue({ type: 'progress_snapshot', thread_id: 't1', turn_id: 'turn1', turn_epoch: 1, payload: { output_chars: 10 } });
    journal.enqueue({ type: 'progress_snapshot', thread_id: 't1', turn_id: 'turn1', turn_epoch: 1, payload: { output_chars: 42 } });

    // Coalesced down to 2 pending events (1 turn_started + 1 latest progress_snapshot).
    assert.equal(journal.status().pending, 2);

    // Offline flush keeps all events durable on disk and in memory.
    const offlineResult = await journal.flush();
    assert.equal(offlineResult.acked.length, 0);
    assert.equal(journal.status().pending, 2);
    journal.close();

    // Simulate daemon restart while offline: pending events reload cleanly from disk.
    const reloaded = new DurableEventJournal({
      filePath: journalPath,
      coalesceMs: 1500,
      syncBatch: async (events) => {
        syncedBatches.push(events);
        return { acked_ids: events.map((e) => e.event_id) };
      },
    });
    assert.equal(reloaded.status().pending, 2);

    online = true;
    const onlineResult = await reloaded.flush();
    assert.equal(onlineResult.acked.length, 2);
    assert.equal(reloaded.status().pending, 0);
    assert.equal(reloaded.status().acked, 2);
    reloaded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LocalFastLaneServer enforces signed lease auth, starts turns <50ms, streams NDJSON, and fences stale epochs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notis-fastlane-'));
  const secret = ['test', 'loopback', 'key', '123'].join('-');
  const synced = [];
  const journal = new DurableEventJournal({
    filePath: join(dir, 'journal.ndjson'),
    coalesceMs: 200,
    syncBatch: async (events) => {
      synced.push(...events);
      return { acked_ids: events.map((e) => e.event_id) };
    },
  });
  const server = new LocalFastLaneServer({
    computerId: 'comp-fast-1',
    loopbackSecret: secret,
    journal,
    acpRpcHandler: async (env) => ({ echoed: env.command }),
    defaultWorkingDirectory: dir,
    // This test proves lease auth, streaming and epoch fencing. The sandboxed default only runs
    // under macOS sandbox-exec and refuses elsewhere (covered by the sandboxed test below), so
    // pin full_access to stream real output on the Linux CI runners too.
    privilegeMode: 'full_access',
  });

  try {
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;

    // Health endpoint works without auth and identifies the computer.
    const healthRes = await fetch(`${base}/health`, { headers: { Origin: 'https://app-nightly.notis.ai' } });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), 'https://app-nightly.notis.ai');
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.computer_id, 'comp-fast-1');

    // Disallowed origin is rejected with 403.
    const evilRes = await fetch(`${base}/health`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(evilRes.status, 403);

    // Missing auth is rejected with 401.
    const unauthRes = await fetch(`${base}/v1/turns/start`, { method: 'POST', body: '{}' });
    assert.equal(unauthRes.status, 401);

    // Signed fl1 lease token authenticates cleanly.
    const lease = signLease({
      computer_id: 'comp-fast-1',
      user_id: 'user-1',
      exp: Math.floor(Date.now() / 1000) + 300,
    }, secret);
    assert.ok(verifyFastLaneLease(lease, { secret, expectedComputerId: 'comp-fast-1' }));

    const t0 = performance.now();
    const turnRes = await fetch(`${base}/v1/turns/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Notis-Fast-Lane-Lease': lease,
      },
      body: JSON.stringify({
        thread_id: 'thread-fast-1',
        turn_id: 'turn-1',
        turn_epoch: 5,
        commands: ['echo fast-lane-ok'],
      }),
    });
    assert.equal(turnRes.status, 200);
    const bodyText = await turnRes.text();
    const frames = bodyText.trim().split('\n').map((line) => JSON.parse(line));
    const startedFrame = frames.find((f) => f.type === 'turn_started');
    const deltaFrame = frames.find((f) => f.type === 'output_delta');
    const completedFrame = frames.find((f) => f.type === 'turn_completed');
    assert.ok(startedFrame && startedFrame.fast_lane === true);
    assert.ok(startedFrame.start_latency_ms < 50, `Expected <50ms start latency, got ${startedFrame.start_latency_ms}ms`);
    assert.ok(deltaFrame && deltaFrame.text.includes('fast-lane-ok'));
    assert.ok(completedFrame && completedFrame.turn_epoch === 5);
    assert.ok(performance.now() - t0 < 2000);

    // Monotonic turn-epoch fencing rejects stale epoch 4 with 409.
    const staleRes = await fetch(`${base}/v1/turns/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Notis-Fast-Lane-Lease': lease },
      body: JSON.stringify({ thread_id: 'thread-fast-1', turn_id: 'turn-stale', turn_epoch: 4, commands: ['echo no'] }),
    });
    assert.equal(staleRes.status, 409);

    // Direct loopback ACP RPC works over fast lane too.
    const acpRes = await fetch(`${base}/v1/acp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Notis-Fast-Lane-Lease': lease },
      body: JSON.stringify({ command: 'usage-records' }),
    });
    assert.equal(acpRes.status, 200);
    const acpJson = await acpRes.json();
    assert.equal(acpJson.result.echoed, 'usage-records');

    // Background write-behind journal flushed the completed turn asynchronously.
    await journal.flush();
    assert.ok(synced.some((e) => e.type === 'turn_completed' && e.turn_id === 'turn-1'));
  } finally {
    await server.stop();
    journal.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('NotisMachineDaemon connects with machine token headers, executes shell & acp_rpc, and stops on 1008 revocation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notis-daemon-'));
  let fakeSocket = null;
  const states = [];
  const daemon = new NotisMachineDaemon({
    apiBase: 'https://api-nightly.notis.ai',
    machineToken: ['notis', 'mach', 'live', 'token', 'abc'].join('_'),
    computerId: 'comp-cli-1',
    computerName: 'Dev Linux Box',
    registrationSource: 'dev_server',
    privilegeMode: 'full_access',
    defaultWorkingDirectory: dir,
    acpRpcHandler: async (envelope) => ({ ok: true, cmd: envelope.command }),
    webSocketFactory: (url, opts) => {
      fakeSocket = new FakeWebSocket(url, opts);
      return fakeSocket;
    },
    onStateChange: (state) => states.push(state),
  });

  try {
    assert.equal(buildBridgeWebSocketUrl('https://api-nightly.notis.ai'), 'wss://api-nightly.notis.ai/ws/shell-bridge');
    assert.equal(buildBridgeWebSocketUrl('http://127.0.0.1:41001'), 'ws://127.0.0.1:41001/ws/shell-bridge');
    assert.throws(() => buildBridgeWebSocketUrl('http://evil.example'), /Refusing insecure/);

    const info = await daemon.start();
    assert.equal(info.state, 'connected');
    assert.ok(info.local_endpoint_port > 0);
    assert.equal(fakeSocket.opts.headers.Authorization, `Bearer ${['notis', 'mach', 'live', 'token', 'abc'].join('_')}`);
    assert.equal(fakeSocket.opts.headers['X-Notis-Registration-Source'], 'dev_server');
    assert.equal(fakeSocket.opts.headers['X-Notis-Local-Port'], String(info.local_endpoint_port));

    // Sent initial computer_status on connect.
    assert.equal(fakeSocket.sent[0].type, 'computer_status');
    assert.equal(fakeSocket.sent[0].registration_source, 'dev_server');

    // Ping -> pong
    fakeSocket.receive({ type: 'ping' });
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(fakeSocket.sent.some((m) => m.type === 'pong'));

    // Exec shell command
    fakeSocket.receive({
      type: 'exec',
      request_id: 'req-shell-1',
      call_id: 'call-1',
      action: { commands: ['printf "hello-daemon"'], working_directory: dir },
    });
    await new Promise((r) => setTimeout(r, 120));
    const execResult = fakeSocket.sent.find((m) => m.type === 'result' && m.request_id === 'req-shell-1');
    assert.ok(execResult);
    assert.equal(execResult.output[0].stdout, 'hello-daemon');
    assert.equal(execResult.output[0].outcome.exit_code, 0);

    // ACP RPC forwarding
    fakeSocket.receive({
      type: 'acp_rpc',
      request_id: 'req-acp-1',
      envelope: { command: 'attach' },
    });
    await new Promise((r) => setTimeout(r, 25));
    const acpResult = fakeSocket.sent.find((m) => m.type === 'result' && m.request_id === 'req-acp-1');
    assert.ok(acpResult);
    assert.equal(acpResult.kind, 'acp_rpc');
    assert.equal(acpResult.status, 'ok');
    assert.equal(acpResult.output.cmd, 'attach');

    // Durable exec_start + exec_attach + exec_ack protocol over WebSocket.
    const durAction = { commands: ['echo durable-ok'], working_directory: dir, timeout_ms: 5000 };
    fakeSocket.receive({
      type: 'exec_start',
      request_id: 'req-dur-1',
      call_id: 'call-dur-1',
      action: durAction,
    });
    await new Promise((r) => setTimeout(r, 150));
    const durResult = fakeSocket.sent.find((m) => m.type === 'result' && m.request_id === 'req-dur-1');
    assert.ok(durResult, 'exec_start emits result');
    assert.equal(durResult.output[0].outcome.exit_code, 0);
    assert.match(durResult.output[0].stdout, /durable-ok/);

    // Re-attaching to a finished command replays the cached receipt.
    fakeSocket.sent = [];
    fakeSocket.receive({ type: 'exec_attach', request_id: 'req-dur-1', call_id: 'call-dur-1', action: durAction });
    await new Promise((r) => setTimeout(r, 25));
    const replayResult = fakeSocket.sent.find((m) => m.type === 'result' && m.request_id === 'req-dur-1');
    assert.ok(replayResult, 'exec_attach replays cached receipt');
    assert.match(replayResult.output[0].stdout, /durable-ok/);

    // Attaching to an unknown request_id reports state_unavailable.
    fakeSocket.receive({ type: 'exec_attach', request_id: 'req-dur-missing', call_id: 'call-dur-missing', action: durAction });
    await new Promise((r) => setTimeout(r, 25));
    const missingResult = fakeSocket.sent.find((m) => m.type === 'result' && m.request_id === 'req-dur-missing');
    assert.ok(missingResult);
    assert.equal(missingResult.state_unavailable, true);

    // Live computer_config updates daemon + fastLane privilegeMode immediately.
    fakeSocket.receive({ type: 'computer_config', computer_id: 'dev-box-1', privilege_mode: 'sandboxed' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(daemon.privilegeMode, 'sandboxed');
    assert.equal(daemon.fastLane.privilegeMode, 'sandboxed');
    fakeSocket.receive({ type: 'computer_config', computer_id: 'dev-box-1', privilege_mode: 'full_access' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(daemon.privilegeMode, 'full_access');
    assert.equal(daemon.fastLane.privilegeMode, 'full_access');

    // Durable exec_cancel aborts remaining commands and exits with code 130.
    fakeSocket.sent = [];
    fakeSocket.receive({
      type: 'exec_start',
      request_id: 'req-cancel-1',
      call_id: 'call-cancel-1',
      action: { commands: ['sleep 5', 'echo should-not-run'], working_directory: dir, timeout_ms: 10000 },
    });
    await new Promise((r) => setTimeout(r, 80));
    fakeSocket.receive({ type: 'exec_cancel', request_id: 'req-cancel-1', call_id: 'call-cancel-1' });
    await new Promise((r) => setTimeout(r, 150));
    const cancelResult = fakeSocket.sent.find((m) => m.type === 'result' && m.request_id === 'req-cancel-1');
    assert.ok(cancelResult, 'cancelled exec_start emits result');
    assert.equal(cancelResult.output.length, 1, 'remaining commands after cancel must not run');
    assert.equal(cancelResult.output[0].outcome.exit_code, 130);

    // Fatal 1008 revocation transitions state to 'revoked' and stops reconnect loop.
    fakeSocket.close(1008, 'Token revoked');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(daemon.state, 'revoked');
    assert.ok(states.includes('revoked'));
  } finally {
    await daemon.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LocalFastLaneServer rejects Origin: null and leases missing exp, and journal chunks >200 events', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notis-fast-sec-'));
  const token = ['notis', 'mach', 'security', 'test', 'token', '1234567890'].join('_');
  const computerId = 'comp-sec-1';
  const journal = new DurableEventJournal({
    filePath: join(dir, 'journal.json'),
    coalesceMs: 10,
    syncBatch: async (batch) => {
      assert.ok(batch.length <= 200, `batch exceeded 200 events: ${batch.length}`);
      return { acked_ids: batch.map((e) => e.event_id) };
    },
  });
  for (let i = 0; i < 245; i++) {
    journal.enqueue({ event_id: `evt-${i}`, type: 'turn_started', thread_id: 'th-1', turn_epoch: 1 });
  }
  await journal.flush();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(journal.pending.size, 0, 'all 245 events flushed in <=200 chunks');

  const signingKey = deriveFastLaneSigningKey(token, computerId);
  const fast = new LocalFastLaneServer({
    computerId,
    loopbackSecret: signingKey,
    port: 0,
    journal,
    privilegeMode: 'sandboxed',
    defaultWorkingDirectory: dir,
  });
  try {
    const port = await fast.start();

    // 1. Origin: null must be rejected (403)
    const nullOrigin = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: 'null' },
    });
    assert.equal(nullOrigin.status, 403);

    // 2. Lease without numeric exp must be rejected (401)
    const claimsNoExp = Buffer.from(JSON.stringify({ user_id: 'u-sec', computer_id: computerId })).toString('base64url');
    const sigNoExp = createHmac('sha256', signingKey).update(`fl1.${claimsNoExp}`).digest('base64url');
    const badLeaseRes = await fetch(`http://127.0.0.1:${port}/v1/turns/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer fl1.${claimsNoExp}.${sigNoExp}`,
      },
      body: JSON.stringify({ command: 'echo should-fail' }),
    });
    assert.equal(badLeaseRes.status, 401);

    // 3. On macOS with sandboxed mode, writing inside workspace succeeds, writing outside is denied,
    //    AND passing working_directory: "/" is refused (cannot widen Seatbelt root!).
    if (process.platform === 'darwin') {
      const validLease = signLease(
        { user_id: 'u-sec', computer_id: computerId, exp: Math.floor((Date.now() + 30_000) / 1000) },
        signingKey,
      );
      const okRes = await fetch(`http://127.0.0.1:${port}/v1/turns/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${validLease}`,
        },
        body: JSON.stringify({
          command: 'printf ok > inside.txt && cat inside.txt',
          working_directory: dir,
          thread_id: 'th-sec',
        }),
      });
      assert.equal(okRes.status, 200);
      const okText = await okRes.text();
      assert.match(okText, /"exit_code":0/);
      assert.equal(readFileSync(join(dir, 'inside.txt'), 'utf8'), 'ok');

      const deniedRes = await fetch(`http://127.0.0.1:${port}/v1/turns/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${validLease}`,
        },
        body: JSON.stringify({
          command: 'touch "$HOME/.notis_seatbelt_should_not_exist_test"',
          working_directory: dir,
          thread_id: 'th-sec',
        }),
      });
      assert.equal(deniedRes.status, 200);
      const deniedText = await deniedRes.text();
      assert.doesNotMatch(deniedText, /"exit_code":0/, 'Seatbelt must deny writes outside cwd/tmpdir');

      const escapeRes = await fetch(`http://127.0.0.1:${port}/v1/turns/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${validLease}`,
        },
        body: JSON.stringify({
          command: 'pwd',
          working_directory: '/',
          thread_id: 'th-sec-escape',
        }),
      });
      assert.equal(escapeRes.status, 200);
      const escapeText = await escapeRes.text();
      assert.match(escapeText, /sandbox_working_directory_outside_root/);
      assert.match(escapeText, /"exit_code":126/);
    }
  } finally {
    await fast.stop();
    journal.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
