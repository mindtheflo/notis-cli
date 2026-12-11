import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';

import {
  MAX_PARALLEL_BATCH_SIZE,
  packParallelBatches,
  toolsCommandSpecs,
} from '../src/command-specs/tools.js';
import {
  GZIP_MIN_BYTES,
  httpRequest,
  shouldCompressRequestBody,
} from '../src/runtime/transport.js';

function makeRuntime(apiBase = 'https://fixture.invalid') {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwt = `${encode({ alg: 'none' })}.${encode({ sub: 'wire-test-user', exp: 4102444800 })}.sig`;
  return {
    credentialKind: 'env',
    profileName: 'wire-test',
    jwt,
    apiBase,
    timeoutMs: 30_000,
    cliVersion: '0.2.0',
    outputMode: 'json',
  };
}

function parallelContext(calls, globalOptions = {}) {
  const spec = toolsCommandSpecs.find((s) => s.command_path.join(' ') === 'tools exec-parallel');
  assert.ok(spec);
  return {
    spec,
    args: { calls: JSON.stringify(calls) },
    options: {},
    globalOptions,
    runtime: makeRuntime(),
    output: { emitSuccess: (value) => value },
  };
}

function decodeRequestBody(request) {
  const encoding = request.headers['Content-Encoding'] || request.headers['content-encoding'] || null;
  const text = encoding === 'gzip' ? gunzipSync(request.body).toString('utf8') : request.body;
  return { encoding, body: JSON.parse(text), wireBytes: Buffer.byteLength(request.body) };
}

test('tools exec-parallel packs same-lane calls into one COMPOSIO_MULTI_EXECUTE_TOOL request and preserves exact order and per-item errors', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const decoded = decodeRequestBody(request);
    requests.push({ url, ...decoded });
    const tools = decoded.body.arguments?.tools || [];
    const results = tools.map((entry, index) => (
      entry.tool_slug === 'LOCAL_NOTIS_DATABASE_QUERY' && entry.arguments?.fail
        ? { tool_slug: entry.tool_slug, index, error: 'Query failed', response: { successful: false, data: { status: 'error', message: 'Query failed' } } }
        : { tool_slug: entry.tool_slug, index, response: { successful: true, data: { ok: true, tag: entry.arguments?.tag } } }
    ));
    return new Response(JSON.stringify({
      successful: results.every((row) => !row.error),
      data: {
        results,
        total_count: results.length,
        success_count: results.filter((row) => !row.error).length,
        error_count: results.filter((row) => row.error).length,
      },
      session: { id: 'local' },
      request_id: 'req-batch-1',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const calls = [
    { tool_name: 'LOCAL_NOTIS_DATABASE_QUERY', arguments: { tag: 'first' } },
    { tool_name: 'LOCAL_NOTIS_DATABASE_LIST_DATABASES', arguments: { tag: 'second' } },
    { tool_name: 'LOCAL_NOTIS_DATABASE_QUERY', arguments: { tag: 'third', fail: true } },
    { tool_name: 'notis-get_document', arguments: { tag: 'fourth' } },
  ];
  const ctx = parallelContext(calls);
  const response = await ctx.spec.handler(ctx);

  // All 4 local calls collapsed into a single HTTP request!
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.tool_name, 'COMPOSIO_MULTI_EXECUTE_TOOL');
  assert.deepEqual(
    requests[0].body.arguments.tools.map((item) => item.tool_slug),
    [
      'LOCAL_NOTIS_DATABASE_QUERY',
      'LOCAL_NOTIS_DATABASE_LIST_DATABASES',
      'LOCAL_NOTIS_DATABASE_QUERY',
      'LOCAL_NOTIS_DATABASE_GET_DOCUMENT',
    ],
  );

  // Results preserve exact original ordering and single-item COMPOSIO_MULTI_EXECUTE_TOOL payload shape.
  const out = response.data.results;
  assert.equal(out.length, 4);
  assert.deepEqual(out.map((r) => r.tool_name), calls.map((c) => c.tool_name));
  assert.equal(out[0].status, 'ok');
  assert.equal(out[0].payload.successful, true);
  assert.deepEqual(out[0].payload.data.results[0].response.data, { ok: true, tag: 'first' });
  assert.equal(out[1].payload.data.results[0].response.data.tag, 'second');
  assert.equal(out[2].status, 'ok');
  assert.equal(out[2].payload.successful, false);
  assert.equal(out[2].payload.error, 'Query failed');
  assert.equal(out[3].payload.data.results[0].response.data.tag, 'fourth');
});

test('tools exec-parallel keeps local, remote, router-helper, and shell calls in separate lanes and respects MAX_PARALLEL_BATCH_SIZE', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const { body } = decodeRequestBody(request);
    requests.push(body);
    if (body.tool_name === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
      const tools = body.arguments.tools;
      return new Response(JSON.stringify({
        successful: true,
        data: {
          results: tools.map((item, index) => ({
            tool_slug: item.tool_slug,
            index,
            response: { successful: true, data: { id: item.arguments.id } },
          })),
          total_count: tools.length,
          success_count: tools.length,
          error_count: 0,
        },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ successful: true, data: { direct: body.arguments.id } }), { status: 200 });
  });

  const calls = [
    { tool_name: 'LOCAL_NOTIS_DATABASE_QUERY', arguments: { id: 0 } },
    { tool_name: 'GMAIL_FETCH_EMAILS', arguments: { id: 1 } },
    { tool_name: 'COMPOSIO_SEARCH_TOOLS', arguments: { id: 2 } },
    { tool_name: 'LOCAL_NOTIS_DATABASE_LIST_DATABASES', arguments: { id: 3 } },
    { tool_name: 'SLACK_LIST_CHANNELS', arguments: { id: 4 } },
    { tool_name: 'LOCAL_NOTIS_RUN_SANDBOX_SHELL', arguments: { id: 5, command: 'echo 1' } },
    { tool_name: 'LOCAL_NOTIS_RUN_SANDBOX_SHELL', arguments: { id: 6, command: 'echo 2' } },
  ];
  const ctx = parallelContext(calls);
  const response = await ctx.spec.handler(ctx);

  // 1 local batch (2 items) + 1 remote batch (2 items) + 1 router helper + 2 solo shells = 5 requests (down from 7).
  assert.equal(requests.length, 5);
  const batches = requests.filter((r) => r.tool_name === 'COMPOSIO_MULTI_EXECUTE_TOOL' && r.arguments.tools.length > 1);
  assert.equal(batches.length, 2);
  assert.deepEqual(
    batches.map((b) => b.arguments.tools.map((entry) => entry.tool_slug)).sort((a, b) => a[0].localeCompare(b[0])),
    [
      ['GMAIL_FETCH_EMAILS', 'SLACK_LIST_CHANNELS'],
      ['LOCAL_NOTIS_DATABASE_QUERY', 'LOCAL_NOTIS_DATABASE_LIST_DATABASES'],
    ],
  );
  // Exact original index ordering preserved across interleaved lanes.
  assert.deepEqual(response.data.results.map((r) => r.tool_name), calls.map((c) => c.tool_name));
  assert.equal(response.data.results[0].payload.data.results[0].response.data.id, 0);
  assert.equal(response.data.results[1].payload.data.results[0].response.data.id, 1);
  assert.equal(response.data.results[2].payload.data.direct, 2);
  assert.equal(response.data.results[3].payload.data.results[0].response.data.id, 3);
  assert.equal(response.data.results[4].payload.data.results[0].response.data.id, 4);
  assert.equal(response.data.results[5].payload.data.results[0].response.data.id, 5);
  assert.equal(response.data.results[6].payload.data.results[0].response.data.id, 6);

  // Batch size limit chunks large call lists cleanly.
  const many = Array.from({ length: MAX_PARALLEL_BATCH_SIZE + 5 }, (_, i) => ({
    tool_name: 'LOCAL_NOTIS_DATABASE_QUERY',
    arguments: { i },
  }));
  const packed = packParallelBatches(many);
  assert.deepEqual(packed.map((g) => g.entries.length), [MAX_PARALLEL_BATCH_SIZE, 5]);
});

test('tools exec-parallel falls back to per-item execution on pre-dispatch 404 batch refusal so valid siblings succeed', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const { body } = decodeRequestBody(request);
    requests.push(body);
    const tools = body.arguments?.tools || [];
    if (tools.some((item) => item.tool_slug === 'LOCAL_NOTIS_MISSING')) {
      return new Response(JSON.stringify({
        error: { code: 'tool_not_available', message: 'Tool is not available.', status: 404 },
      }), { status: 404, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      successful: true,
      data: {
        results: tools.map((item, index) => ({
          tool_slug: item.tool_slug,
          index,
          response: { successful: true, data: { ok: true } },
        })),
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const ctx = parallelContext([
    { tool_name: 'LOCAL_NOTIS_DATABASE_QUERY', arguments: {} },
    { tool_name: 'LOCAL_NOTIS_MISSING', arguments: {} },
  ]);
  const response = await ctx.spec.handler(ctx);
  // 1 batch attempt (404) + 2 individual fallback attempts.
  assert.equal(requests.length, 3);
  assert.equal(response.data.results[0].status, 'ok');
  assert.equal(response.data.results[1].status, 'error');
  assert.match(response.data.results[1].error, /Tool is not available/);
});

test('transport compresses JSON bodies >= 4 KiB across verified parse_request_data() endpoints and skips unverified/incompressible payloads', async (t) => {
  assert.equal(GZIP_MIN_BYTES, 4 * 1024);

  for (const path of [
    '/cli_tools',
    '/portal_skills/native-create',
    '/portal_skills/native-authoring',
    '/portal_spaces/action',
    '/portal_spaces/source-verify',
    '/portal_comments',
    '/portal_threads/messages',
    '/portal_documents/versions',
    '/vault',
    '/repository_secrets',
  ]) {
    assert.equal(shouldCompressRequestBody(path, { body: { x: 1 } }), true, `expected ${path} gzip-eligible`);
  }
  for (const path of ['/ai_proxy/cli-token', '/mcp/thread/call', '/health']) {
    assert.equal(shouldCompressRequestBody(path, { body: { x: 1 } }), false, `expected ${path} NOT gzip-eligible`);
  }
  assert.equal(shouldCompressRequestBody('/cli_tools', { multipart: true, body: {} }), false);

  const wireCalls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const encoding = request.headers['Content-Encoding'] || request.headers['content-encoding'] || null;
    wireCalls.push({ url, encoding, wireBytes: Buffer.byteLength(request.body) });
    const text = encoding === 'gzip' ? gunzipSync(request.body).toString('utf8') : request.body;
    const parsed = JSON.parse(text);
    return new Response(JSON.stringify({ ok: true, echoed_len: JSON.stringify(parsed).length }), { status: 200 });
  });

  const rt = makeRuntime();
  // 6 KiB JSON payload to /cli_tools compresses well below 1 KiB.
  const largePayload = {
    tool_name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
    arguments: { tools: [{ tool_slug: 'LOCAL_NOTIS_DATABASE_QUERY', arguments: { note: 'hello world '.repeat(550) } }] },
  };
  const rawBytes = Buffer.byteLength(JSON.stringify(largePayload), 'utf8');
  assert.ok(rawBytes > GZIP_MIN_BYTES && rawBytes < 16 * 1024);

  await httpRequest({ runtime: rt, method: 'POST', path: '/cli_tools', body: largePayload });
  assert.equal(wireCalls[0].encoding, 'gzip');
  assert.ok(wireCalls[0].wireBytes < 512, `expected compressed size < 512 B, got ${wireCalls[0].wireBytes}`);

  // Large payload to /portal_skills/native-authoring and /portal_comments also compresses.
  await httpRequest({ runtime: rt, method: 'POST', path: '/portal_skills/native-authoring', body: { skill_md: '# Skill\n'.repeat(800) } });
  assert.equal(wireCalls[1].encoding, 'gzip');
  await httpRequest({ runtime: rt, method: 'POST', path: '/portal_comments', body: { body: 'comment text '.repeat(500) } });
  assert.equal(wireCalls[2].encoding, 'gzip');

  // Unverified route /ai_proxy/cli-token stays uncompressed even above 4 KiB.
  await httpRequest({ runtime: rt, method: 'POST', path: '/ai_proxy/cli-token', body: { pad: 'a'.repeat(5000) } });
  assert.equal(wireCalls[3].encoding, null);

  // Small payload below 4 KiB stays uncompressed.
  await httpRequest({ runtime: rt, method: 'POST', path: '/cli_tools', body: { tool_name: 'LOCAL_NOTIS_DATABASE_LIST_DATABASES', arguments: {} } });
  assert.equal(wireCalls[4].encoding, null);

  // High-entropy base64 payload >= 4 KiB never inflates wire bytes (strictly smaller when gzipped).
  const randomPayload = { data: randomBytes(3600).toString('base64') };
  const randomRawBytes = Buffer.byteLength(JSON.stringify(randomPayload), 'utf8');
  assert.ok(randomRawBytes >= GZIP_MIN_BYTES);
  await httpRequest({ runtime: rt, method: 'POST', path: '/portal_comments', body: randomPayload });
  assert.ok(wireCalls[5].wireBytes < randomRawBytes, 'must shrink or skip gzip so wire bytes never inflate');
});

test('transport transparently falls back uncompressed on /cli_tools when an older server answers 400 tool_name_required', async (t) => {
  const encodings = [];
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const encoding = request.headers['Content-Encoding'] || request.headers['content-encoding'] || null;
    encodings.push(encoding);
    if (encoding === 'gzip') {
      return new Response(JSON.stringify({
        error: { code: 'tool_name_required', message: 'tool_name is required', status: 400 },
      }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(request.body);
    return new Response(JSON.stringify({ successful: true, tool: body.tool_name }), { status: 200 });
  });

  const res = await httpRequest({
    runtime: makeRuntime(),
    method: 'POST',
    path: '/cli_tools',
    body: { tool_name: 'LOCAL_NOTIS_DATABASE_QUERY', arguments: { filter: 'x'.repeat(5000) } },
  });
  assert.deepEqual(encodings, ['gzip', null]);
  assert.equal(res.payload.successful, true);
});

test('tools exec-parallel keeps path-like argument calls solo and bounds long idempotency keys to <= 160 chars', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { body } = decodeRequestBody(init);
    requests.push({ url, headers: init.headers, body });
    const tools = body.arguments?.tools || [];
    return new Response(JSON.stringify({
      successful: true,
      data: {
        results: tools.map((item, index) => ({
          tool_slug: item.tool_slug,
          index,
          response: { successful: true, data: { tool: item.tool_slug } },
        })),
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const ctx = parallelContext([
    { tool_name: 'LOCAL_NOTIS_DATABASE_QUERY', arguments: { file_path: './local/file.txt' } },
    { tool_name: 'LOCAL_NOTIS_DATABASE_QUERY', arguments: { nested: { path: '~/docs/spec.md' } } },
    { tool_name: 'LOCAL_NOTIS_DATABASE_QUERY', arguments: { query: 'a' } },
    { tool_name: 'LOCAL_NOTIS_SEARCH_THREADS', arguments: { query: 'b' } },
  ]);
  ctx.globalOptions.idempotencyKey = `key_${'X'.repeat(180)}`;
  const response = await ctx.spec.handler(ctx);
  assert.equal(response.data.results.length, 4);
  // The 2 path-like argument calls run solo (1 tool per request); the other 2 local calls batch into 1 request with 2 tools.
  const sizes = requests.map((r) => (r.body.arguments?.tools || []).length).sort((a, b) => a - b);
  assert.deepEqual(sizes, [1, 1, 2]);
  for (const r of requests) {
    const key = r.headers['Idempotency-Key'] || r.headers['idempotency-key'] || r.body.idempotency_key || '';
    assert.ok(key.length > 0 && key.length <= 160, `expected bounded idempotency key <= 160 chars, got ${key.length}`);
  }
});

test('tools exec-parallel falls back to per-item execution on 402 pre-dispatch refusal and preserves 409 partial outcomes without re-dispatching', async (t) => {
  const calls402 = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { body } = decodeRequestBody(init);
    const tools = body.arguments?.tools || [];
    calls402.push(tools.map((item) => item.tool_slug));
    if (tools.some((item) => item.tool_slug === 'PAID_REMOTE_TOOL')) {
      return new Response(JSON.stringify({
        error: { code: 'payment_required', message: 'Quota exceeded for PAID_REMOTE_TOOL', status: 402 },
      }), { status: 402, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      successful: true,
      data: {
        results: tools.map((item, index) => ({
          tool_slug: item.tool_slug,
          index,
          response: { successful: true, data: { free: true } },
        })),
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const ctx402 = parallelContext([
    { tool_name: 'FREE_REMOTE_TOOL', arguments: {} },
    { tool_name: 'PAID_REMOTE_TOOL', arguments: {} },
  ]);
  const res402 = await ctx402.spec.handler(ctx402);
  // 1 batch attempt (402) + 2 individual fallback attempts
  assert.equal(calls402.length, 3);
  assert.equal(res402.data.results[0].status, 'ok');
  assert.equal(res402.data.results[1].status, 'error');

  const calls409 = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { body } = decodeRequestBody(init);
    calls409.push(body.tool_name);
    return new Response(JSON.stringify({
      error: {
        code: 'idempotency_outcome_unknown',
        message: 'Batch conflict after partial execution',
        status: 409,
        details: {
          results: [
            { index: 0, tool_slug: 'LOCAL_NOTIS_DATABASE_QUERY', response: { successful: true, data: { committed: true } } },
            { index: 1, tool_slug: 'LOCAL_NOTIS_SEARCH_THREADS', error: 'Outcome unknown' },
          ],
        },
      },
    }), { status: 409, headers: { 'content-type': 'application/json' } });
  });
  const ctx409 = parallelContext([
    { tool_name: 'LOCAL_NOTIS_DATABASE_QUERY', arguments: {} },
    { tool_name: 'LOCAL_NOTIS_SEARCH_THREADS', arguments: {} },
  ]);
  const res409 = await ctx409.spec.handler(ctx409);
  // 409 must NOT blindly re-dispatch siblings individually, and preserves committed slot 0
  assert.equal(calls409.length, 1);
  assert.equal(res409.data.results[0].status, 'ok');
  assert.equal(res409.data.results[1].status, 'error');
});
