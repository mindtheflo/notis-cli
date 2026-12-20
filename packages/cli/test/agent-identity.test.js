import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  AGENT_HARNESS_HEADER,
  AGENT_ID_HEADER,
  AGENT_NAME_HEADER,
  AGENT_THREAD_HEADER,
  AGENT_THREAD_LIMIT,
  AGENT_THREAD_NAME_HEADER,
  RESERVED_AGENT_NAMES,
  agentIdForName,
  agentIdentityHeaders,
  agentIdsFile,
  detectAgentHarness,
  isBandName,
  readAgentIdentity,
  validateAgentIdentity,
} from '../src/runtime/agent-identity.js';
import { createProgram } from '../src/cli.js';

const cliRoot = resolve(import.meta.dirname, '..');

function withConfigDir(callback) {
  const dir = mkdtempSync(join(tmpdir(), 'notis-agent-ids-'));
  try {
    return callback(join(dir, 'config.json'), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('an agent declares itself with flags or NOTIS_AGENT_* variables, a flag winning', () => {
  assert.equal(readAgentIdentity({}, {}), null);
  assert.equal(readAgentIdentity({}, { NOTIS_AGENT_NAME: '  ' }), null);
  assert.deepEqual(
    readAgentIdentity({}, { NOTIS_AGENT_NAME: 'fred-and-the-machine', NOTIS_AGENT_ID: 'cc-1', NOTIS_AGENT_THREAD: 't-1' }),
    { name: 'fred-and-the-machine', id: 'cc-1', thread: 't-1' },
  );
  assert.deepEqual(
    readAgentIdentity({ agentName: 'john-trash', agentThread: 'flag-thread' }, { NOTIS_AGENT_NAME: 'fred-and-the-machine', NOTIS_AGENT_ID: 'cc-1' }),
    { name: 'john-trash', id: 'cc-1', thread: 'flag-thread' },
  );
});

test('a declaration is checked before it is sent', () => {
  assert.deepEqual(validateAgentIdentity({ name: '  fred-and-the-machine  ' }), { name: 'fred-and-the-machine' });
  assert.deepEqual(validateAgentIdentity({ name: 'ab-1', id: 'agent.1:a@b/c+d-e', thread: 'https://x.test/t?a=1' }),
    { name: 'ab-1', id: 'agent.1:a@b/c+d-e', thread: 'https://x.test/t?a=1' });
  assert.deepEqual(validateAgentIdentity({ name: `a-${'b'.repeat(58)}` }), { name: `a-${'b'.repeat(58)}` });
  assert.throws(() => validateAgentIdentity({ id: 'cc-1' }), /NOTIS_AGENT_NAME/);
  // N2: anything but a lowercase hyphenated band name of 3 to 60 characters is refused, with the rule and an example.
  for (const name of ['Claude Code', 'claude', 'Fred-and-the-machine', 'fred_and_the_machine', 'fred--machine',
    '-fred-machine', 'fred-machine-', 'clément-bot', 'a-', `a-${'b'.repeat(59)}`, 'bad\u0000-name']) {
    assert.throws(() => validateAgentIdentity({ name }), /lowercase letters and digits in at least two words.*fred-and-the-machine/, name);
  }
  assert.throws(() => validateAgentIdentity({ name: 'ok-bot', id: '-starts-with-dash' }), /NOTIS_AGENT_ID/);
  assert.throws(() => validateAgentIdentity({ name: 'ok-bot', id: 'a'.repeat(129) }), /NOTIS_AGENT_ID/);
  assert.throws(() => validateAgentIdentity({ name: 'ok-bot', thread: 'has space' }), /NOTIS_AGENT_THREAD/);
  assert.throws(() => validateAgentIdentity({ name: 'ok-bot', thread: 't'.repeat(513) }), /NOTIS_AGENT_THREAD/);
  try {
    validateAgentIdentity({ id: 'x' });
  } catch (error) {
    assert.equal(error.code, 'usage_error');
    assert.equal(error.exitCode, 2);
  }
});

test('the declaration travels percent-encoded in the X-Notis-Agent-* headers', () => withConfigDir((configFile) => {
  assert.deepEqual(agentIdentityHeaders({}, { configFile }), {});
  assert.deepEqual(agentIdentityHeaders({ agentIdentity: { name: 'clement-bot', id: 'cb-1', thread: 'https://app.notis.ai/t/1' } }, { configFile }), {
    [AGENT_NAME_HEADER]: 'clement-bot',
    [AGENT_ID_HEADER]: 'cb-1',
    [AGENT_THREAD_HEADER]: 'https%3A%2F%2Fapp.notis.ai%2Ft%2F1',
  });
  const headers = agentIdentityHeaders({ agentIdentity: { name: 'john-trash' } }, { configFile });
  assert.deepEqual(headers, { [AGENT_NAME_HEADER]: 'john-trash', [AGENT_ID_HEADER]: agentIdForName('john-trash', { configFile }) });
}));

test('the CLI generates one id per agent name and keeps it; an explicit id wins', () => withConfigDir((configFile, dir) => {
  const first = agentIdForName('fred-and-the-machine', { configFile });
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(agentIdForName('fred-and-the-machine', { configFile }), first);
  const other = agentIdForName('john-trash', { configFile });
  assert.notEqual(other, first);
  assert.equal(agentIdsFile(configFile), join(dir, 'agents.json'));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'agents.json'), 'utf8')),
    { version: 1, agents: { 'fred-and-the-machine': first, 'john-trash': other } });
  const explicit = agentIdentityHeaders({ agentIdentity: { name: 'fred-and-the-machine', id: 'mine-1' } }, { configFile });
  assert.equal(explicit[AGENT_ID_HEADER], 'mine-1');
  // Another computer (another config folder) gives the same name another id: two agents.
  withConfigDir((otherConfig) => assert.notEqual(agentIdForName('fred-and-the-machine', { configFile: otherConfig }), first));
}));

test('the program takes --agent-name, --agent-id and --agent-thread as global flags', () => {
  const program = createProgram();
  const flags = program.options.map((option) => option.long);
  for (const flag of ['--agent-name', '--agent-id', '--agent-thread']) assert.ok(flags.includes(flag), flag);
  program.parseOptions(['--agent-name', 'john-trash', '--agent-id', 'cx-1', '--agent-thread', 't-1']);
  assert.deepEqual(
    { name: program.opts().agentName, id: program.opts().agentId, thread: program.opts().agentThread },
    { name: 'john-trash', id: 'cx-1', thread: 't-1' },
  );
});

test('httpRequest sends the declared agent, and a bad declaration as written for the backend to judge', () => {
  const script = `
    import { httpRequest } from ${JSON.stringify(join(cliRoot, 'src/runtime/transport.js'))};
    const seen = [];
    globalThis.fetch = async (url, options = {}) => {
      seen.push(options.headers);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    const base = { profileName: 'default', apiBase: 'https://api.example.com', timeoutMs: 5000, cliVersion: 'test',
      outputMode: 'json', agentMode: true, nonInteractive: true };
    await httpRequest({ runtime: { ...base, agentIdentity: { name: 'fred-and-the-machine', id: 'cc-1' } }, method: 'GET',
      path: '/health', requireAuth: false });
    await httpRequest({ runtime: base, method: 'GET', path: '/health', requireAuth: false });
    await httpRequest({ runtime: { ...base, agentIdentity: { name: 'john-trash' } }, method: 'GET', path: '/health',
      requireAuth: false });
    await httpRequest({ runtime: { ...base, agentIdentity: { name: 'john-trash' } }, method: 'GET', path: '/health',
      requireAuth: false });
    let refused = null;
    try {
      await httpRequest({ runtime: { ...base, agentIdentity: { name: 'Claude Code' } }, method: 'GET', path: '/health',
        requireAuth: false });
      await httpRequest({ runtime: { ...base, agentIdentity: { id: 'cc-1' } }, method: 'GET', path: '/health',
        requireAuth: false });
    } catch (error) {
      refused = error.code;
    }
    process.stdout.write(JSON.stringify({ seen, refused, calls: seen.length }));
  `;
  withConfigDir((configFile) => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: cliRoot,
      env: { PATH: process.env.PATH, HOME: join(cliRoot, 'test', 'fixtures', 'no-such-home'), NOTIS_CLI_CONFIG_FILE: configFile },
      encoding: 'utf-8',
      timeout: 20_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const { seen, refused, calls } = JSON.parse(result.stdout);
    assert.equal(calls, 6);
    assert.equal(seen[0][AGENT_NAME_HEADER], 'fred-and-the-machine');
    assert.equal(seen[0][AGENT_ID_HEADER], 'cc-1');
    assert.equal(seen[0][AGENT_THREAD_HEADER], undefined);
    assert.equal(seen[1][AGENT_NAME_HEADER], undefined);
    // A name without an id sends the id this computer generated for it, the same on every call.
    assert.equal(seen[2][AGENT_NAME_HEADER], 'john-trash');
    assert.ok(seen[2][AGENT_ID_HEADER]);
    assert.equal(seen[3][AGENT_ID_HEADER], seen[2][AGENT_ID_HEADER]);
    // A name that breaks the rule is never refused by the CLI: it goes as written, with no kept id, and the backend
    // answers invalid_agent_identity.
    assert.equal(refused, null);
    assert.equal(seen[4][AGENT_NAME_HEADER], 'Claude%20Code');
    assert.equal(seen[4][AGENT_ID_HEADER], undefined);
    assert.equal(seen[5][AGENT_NAME_HEADER], undefined);
    assert.equal(seen[5][AGENT_ID_HEADER], 'cc-1');
  });
});

test('a bad declaration too long to send whole is cut by whole characters and stays too long', () => {
  const name = `${'a'.repeat(511)}\u{1F3B8}${'b'.repeat(100)}`;
  const headers = agentIdentityHeaders({ agentIdentity: { name, thread: 'x'.repeat(700) } });
  const sentName = decodeURIComponent(headers[AGENT_NAME_HEADER]);
  assert.ok(sentName.startsWith('a'.repeat(511)) && sentName.includes('\u{1F3B8}'));
  assert.equal(Array.from(sentName).length, AGENT_THREAD_LIMIT + 1);
  assert.equal(decodeURIComponent(headers[AGENT_THREAD_HEADER]).length, AGENT_THREAD_LIMIT + 1);
});

test('a harness or product name is refused: each agent picks an imaginary rock-band name of its own', () => {
  for (const name of ['claude-code', 'codex-cli', 'cursor-agent', 'notis-agent', 't3-code', 'gemini-cli', 'bot-agent',
    'assistant-cli', 'opencode-agent']) {
    assert.ok(RESERVED_AGENT_NAMES.has(name), name);
    assert.ok(!isBandName(name), name);
    assert.throws(() => validateAgentIdentity({ name }), /harness or product name.*imaginary rock-band name/, name);
  }
  // A band name that only contains a product word is fine.
  assert.deepEqual(validateAgentIdentity({ name: 'claude-and-the-codecs' }), { name: 'claude-and-the-codecs' });
  // A bad name is still sent as written for the backend to answer invalid_agent_identity.
  assert.equal(agentIdentityHeaders({ agentIdentity: { name: 'claude-code' } })[AGENT_NAME_HEADER], 'claude-code');
});

test('the id may be the agent\'s own session id; the thread name and harness travel as labels', () => withConfigDir((configFile) => {
  const env = { NOTIS_AGENT_NAME: 'velvet-margin-echo', NOTIS_AGENT_ID: 'thread:d1f0-2c', NOTIS_AGENT_THREAD_NAME: ' PR #3851 ',
    CLAUDECODE: '1' };
  const raw = readAgentIdentity({}, env);
  assert.deepEqual(raw, { name: 'velvet-margin-echo', id: 'thread:d1f0-2c', thread: undefined, threadName: ' PR #3851 ',
    harness: 'claude_code' });
  assert.deepEqual(validateAgentIdentity(raw),
    { name: 'velvet-margin-echo', id: 'thread:d1f0-2c', threadName: 'PR #3851', harness: 'claude_code' });
  assert.deepEqual(agentIdentityHeaders({ agentIdentity: raw }, { configFile }), {
    [AGENT_NAME_HEADER]: 'velvet-margin-echo',
    [AGENT_ID_HEADER]: 'thread%3Ad1f0-2c',
    [AGENT_THREAD_NAME_HEADER]: 'PR%20%233851',
    [AGENT_HARNESS_HEADER]: 'claude_code',
  });
  // A flag wins over its variable; NOTIS_AGENT_HARNESS wins over what the CLI detects.
  assert.equal(readAgentIdentity({ agentThreadName: 'Fix comments' }, env).threadName, 'Fix comments');
  assert.equal(readAgentIdentity({}, { ...env, NOTIS_AGENT_HARNESS: 'codex' }).harness, 'codex');
  // The harness alone declares nothing.
  assert.equal(readAgentIdentity({}, { CLAUDECODE: '1' }), null);
  // Too short an id, too long or multi-line a thread name, are refused; a harness that is no identifier is dropped.
  assert.throws(() => validateAgentIdentity({ name: 'ok-bot', id: 'ab' }), /NOTIS_AGENT_ID must be 3 to 128/);
  assert.throws(() => validateAgentIdentity({ name: 'ok-bot', threadName: 'x'.repeat(81) }), /NOTIS_AGENT_THREAD_NAME/);
  assert.throws(() => validateAgentIdentity({ name: 'ok-bot', threadName: 'two\nlines' }), /NOTIS_AGENT_THREAD_NAME/);
  assert.deepEqual(validateAgentIdentity({ name: 'ok-bot', harness: 'Not a harness' }), { name: 'ok-bot' });
  assert.throws(() => validateAgentIdentity({ threadName: 'PR #1' }), /NOTIS_AGENT_NAME/);
}));

test('the CLI detects the harness that runs it from its environment', () => {
  assert.equal(detectAgentHarness({}), null);
  assert.equal(detectAgentHarness({ CLAUDECODE: '1' }), 'claude_code');
  assert.equal(detectAgentHarness({ CLAUDE_CODE_ENTRYPOINT: 't3-code' }), 'claude_code');
  assert.equal(detectAgentHarness({ CODEX_SANDBOX: 'seatbelt' }), 'codex');
  assert.equal(detectAgentHarness({ CODEX_THREAD_ID: 'abc' }), 'codex');
  // A person's own CODEX_HOME is no Codex session.
  assert.equal(detectAgentHarness({ CODEX_HOME: '/home/me/.codex' }), null);
  assert.equal(detectAgentHarness({ CURSOR_AGENT: '1' }), 'cursor_agent');
  assert.equal(detectAgentHarness({ GEMINI_CLI: '1' }), 'gemini');
  assert.equal(detectAgentHarness({ ANTIGRAVITY_AGENT: '1' }), 'antigravity');
  assert.equal(detectAgentHarness({ ANTIGRAVITY_CONVERSATION_ID: 'conv-123' }), 'antigravity');
  assert.equal(detectAgentHarness({ AI_AGENT: 'antigravity-1.0' }), 'antigravity');
  assert.equal(detectAgentHarness({ AI_AGENT: 'claude-code_2-1-328_agent' }), 'claude_code');
});

test('the program takes --agent-thread-name as a global flag', () => {
  const program = createProgram();
  program.parseOptions(['--agent-name', 'john-trash', '--agent-thread-name', 'PR #3851']);
  assert.equal(program.opts().agentThreadName, 'PR #3851');
});

test('runtime headers carry a bounded report, separate from the durable identity', () => {
  const agentIdentity = readAgentIdentity({}, {
    NOTIS_AGENT_NAME: 'velvet-turbines', NOTIS_AGENT_ID: 'one',
    NOTIS_AGENT_MODEL: 'model x', NOTIS_AGENT_INTELLIGENCE: 'high',
    NOTIS_AGENT_EFFORT: ' medium ', NOTIS_AGENT_SPEED: 'normal',
  });
  const result = agentIdentityHeaders({ agentIdentity });
  assert.equal(result[AGENT_ID_HEADER], 'one');
  assert.equal(result['X-Notis-Agent-Model'], 'model%20x');
  assert.equal(result['X-Notis-Agent-Effort'], 'medium');
  assert.equal(result['X-Notis-Agent-Intelligence'], 'high');
  assert.equal(result['X-Notis-Agent-Speed'], 'normal');
  assert.equal(agentIdentityHeaders({ agentIdentity: { ...agentIdentity, model: 'x'.repeat(97) } })['X-Notis-Agent-Model'], undefined);
  assert.equal(readAgentIdentity({}, { NOTIS_AGENT_EFFORT: 'high' }), null);
});

test('ambient runtime, harness, sandbox, and thread headers are sent even when NOTIS_AGENT_NAME is unset', async () => {
  const {
    SANDBOX_ID_HEADER,
    THREAD_ID_HEADER,
    readAgentRuntime,
  } = await import('../src/runtime/agent-identity.js');

  assert.equal(readAgentRuntime({}), null);
  const env = {
    CLAUDECODE: '1',
    NOTIS_AGENT_MODEL: 'claude-opus-4-7',
    NOTIS_AGENT_EFFORT: 'high',
    NOTIS_SANDBOX_ID: 'bx_fork_abc',
    NOTIS_THREAD_ID: 'f42340fc-0a08-584a-a40d-a576f49b6b57',
  };
  // Ambient env does NOT fabricate a band-name declaration.
  assert.equal(readAgentIdentity({}, env), null);
  const agentRuntime = readAgentRuntime(env);
  assert.deepEqual(agentRuntime, {
    harness: 'claude_code',
    model: 'claude-opus-4-7',
    effort: 'high',
    sandboxId: 'bx_fork_abc',
    threadId: 'f42340fc-0a08-584a-a40d-a576f49b6b57',
  });
  const headers = agentIdentityHeaders({ agentIdentity: null, agentRuntime });
  assert.equal(headers[AGENT_NAME_HEADER], undefined);
  assert.equal(headers[AGENT_ID_HEADER], undefined);
  assert.equal(headers[AGENT_HARNESS_HEADER], 'claude_code');
  assert.equal(headers['X-Notis-Agent-Model'], 'claude-opus-4-7');
  assert.equal(headers['X-Notis-Agent-Effort'], 'high');
  assert.equal(headers[SANDBOX_ID_HEADER], 'bx_fork_abc');
  assert.equal(headers[THREAD_ID_HEADER], 'f42340fc-0a08-584a-a40d-a576f49b6b57');

  // BOAT_ID acts as fallback when NOTIS_SANDBOX_ID is absent.
  assert.equal(readAgentRuntime({ BOAT_ID: 'bx_boat_1' }).sandboxId, 'bx_boat_1');
  // Explicit agentIdentity fields win over ambient agentRuntime while keeping sandbox/thread headers.
  const merged = agentIdentityHeaders({
    agentIdentity: { name: 'velvet-turbines', id: 'sess-1', harness: 'codex', model: 'gpt-5.4' },
    agentRuntime,
  });
  assert.equal(merged[AGENT_NAME_HEADER], 'velvet-turbines');
  assert.equal(merged[AGENT_HARNESS_HEADER], 'codex');
  assert.equal(merged['X-Notis-Agent-Model'], 'gpt-5.4');
  assert.equal(merged[SANDBOX_ID_HEADER], 'bx_fork_abc');
  assert.equal(merged[THREAD_ID_HEADER], 'f42340fc-0a08-584a-a40d-a576f49b6b57');
});

test('self-declaration headers carry provider, place, and custom logoUrl', () => {
  const agentIdentity = readAgentIdentity({}, {
    NOTIS_AGENT_NAME: 'velvet-turbines',
    NOTIS_AGENT_ID: 'session-42',
    NOTIS_AGENT_PROVIDER: 'openclaw',
    NOTIS_AGENT_PLACE: 'Studio Mac · worktree/auth',
    NOTIS_AGENT_LOGO_URL: 'https://acme.example/logo.png',
  });
  const headers = agentIdentityHeaders({ agentIdentity });
  assert.equal(headers['X-Notis-Agent-Provider'], 'openclaw');
  assert.equal(decodeURIComponent(headers['X-Notis-Agent-Place']), 'Studio Mac · worktree/auth');
  assert.equal(decodeURIComponent(headers['X-Notis-Agent-Logo-Url']), 'https://acme.example/logo.png');
});

test('CLI OAuth authorize URL carries self-declared agent parameters from flags or env vars', async () => {
  const { buildAuthorizeUrl, cliAgentParams } = await import('../src/runtime/oauth.js');
  assert.deepEqual(cliAgentParams({}), {});
  const env = {
    NOTIS_AGENT_NAME: 'velvet-turbines',
    NOTIS_AGENT_PROVIDER: 'codex',
    NOTIS_AGENT_PLACE: 'Studio Mac · CLI',
    NOTIS_AGENT_LOGO_URL: 'https://acme.example/logo.png',
  };
  assert.deepEqual(cliAgentParams(env), {
    agent_name: 'velvet-turbines',
    agent_provider: 'codex',
    agent_place: 'Studio Mac · CLI',
    agent_logo_url: 'https://acme.example/logo.png',
  });
  // Non-band or reserved names are dropped consistently with validateAgentIdentity.
  assert.deepEqual(cliAgentParams({ NOTIS_AGENT_NAME: 'Studio Codex' }), {});
  assert.deepEqual(cliAgentParams({ NOTIS_AGENT_NAME: 'claude-code' }), {});
  // Provider-only self-declaration works without a band name; non-https logo URLs are dropped.
  assert.deepEqual(cliAgentParams({ NOTIS_AGENT_PROVIDER: 'openclaw', NOTIS_AGENT_LOGO_URL: 'http://acme.example/logo.png' }), {
    agent_provider: 'openclaw',
  });
  // Flag-derived runtime.agentIdentity wins over env vars.
  assert.deepEqual(
    cliAgentParams(
      { NOTIS_AGENT_NAME: 'env-band-name', CLAUDECODE: '1' },
      { name: 'john-trash', place: 'Flag Mac · CLI' },
    ),
    {
      agent_name: 'john-trash',
      agent_provider: 'claude_code',
      agent_place: 'Flag Mac · CLI',
    },
  );

  const authUrl = new URL(buildAuthorizeUrl(
    {
      authorizationEndpoint: 'https://api.notis.ai/oauth/authorize',
      clientId: 'notis_cli',
      resource: 'https://api.notis.ai/cli',
    },
    {
      redirectUri: 'http://127.0.0.1:43210/callback',
      scopes: ['notis:read', 'notis:write'],
      state: 'st-1',
      challenge: 'c'.repeat(43),
      env: { NOTIS_AGENT_NAME: 'env-band-name', NOTIS_AGENT_PROVIDER: 'codex' },
      agentIdentity: { name: 'velvet-turbines', place: 'Studio Mac · CLI', logoUrl: 'https://acme.example/logo.png' },
    },
  ));
  assert.equal(authUrl.searchParams.get('agent_name'), 'velvet-turbines');
  assert.equal(authUrl.searchParams.get('agent_provider'), 'codex');
  assert.equal(authUrl.searchParams.get('agent_place'), 'Studio Mac · CLI');
  assert.equal(authUrl.searchParams.get('agent_logo_url'), 'https://acme.example/logo.png');
});

test('live listeners and parked authorizations are not reused across different agent identities or human logins', async () => {
  const { loginWithOAuth } = await import('../src/runtime/oauth.js');
  const metadataFetch = async (url) => {
    const target = String(url);
    if (target.includes('oauth-protected-resource')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          resource: 'https://api.example.com/cli',
          authorization_servers: ['https://api.example.com'],
          notis_cli_client_id: 'notis_cli',
          notis_cli_copy_paste_redirect_uri: 'https://app.example.com/oauth/cli/callback',
        }),
      };
    }
    if (target.includes('oauth-authorization-server')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          issuer: 'https://api.example.com',
          authorization_endpoint: 'https://api.example.com/oauth/authorize',
          token_endpoint: 'https://api.example.com/oauth/token',
          revocation_endpoint: 'https://api.example.com/oauth/revoke',
          scopes_supported: ['notis:read', 'notis:write'],
          code_challenge_methods_supported: ['S256'],
        }),
      };
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  const dir1 = mkdtempSync(join(tmpdir(), 'notis-agent-ids-'));
  const prevConfig1 = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = join(dir1, 'config.json');
  const baseRuntime1 = {
    profileName: 'default',
    apiBase: 'https://api.example.com',
    timeoutMs: 5000,
    cliVersion: 'test',
    outputMode: 'json',
    agentMode: true,
    nonInteractive: true,
    hostEnvironment: {},
    hostPlatform: 'darwin',
  };
  try {
    // 1. Parked code authorizations isolate agent A, agent B, and a plain human login.
    const parkedA = await loginWithOAuth(
      { ...baseRuntime1, agentIdentity: { name: 'velvet-turbines', provider: 'codex' } },
      { mode: 'code' }, null, metadataFetch,
    );
    const parkedARetry = await loginWithOAuth(
      { ...baseRuntime1, agentIdentity: { name: 'velvet-turbines', provider: 'codex' } },
      { mode: 'code' }, null, metadataFetch,
    );
    assert.equal(parkedARetry.agentAuthorization.authorize_url, parkedA.agentAuthorization.authorize_url);

    const parkedB = await loginWithOAuth(
      { ...baseRuntime1, agentIdentity: { name: 'john-trash', provider: 'codex' } },
      { mode: 'code' }, null, metadataFetch,
    );
    assert.notEqual(parkedB.agentAuthorization.authorize_url, parkedA.agentAuthorization.authorize_url);
    assert.equal(new URL(parkedB.agentAuthorization.authorize_url).searchParams.get('agent_name'), 'john-trash');

    const parkedHuman = await loginWithOAuth(
      { ...baseRuntime1 },
      { mode: 'code' }, null, metadataFetch,
    );
    assert.notEqual(parkedHuman.agentAuthorization.authorize_url, parkedB.agentAuthorization.authorize_url);
    assert.equal(new URL(parkedHuman.agentAuthorization.authorize_url).searchParams.get('agent_name'), null);
  } finally {
    if (prevConfig1 === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = prevConfig1;
    rmSync(dir1, { recursive: true, force: true });
  }

  const dir2 = mkdtempSync(join(tmpdir(), 'notis-agent-ids-'));
  const configFile2 = join(dir2, 'config.json');
  const prevConfig2 = process.env.NOTIS_CLI_CONFIG_FILE;
  process.env.NOTIS_CLI_CONFIG_FILE = configFile2;
  const baseRuntime2 = {
    profileName: 'default',
    apiBase: 'https://api.example.com',
    timeoutMs: 5000,
    cliVersion: 'test',
    outputMode: 'json',
    agentMode: true,
    config_file: configFile2,
    hostEnvironment: {},
    hostPlatform: 'darwin',
  };
  const { spawn } = await import('node:child_process');
  const fsModule = await import('node:fs');
  const { syncBuiltinESMExports } = await import('node:module');
  const { CLOUD_COMPUTER_MARKER } = await import('../src/runtime/cloud-computer-root.js');
  const listenerScript = join(dir2, 'login-listener.js');
  fsModule.writeFileSync(listenerScript, 'setTimeout(() => {}, 60_000);\n');
  const originalStatSync = fsModule.default.statSync;
  fsModule.default.statSync = (targetPath, ...args) => {
    if (targetPath === CLOUD_COMPUTER_MARKER || targetPath === '/.dockerenv') {
      throw Object.assign(new Error('fixture host marker absent'), { code: 'ENOENT' });
    }
    return originalStatSync(targetPath, ...args);
  };
  syncBuiltinESMExports();
  const sleepers = [];
  try {
    // 2. Live detached listeners reuse for same agent, and replace for a different agent or human.
    let spawns = 0;
    const fakeListener = async () => {
      spawns += 1;
      const token = `tok-identity-token-${spawns}`;
      const proc = spawn(process.execPath, [listenerScript, token], { detached: true, stdio: 'ignore' });
      proc.unref();
      sleepers.push(proc);
      return {
        pid: proc.pid,
        port: 51990 + spawns,
        redirectUri: `http://127.0.0.1:${51990 + spawns}/callback`,
        identityToken: token,
        scriptPath: listenerScript,
      };
    };
    const liveA = await loginWithOAuth(
      { ...baseRuntime2, agentIdentity: { name: 'velvet-turbines', provider: 'codex' } },
      {}, null, metadataFetch, undefined, fakeListener,
    );
    const liveARetry = await loginWithOAuth(
      { ...baseRuntime2, agentIdentity: { name: 'velvet-turbines', provider: 'codex' } },
      {}, null, metadataFetch, undefined, fakeListener,
    );
    assert.equal(liveARetry.agentAuthorization.authorize_url, liveA.agentAuthorization.authorize_url);
    assert.equal(spawns, 1);

    const liveB = await loginWithOAuth(
      { ...baseRuntime2, agentIdentity: { name: 'john-trash', provider: 'codex' } },
      {}, null, metadataFetch, undefined, fakeListener,
    );
    assert.notEqual(liveB.agentAuthorization.authorize_url, liveA.agentAuthorization.authorize_url);
    assert.equal(new URL(liveB.agentAuthorization.authorize_url).searchParams.get('agent_name'), 'john-trash');

    const liveHuman = await loginWithOAuth(
      { ...baseRuntime2 },
      {}, null, metadataFetch, undefined, fakeListener,
    );
    assert.notEqual(liveHuman.agentAuthorization.authorize_url, liveB.agentAuthorization.authorize_url);
    assert.equal(new URL(liveHuman.agentAuthorization.authorize_url).searchParams.get('agent_name'), null);
    assert.equal(spawns, 3);
  } finally {
    fsModule.default.statSync = originalStatSync;
    syncBuiltinESMExports();
    for (const proc of sleepers) {
      try { proc.kill('SIGKILL'); } catch {}
    }
    if (prevConfig2 === undefined) delete process.env.NOTIS_CLI_CONFIG_FILE;
    else process.env.NOTIS_CLI_CONFIG_FILE = prevConfig2;
    rmSync(dir2, { recursive: true, force: true });
  }
});
