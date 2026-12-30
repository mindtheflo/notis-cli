import test from 'node:test';
import assert from 'node:assert/strict';
import { createProgram } from '../src/cli.js';
import { infraCommandSpecs } from '../src/command-specs/infra.js';
import { resolveTimeoutMs } from '../src/runtime/profiles.js';
import { OutputManager } from '../src/runtime/output.js';

const runtime = { apiBase: 'https://keeper.example', jwt: 'fixture', credentialKind: 'env', timeoutMs: 3000 };
const service = { serviceId: 'srv-safe' };
const sandbox = { sandboxId: 'bx_safe' };
const sha = 'a'.repeat(40);
const cases = [
  ['render services', 'list_services'],
  ['render deploys', 'list_deploys', service],
  ['render deploy', 'trigger_deploy', { ...service, env: 'stable', commitId: sha }, true],
  ['render restart', 'restart_service', service, true],
  ['render logs', 'list_logs', service],
  ['render job create', 'create_job', { ...service, command: 'python -m health' }, true],
  ['render job get', 'get_job', { ...service, jobId: 'job-one' }],
  ['supabase sql', 'execute_sql', { query: 'select 1', env: 'stable' }],
  ['supabase tables', 'list_tables'],
  ['supabase branches', 'list_branches'],
  ['cloudflare buckets', 'list_r2_buckets', { bucket: 'safe' }],
  ['cloudflare workers', 'list_workers', { worker: 'worker' }],
  ['cloudflare dns', 'list_dns_records', { zoneId: 'zone' }],
  ['boat sandboxes', 'list_sandboxes'],
  ['boat get', 'get_sandbox', sandbox],
  ['boat snapshots', 'list_saved_snapshots'],
  ['boat stop', 'stop_sandbox', sandbox, true],
  ['boat delete', 'delete_sandbox', { ...sandbox, confirmSandboxId: 'bx_safe', env: 'stable' }, true],
];

function receipt(body, suffix = '1') {
  const { action, provider, environment, idempotency_key, service_id, sandbox_id } = body;
  const id = (action === 'create_job' ? 'job-' : 'dep-') + suffix;
  return { status: 'success', action, provider, environment, idempotency_key, items: [{ id, service_id, sandbox_id }] };
}

test('top-level help lists the four provider groups and keeps db retired', () => {
  const program = createProgram();
  const help = program.helpInformation();
  for (const group of ['render', 'supabase', 'cloudflare', 'boat']) {
    assert.ok(help.split('\n').some(line => line.trim().startsWith(group + ' ')), group);
  }
  assert.deepEqual(program.commands.find(cmd => cmd.name() === 'supabase').commands.map(cmd => cmd.name()).sort(),
    ['branches', 'sql', 'tables']);
  assert.ok(!program.commands.some(cmd => cmd.name() === 'db'));
});

function invoke(command, options, globalOptions = {}) {
  const spec = infraCommandSpecs.find(s => s.command_path.join(' ') === command);
  return spec.handler({ options, globalOptions, runtime: { ...runtime, timeoutMs: resolveTimeoutMs(globalOptions) },
    output: { emitSuccess: value => value } });
}

test('all infrastructure commands use the authenticated operator route and pin their action', async t => {
  const program = createProgram();
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://keeper.example/infra_ops');
    assert.equal(init.method, 'POST');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture');
    bodies.push(JSON.parse(init.body));
    return Response.json(receipt(bodies.at(-1)));
  });
  for (const [command, action, options = {}, mutating = false] of cases) {
    const path = command.split(' ');
    const leaf = path.reduce((parent, name) => parent.commands.find(cmd => cmd.name() === name), program);
    assert.ok(leaf, command);
    const result = await invoke(command, options);
    const { env = 'nightly', ...params } = options;
    const body = { environment: env, provider: path[0], action };
    if (mutating) {
      assert.match(result.meta.idempotency_key, /^[a-f0-9-]{36}$/);
      body.idempotency_key = result.meta.idempotency_key;
    }
    for (const [key, value] of Object.entries(params)) {
      body[key.replace(/[A-Z]/g, c => '_' + c.toLowerCase())] = value;
    }
    assert.deepEqual(bodies.pop(), body);
    assert.equal(result.meta.mutating, mutating);
    assert.equal(result.command, command);
  }
});

test('retrying with --idempotency-key forwards the same key and returns the original receipt', async t => {
  const receipts = new Map();
  let mutations = 0;
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const { action, idempotency_key: key } = JSON.parse(init.body);
    assert.equal(key, 'retry-operation-1');
    const scope = [action, key].join('/');
    if (!receipts.has(scope)) receipts.set(scope, receipt(JSON.parse(init.body), String(++mutations)));
    return Response.json(receipts.get(scope));
  });
  for (const [command, , options, mutating] of cases) {
    if (!mutating) continue;
    const retry = () => {
      const program = createProgram();
      program.parseOptions(['--idempotency-key', 'retry-operation-1']);
      return invoke(command, options, program.opts());
    };
    const first = await retry();
    const second = await retry();
    assert.equal(first.meta.idempotency_key, 'retry-operation-1');
    assert.deepEqual(second.data, first.data);
  }
  assert.equal(mutations, 5);
});

test('uncertain receipts and conflicting keys keep the original key and code', async t => {
  for (const [status, code] of [
    [502, 'provider_outcome_unknown'], [502, 'provider_receipt_missing'], [422, 'infra_provider_rejected'],
    [409, 'idempotency_conflict'], [409, 'idempotency_pending'],
  ]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'error', code }, { status }));
    await assert.rejects(invoke('render deploy', service, { idempotencyKey: 'retry-operation-1' }),
      { code, retryable: false, details: { status: 'error', code, idempotency_key: 'retry-operation-1' } });
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
  }
});

for (const [failure, respond, expectedCode = 'provider_outcome_unknown'] of [
  ['missing receipt', () => Response.json({ code: 'provider_receipt_missing' }, { status: 502 }), 'provider_receipt_missing'],
  ['pending claim', () => Response.json({ code: 'idempotency_pending' }, { status: 409 }), 'idempotency_pending'],
  ['empty HTTP response', () => new Response(null, { status: 204 })],
  ['empty JSON', () => Response.json({})],
  ['empty items', (_, init) => Response.json({ ...receipt(JSON.parse(init.body)), items: [] })],
  ['mismatched receipt', (_, init) => Response.json({ ...receipt(JSON.parse(init.body)), idempotency_key: 'wrong-key' })],
  ['failed operation in a success envelope', (_, init) => {
    const payload = receipt(JSON.parse(init.body));
    payload.items[0].status = 'failed';
    return Response.json(payload);
  }],
  ['wrong target', (_, init) => Response.json({ ...receipt(JSON.parse(init.body)), items: [{ sandbox_id: 'other' }] })],
  ['HTTP timeout', () => new Response(null, { status: 408 })],
  ['timeout', () => { throw new DOMException('Timeout', 'AbortError'); }],
  ['connection reset', () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }); }],
  ['non-JSON 502', () => new Response('Bad gateway', { status: 502 })],
  ['non-JSON 504', () => new Response('Gateway timeout', { status: 504 })],
  ['unrecognized 500', () => Response.json({ code: 'internal_error' }, { status: 500 })],
  ['unreadable 200', () => new Response('{"status":')],
  ['unknown outcome from Keeper', () => Response.json({
    status: 'error', code: 'provider_outcome_unknown', message: 'Outcome unknown.',
  }, { status: 502 })],
]) {
  test(`infra writes report ${failure} with the original key in JSON and table mode`, async t => {
    const fetch = t.mock.method(globalThis, 'fetch', respond);
    const stdout = t.mock.method(process.stdout, 'write', () => true);
    const stderr = t.mock.method(process.stderr, 'write', () => true);
    const command = 'boat stop';
    await assert.rejects(invoke(command, sandbox), error => {
      assert.equal(fetch.mock.callCount(), 1);
      const key = JSON.parse(fetch.mock.calls[0].arguments[1].body).idempotency_key;
      assert.ok(key);
      const hint = `Check the provider before retrying; if safe to reconcile, retry with --idempotency-key ${key}`;
      new OutputManager({ outputMode: 'json' }).emitError({ command, error });
      const json = JSON.parse(stdout.mock.calls[0].arguments[0]);
      assert.equal(json.error.code, expectedCode);
      assert.equal(json.error.retryable, false);
      assert.equal(json.error.details.idempotency_key, key);
      assert.ok(json.error.message.includes(key));
      assert.deepEqual(json.hints, [{ message: hint }]);
      new OutputManager({ outputMode: 'table' }).emitError({ command, error });
      assert.ok(stderr.mock.calls[0].arguments[0].includes(key));
      assert.ok(stderr.mock.calls[1].arguments[0].includes(hint));
      return true;
    });
  });
}

test('known pre-dispatch failures remain retryable with their Keeper code', async t => {
  for (const code of ['auth_unavailable', 'temporarily_unavailable', 'infra_journal_unavailable', 'infra_keeper_unavailable', 'infra_ops_unavailable',
    'infra_provider_unconfigured', 'infra_provider_error', 'invalid_provider_response']) {
    const fetch = t.mock.method(globalThis, 'fetch', () => Response.json({ status: 'error', code }, { status: 503 }));
    await assert.rejects(invoke('render deploy', service, { idempotencyKey: 'retry-operation-1' }), {
      retryable: true, details: { status: 'error', code, idempotency_key: 'retry-operation-1' },
    });
    fetch.mock.restore();
  }
});

test('infra writes wait for the bridge by default and respect explicit timeouts and read limits', async t => {
  const previous = process.env.NOTIS_TIMEOUT_MS;
  t.after(() => {
    if (previous === undefined) delete process.env.NOTIS_TIMEOUT_MS;
    else process.env.NOTIS_TIMEOUT_MS = previous;
  });
  delete process.env.NOTIS_TIMEOUT_MS;
  t.mock.method(globalThis, 'fetch', () => { throw new DOMException('Timeout', 'AbortError'); });
  await assert.rejects(invoke('render deploy', service), error => error.details.timeout_ms === 45_000);
  await assert.rejects(invoke('render services', {}),
    error => error.code === 'network_timeout' && error.retryable && error.details.timeout_ms === 30_000);
  process.env.NOTIS_TIMEOUT_MS = '12000';
  await assert.rejects(invoke('render deploy', service), error => error.details.timeout_ms === 12_000);
  await assert.rejects(invoke('render deploy', service, { timeoutMs: String(runtime.timeoutMs) }),
    error => error.details.timeout_ms === runtime.timeoutMs);
  await assert.rejects(invoke('render services', {}),
    error => error.code === 'network_timeout' && error.retryable && error.details.timeout_ms === 12_000);
});

test('invalid or ambiguous targets and missing Stable confirmations never leave the CLI', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected call'));
  await assert.rejects(invoke('render deploy', service, { idempotencyKey: 'bad key!' }), /--idempotency-key/);
  for (const [command, options] of [
    ['render services', { env: 'production' }], ['render deploy', { env: 'stable', ...service }],
    ['render deploy', { ...service, env: 'stable', commitId: 'main' }], ['render restart', {}],
    ['render job create', service], ['supabase sql', { query: ' ' }], ['cloudflare dns', {}],
    ['boat delete', { ...sandbox, env: 'stable' }],
    ['boat delete', { ...sandbox, env: 'stable', confirmSandboxId: 'bx_other' }],
  ]) await assert.rejects(invoke(command, options), /--/);
  assert.equal(fetch.mock.callCount(), 0);
});


test('a different reported deploy commit is uncertain even with a matching request key', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', (_, init) => Response.json({
    ...receipt(JSON.parse(init.body)), items: [{ id: 'dep-1', commit_id: 'b'.repeat(40) }],
  }));
  await assert.rejects(invoke('render deploy', { ...service, env: 'stable', commitId: sha },
    { idempotencyKey: 'retry-operation-1' }), {
    code: 'provider_outcome_unknown', retryable: false,
    details: { code: 'provider_outcome_unknown', idempotency_key: 'retry-operation-1' },
  });
  assert.equal(fetch.mock.callCount(), 1);
});

test('an explicitly different service cannot confirm a deploy or job', async t => {
  t.mock.method(globalThis, 'fetch', (_, init) => {
    const payload = receipt(JSON.parse(init.body));
    payload.items[0].service_id = 'srv-wrong';
    return Response.json(payload);
  });
  for (const [command, , options] of cases.filter(([, action]) => ['trigger_deploy', 'create_job'].includes(action))) {
    await assert.rejects(invoke(command, options), { code: 'provider_outcome_unknown', retryable: false });
  }
});

test('table output includes the generated key for known failures and rejections', async t => {
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  for (const [status, code] of [[422, 'infra_provider_rejected'], [503, 'infra_keeper_unavailable'],
    [409, 'idempotency_conflict']]) {
    const fetch = t.mock.method(globalThis, 'fetch', () => Response.json({ status: 'error', code }, { status }));
    await assert.rejects(invoke('render restart', service), error => {
      const key = JSON.parse(fetch.mock.calls[0].arguments[1].body).idempotency_key;
      assert.ok(key);
      const index = stderr.mock.callCount();
      new OutputManager({ outputMode: 'table' }).emitError({ command: 'render restart', error });
      assert.ok(stderr.mock.calls[index].arguments[0].includes(key));
      return true;
    });
    fetch.mock.restore();
  }
});

test('Render job and deploy receipt IDs cannot be interchanged', async t => {
  for (const [command, options, id] of [['render deploy', service, 'job-1'],
    ['render job create', { ...service, command: 'maintenance' }, 'dep-1']]) {
    const fetch = t.mock.method(globalThis, 'fetch', (_, init) => Response.json({
      ...receipt(JSON.parse(init.body)), items: [{ id, status: 'queued' }],
    }));
    await assert.rejects(invoke(command, options), { code: 'provider_outcome_unknown', retryable: false });
    fetch.mock.restore();
  }
});
