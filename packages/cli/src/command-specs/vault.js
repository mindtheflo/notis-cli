// `notis vault`: unified personal, Space and repository secret Vault CLI (TOL-045..053, Vault spec §9).
//
// Values are encrypted in Notis (EU backend) and never shown again:
// - `list` shows names, last_four, scopes and Spaces (never values).
// - `set` reads values from hidden TTY prompt, --stdin or --file (never CLI arguments).
// - `link` / `unlink` / `delete` manage Space links and permanent deletion.
// - `activity` lists the 90-day audit log.
// - `request` creates a 15-minute single-save link for missing keys.
// - `run` injects requested Vault keys into a child process's environment and scrubs stdout/stderr.
// - `env` starts a subshell or prints `export` statements only when explicitly requested (never default).
// - `check-env` compares a `.env.example` file against stored Vault/repository keys (names only).

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { startVaultSwapProxy } from '../lib/vault-swap-proxy.js';
import { httpRequest } from '../runtime/transport.js';
import { usageError } from '../runtime/errors.js';
import { runEnvFileSyncCommand } from './repository-secrets.js';

const PATH = '/vault';
const HOST_EDIT_GUIDANCE = 'Only the owner can set hosts on the key card in the Notis Portal. The card cannot edit hosts while a key is protected.';
const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const MIN_SCRUB_LENGTH = 8;

async function call(ctx, body) {
  return httpRequest({ runtime: ctx.runtime, method: 'POST', path: PATH, body });
}

function splitCsv(raw) {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  return items
    .flatMap(entry => String(entry).split(','))
    .map(part => part.trim())
    .filter(Boolean);
}

/** Build a single-pass scrubber replacing raw, base64 (std/url, padded/unpadded), URL-encoded and JSON-escaped forms. */
export function buildScrubber(variables) {
  const map = new Map();
  for (const [name, value] of Object.entries(variables || {})) {
    if (typeof value !== 'string' || value.length < MIN_SCRUB_LENGTH) continue;
    const replacement = `${name} hidden`;
    const buf = Buffer.from(value, 'utf8');
    const b64Std = buf.toString('base64');
    const b64Url = buf.toString('base64url');
    const variants = [
      value,
      b64Std,
      b64Std.replace(/=+$/, ''),
      b64Url,
      encodeURIComponent(value),
      encodeURIComponent(value).replace(/%20/g, '+'),
      JSON.stringify(value).slice(1, -1),
    ];
    for (const needle of variants) {
      if (needle.length >= MIN_SCRUB_LENGTH && !map.has(needle)) {
        map.set(needle, replacement);
      }
    }
  }
  if (!map.size) return text => text;
  const needles = [...map.keys()].sort((a, b) => b.length - a.length);
  const escaped = needles.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(escaped.join('|'), 'g');
  return text => (typeof text === 'string' && text ? text.replace(re, match => map.get(match) || match) : text);
}

/** Prompt silently on TTY without echoing characters. */
function readHiddenPrompt(promptText) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(usageError('Pass --stdin or --file <path> when not attached to an interactive terminal.'));
      return;
    }
    process.stderr.write(promptText);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode?.(Boolean(wasRaw));
      stdin.pause();
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\u0003') { // Ctrl-C
          cleanup();
          process.stderr.write('\n');
          reject(usageError('Cancelled.'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          cleanup();
          process.stderr.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function readSecretValue(ctx, name) {
  if (ctx.options.file && ctx.options.stdin) throw usageError('Choose --file or --stdin, not both.');
  if (ctx.options.file) {
    return readFileSync(ctx.options.file, 'utf8').replace(/\r?\n$/, '');
  }
  if (ctx.options.stdin) {
    return readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  }
  return readHiddenPrompt(`Enter value for ${name} (input hidden): `);
}

function makeStreamScrubber(variables, write) {
  const scrub = buildScrubber(variables);
  let maxNeedle = 0;
  for (const rawValue of Object.values(variables || {})) {
    if (typeof rawValue !== 'string' || rawValue.length < MIN_SCRUB_LENGTH) continue;
    const len = Math.max(
      rawValue.length,
      Buffer.from(rawValue, 'utf8').toString('base64').length,
      encodeURIComponent(rawValue).length,
      JSON.stringify(rawValue).length,
    );
    if (len > maxNeedle) maxNeedle = len;
  }
  const keep = maxNeedle > 1 ? maxNeedle - 1 : 0;
  let pending = '';
  return {
    push(chunk) {
      if (!chunk) return;
      const combined = scrub(pending + chunk);
      if (keep === 0) {
        write(combined);
        pending = '';
        return;
      }
      if (combined.length > keep) {
        write(combined.slice(0, combined.length - keep));
        pending = combined.slice(combined.length - keep);
      } else {
        pending = combined;
      }
    },
    flush() {
      if (pending) {
        write(scrub(pending));
        pending = '';
      }
    },
  };
}

/** Spawn command with injected env, scrubbing known Vault values from stdout & stderr. */
export function runScrubbedCommand(argv, env, variables, { stdout = process.stdout, stderr = process.stderr } = {}) {
  const outScrubber = makeStreamScrubber(variables, s => stdout.write(s));
  const errScrubber = makeStreamScrubber(variables, s => stderr.write(s));
  return new Promise((resolve) => {
    let child;
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      outScrubber.flush();
      errScrubber.flush();
      stopForwarding();
      resolve(code);
    };
    const forward = (signal) => {
      if (signal === 'SIGINT' && process.stdin.isTTY) return;
      try { child?.kill(signal); } catch { /* already gone */ }
    };
    const stopForwarding = () => { for (const signal of FORWARDED_SIGNALS) process.removeListener(signal, forward); };
    for (const signal of FORWARDED_SIGNALS) process.on(signal, forward);
    try {
      child = spawn(argv[0], argv.slice(1), { stdio: ['inherit', 'pipe', 'pipe'], env });
    } catch (error) {
      process.stderr.write(`notis vault run: could not start ${argv[0]} (${error?.code || 'error'})\n`);
      finish(127);
      return;
    }
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', chunk => outScrubber.push(chunk));
    child.stderr?.on('data', chunk => errScrubber.push(chunk));
    child.stdout?.on('end', () => outScrubber.flush());
    child.stderr?.on('end', () => errScrubber.flush());
    child.once('error', (error) => {
      process.stderr.write(`notis vault run: could not start ${argv[0]} (${error?.code || 'error'})\n`);
      finish(error?.code === 'ENOENT' ? 127 : 126);
    });
    child.once('close', (code, signal) => {
      finish(typeof code === 'number' ? code : 128 + (constants.signals[signal] || 0));
    });
  });
}

async function runVaultCommand(runtime, argv, variables, payload) {
  const env = { ...process.env, ...variables, NOTIS_VAULT_KEY_NAMES: Object.keys(variables).sort().join(',') };
  if (!Object.keys(payload?.standin_hosts || {}).length) return runScrubbedCommand(argv, env, variables);
  const proxy = await startVaultSwapProxy(runtime, payload);
  try {
    const password = new URL(proxy.env.HTTPS_PROXY).password;
    return await runScrubbedCommand(argv, { ...env, ...proxy.env }, {
      ...variables, 'Vault proxy': password, 'Vault proxy auth': 'notis:' + password,
    });
  } finally {
    proxy.close();
  }
}

function formatKeyLine(key) {
  const tail = key.last_four ? `••••${key.last_four}` : '••••';
  const scopes = [];
  if (Array.isArray(key.links) && key.links.length) {
    scopes.push(...key.links.map(l => l.space_name || l.space_id));
  }
  if (Array.isArray(key.repositories) && key.repositories.length) {
    scopes.push(...key.repositories.map(r => `repo:${r.repository}`));
  } else if (key.repository) {
    scopes.push(`repo:${key.repository}`);
  }
  const scope = scopes.length ? scopes.join(', ') : 'Only me';
  const prot = key.protected ? '  [protected]' : '';
  return `${key.name}  ${tail}  [${scope}]${prot}  ${key.id}`;
}

async function resolveKeyIdByNameOrId(ctx, keyArg) {
  const raw = String(keyArg || '').trim();
  if (!raw) throw usageError('Provide a Vault key name or id.');
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) return raw;
  const { payload } = await call(ctx, { action: 'list' });
  const keys = Array.isArray(payload?.keys) ? payload.keys : [];
  const matches = keys.filter(k => k.name === raw);
  if (!matches.length) throw usageError(`No Vault key named "${raw}" was found.`);
  if (matches.length > 1) throw usageError(`Multiple Vault keys are named "${raw}". Pass the key id instead.`);
  return matches[0].id;
}

export const vaultCommandSpecs = [{
  command_path: ['vault', 'list'],
  summary: 'List your Vault keys (personal, Space-linked, and repository-linked). Values are never shown.',
  when_to_use: 'Inspect stored Vault key names, masked last four characters, and linked Spaces or repositories.',
  args_schema: {
    options: [
      { flags: '--space <space_id>', description: 'Filter to keys linked to this Space.' },
      { flags: '--repository <name>', description: 'Filter to keys linked to this repository.' },
    ],
  },
  examples: ['notis vault list', 'notis vault list --repository notis'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const { payload, requestId } = await call(ctx, {
      action: 'list',
      ...(ctx.options.space ? { space_id: ctx.options.space } : {}),
      ...(ctx.options.repository ? { repository: ctx.options.repository } : {}),
    });
    const keys = Array.isArray(payload?.keys) ? payload.keys : [];
    const repoSecrets = Array.isArray(payload?.repository_secrets) ? payload.repository_secrets : [];
    const lines = [
      ...keys.map(formatKeyLine),
      ...repoSecrets.map(s => `${s.name}  ${s.last_four ? `••••${s.last_four}` : '••••'}  [repo:${s.repository}]`),
    ];
    return ctx.output.emitSuccess({
      command: 'vault list',
      data: payload,
      meta: { mutating: false, request_id: requestId },
      humanSummary: lines.length ? lines.join('\n') : 'No keys in your Vault yet.',
    });
  },
}, {
  command_path: ['vault', 'set'],
  summary: 'Store or replace a Vault key, encrypted. Reads from hidden prompt, --stdin or --file (never an argument).',
  when_to_use: 'Save a personal, Space-linked, or repository-linked API key into Notis Vault without putting the secret in shell history.',
  args_schema: {
    arguments: [{ token: '<name>', key: 'name', description: 'Variable name, such as STRIPE_SECRET_KEY.' }],
    options: [
      { flags: '--space <space_id>', description: 'Link the key to this Space.' },
      { flags: '--repository <name>', description: 'Link the key to this repository.' },
      { flags: '--description <text>', description: 'Short note describing what this key is for.' },
      { flags: '--hosts <hosts>', description: 'Comma-separated or repeatable destination hostnames (e.g. api.stripe.com) to protect this key by default.', collect: true },
      { flags: '--stdin', description: 'Read the secret value from standard input.' },
      { flags: '--file <path>', description: 'Read the secret value from a file.' },
    ],
  },
  examples: [
    'notis vault set STRIPE_SECRET_KEY',
    'printf %s "$KEY" | notis vault set STRIPE_SECRET_KEY --repository notis --stdin',
  ],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const name = String(ctx.args.name || '').trim();
    if (!KEY_NAME.test(name)) throw usageError('Key name must look like an environment variable (e.g. STRIPE_SECRET_KEY).');
    const rawHosts = ctx.options?.hosts;
    const hostsSpecified = Array.isArray(rawHosts) ? rawHosts.length > 0 : rawHosts !== undefined;
    const hosts = splitCsv(rawHosts);
    if (hostsSpecified && !hosts.length) {
      throw usageError('--hosts requires at least one hostname (e.g. api.stripe.com).');
    }
    const value = await readSecretValue(ctx, name);
    if (!value) throw usageError('Key value cannot be empty.');
    const { payload, requestId } = await call(ctx, {
      action: 'set',
      name,
      value,
      ...(ctx.options.space ? { space_id: ctx.options.space } : {}),
      ...(ctx.options.repository ? { repository: ctx.options.repository } : {}),
      ...(ctx.options.description ? { description: ctx.options.description } : {}),
      ...(hosts.length ? { allowed_hosts: hosts } : {}),
      source: 'cli',
    });
    const tail = payload?.key?.last_four ? ` (••••${payload.key.last_four})` : '';
    const warnings = [];
    if (hosts.length && payload?.key?.protected !== true) {
      warnings.push('Saved the key, but the server did not confirm protection. Check the allowed hosts on the key card in the Notis Portal.');
    }
    const protNote = payload?.key?.protected ? ' Marked protected by default.' : '';
    return ctx.output.emitSuccess({
      command: 'vault set',
      data: payload,
      warnings,
      requestId,
      meta: { mutating: true },
      humanSummary: `${payload?.replaced ? 'Replaced' : 'Saved'} ${name}${tail} in Vault.${protNote} It is never shown again.`,
    });
  },
}, {
  command_path: ['vault', 'protect'],
  summary: 'Turn on protection for an existing Vault key using its saved or known service hosts.',
  when_to_use: `Protect an existing key. ${HOST_EDIT_GUIDANCE} Only the owner can turn protection off in the Portal.`,
  args_schema: {
    arguments: [{ token: '<key>', key: 'key', description: 'Vault key name or UUID.' }],
    options: [
      { flags: '--hosts <hosts>', description: `Unsupported for existing keys. ${HOST_EDIT_GUIDANCE}`, collect: true },
    ],
  },
  examples: ['notis vault protect STRIPE_SECRET_KEY'],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    if (ctx.options?.hosts?.length) {
      throw usageError(HOST_EDIT_GUIDANCE);
    }
    const keyId = await resolveKeyIdByNameOrId(ctx, ctx.args.key);
    const { payload, requestId } = await call(ctx, {
      action: 'set_protection',
      key_id: keyId,
      protected: true,
    });
    const bound = Array.isArray(payload?.allowed_hosts) ? payload.allowed_hosts.join(', ') : '';
    return ctx.output.emitSuccess({
      command: 'vault protect',
      data: payload,
      requestId,
      meta: { mutating: true },
      humanSummary: `Protected ${payload?.key?.name || ctx.args.key}${bound ? ` (${bound})` : ''}.`,
    });
  },
}, {
  command_path: ['vault', 'link'],
  summary: 'Link an existing Vault key to a Space you edit or a repository.',
  when_to_use: 'Share a stored Vault key with a Space or repository so its commands or functions can use it.',
  args_schema: {
    arguments: [
      { token: '<key>', key: 'key', description: 'Vault key name or UUID.' },
      { token: '[space_id]', key: 'space_id', description: 'Space UUID to link (omit when using --repository).' },
    ],
    options: [
      { flags: '--repository <name>', description: 'Repository short name to link instead of a Space.' },
      { flags: '--alias <name>', description: 'Optional variable name inside that Space or repository.' },
    ],
  },
  examples: ['notis vault link STRIPE_SECRET_KEY <space_id>', 'notis vault link STRIPE_SECRET_KEY --repository notis'],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const keyId = await resolveKeyIdByNameOrId(ctx, ctx.args.key);
    const spaceId = String(ctx.args.space_id || '').trim();
    const repository = String(ctx.options.repository || '').trim();
    if (spaceId && repository) throw usageError('Pass either <space_id> or --repository <name>, not both.');
    if (!spaceId && !repository) throw usageError('Provide <space_id> or --repository <name>.');
    const { payload, requestId } = await call(ctx, {
      action: 'link',
      key_id: keyId,
      ...(spaceId ? { space_id: spaceId } : { repository }),
      ...(ctx.options.alias ? { alias: ctx.options.alias } : {}),
    });
    return ctx.output.emitSuccess({
      command: 'vault link',
      data: payload,
      meta: { mutating: true, request_id: requestId },
      humanSummary: spaceId
        ? `Linked ${ctx.args.key} to Space ${spaceId}.`
        : `Linked ${ctx.args.key} to repository ${repository}.`,
    });
  },
}, {
  command_path: ['vault', 'unlink'],
  summary: 'Unlink a Vault key from a Space or a repository.',
  when_to_use: 'Remove a Space or repository’s access to a Vault key without deleting the key itself.',
  args_schema: {
    arguments: [
      { token: '<key>', key: 'key', description: 'Vault key name or UUID.' },
      { token: '[space_id]', key: 'space_id', description: 'Space UUID to unlink (omit when using --repository).' },
    ],
    options: [
      { flags: '--repository <name>', description: 'Repository short name to unlink instead of a Space.' },
    ],
  },
  examples: ['notis vault unlink STRIPE_SECRET_KEY <space_id>', 'notis vault unlink STRIPE_SECRET_KEY --repository notis'],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const keyId = await resolveKeyIdByNameOrId(ctx, ctx.args.key);
    const spaceId = String(ctx.args.space_id || '').trim();
    const repository = String(ctx.options.repository || '').trim();
    if (spaceId && repository) throw usageError('Pass either <space_id> or --repository <name>, not both.');
    if (!spaceId && !repository) throw usageError('Provide <space_id> or --repository <name>.');
    const { payload, requestId } = await call(ctx, {
      action: 'unlink',
      key_id: keyId,
      ...(spaceId ? { space_id: spaceId } : { repository }),
    });
    return ctx.output.emitSuccess({
      command: 'vault unlink',
      data: payload,
      meta: { mutating: true, request_id: requestId },
      humanSummary: spaceId
        ? `Unlinked ${ctx.args.key} from Space ${spaceId}.`
        : `Unlinked ${ctx.args.key} from repository ${repository}.`,
    });
  },
}, {
  command_path: ['vault', 'delete'],
  summary: 'Permanently delete a Vault key (no bin).',
  when_to_use: 'Delete a key you no longer need. Pass --yes to confirm permanent deletion.',
  args_schema: {
    arguments: [{ token: '<key>', key: 'key', description: 'Vault key name or UUID.' }],
    options: [{ flags: '--yes', description: 'Confirm permanent deletion.' }],
  },
  examples: ['notis vault delete STRIPE_SECRET_KEY --yes'],
  mutates: true, idempotent: false, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    if (!ctx.options.yes) throw usageError('Permanent deletion cannot be undone. Re-run with --yes to confirm.');
    const keyId = await resolveKeyIdByNameOrId(ctx, ctx.args.key);
    const { payload, requestId } = await call(ctx, { action: 'delete', key_id: keyId });
    const unlinkedNames = [
      ...(Array.isArray(payload?.affected_spaces) ? payload.affected_spaces.map(s => s.space_name) : []),
      ...(Array.isArray(payload?.affected_repositories) ? payload.affected_repositories.map(r => `repo:${r.repository}`) : []),
    ];
    const affected = unlinkedNames.length ? ` (unlinked from: ${unlinkedNames.join(', ')})` : '';
    return ctx.output.emitSuccess({
      command: 'vault delete',
      data: payload,
      meta: { mutating: true, request_id: requestId },
      humanSummary: `Deleted ${ctx.args.key} permanently${affected}.`,
    });
  },
}, {
  command_path: ['vault', 'activity'],
  summary: 'Show the 90-day activity log for one key or all reachable Vault keys.',
  when_to_use: 'Audit when, where and by whom Vault keys were used over the past 90 days.',
  args_schema: {
    arguments: [{ token: '[key]', key: 'key', description: 'Optional Vault key name or UUID.' }],
    options: [{ flags: '--days <n>', description: 'Lookback window in days (1–90, default 90).' }],
  },
  examples: ['notis vault activity', 'notis vault activity STRIPE_SECRET_KEY --days 30'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const keyId = ctx.args.key ? await resolveKeyIdByNameOrId(ctx, ctx.args.key) : undefined;
    const days = ctx.options.days ? Number(ctx.options.days) : 90;
    const { payload, requestId } = await call(ctx, {
      action: 'activity',
      ...(keyId ? { key_id: keyId } : {}),
      ...(Number.isFinite(days) ? { days } : {}),
    });
    const rows = Array.isArray(payload?.activity) ? payload.activity : [];
    const lines = rows.map(r => `${r.created_at || ''}  ${r.key_name || ''}  ${r.action || ''}  ${r.machine || ''}  ${r.actor?.name || r.actor_name || ''}  ${r.command_preview || ''}`.trimEnd());
    return ctx.output.emitSuccess({
      command: 'vault activity',
      data: payload,
      meta: { mutating: false, request_id: requestId },
      humanSummary: lines.length ? lines.join('\n') : 'No Vault activity in this window.',
    });
  },
}, {
  command_path: ['vault', 'request'],
  summary: 'Create a 15-minute single-save link to collect missing Vault keys.',
  when_to_use: 'Generate a secure Vault entry link for one or more missing keys.',
  args_schema: {
    options: [
      { flags: '--keys <names>', description: 'Comma-separated key names to request (e.g. STRIPE_SECRET_KEY,RESEND_API_KEY).' },
      { flags: '--reason <text>', description: 'Why these keys are needed.' },
      { flags: '--scope <scope>', description: 'personal, space or repository (default personal).' },
      { flags: '--space <space_id>', description: 'Target Space UUID when --scope space.' },
      { flags: '--repository <name>', description: 'Target repository short name when --scope repository.' },
    ],
  },
  examples: ['notis vault request --keys STRIPE_SECRET_KEY --reason "Deploy billing webhook"'],
  mutates: true, idempotent: false, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const keyNames = splitCsv(ctx.options.keys);
    if (!keyNames.length) throw usageError('Pass --keys NAME1,NAME2.');
    const { payload, requestId } = await call(ctx, {
      action: 'request_create',
      keys: keyNames.map(name => ({ name })),
      reason: ctx.options.reason || 'Add missing Vault keys',
      scope: ctx.options.scope || (ctx.options.repository ? 'repository' : (ctx.options.space ? 'space' : 'personal')),
      ...(ctx.options.space ? { space_id: ctx.options.space } : {}),
      ...(ctx.options.repository ? { repository: ctx.options.repository } : {}),
    });
    return ctx.output.emitSuccess({
      command: 'vault request',
      data: payload,
      meta: { mutating: true, request_id: requestId },
      humanSummary: `Secure link (valid 15 minutes, one save): ${payload?.url || ''}`,
    });
  },
}, {
  command_path: ['vault', 'run'],
  summary: 'Run a command with named Vault keys (or all keys for a repository) injected into its environment and scrubbed stdout/stderr.',
  when_to_use: 'Execute any local or Cloud Computer command needing Vault keys without writing secrets to disk or leaking them to output.',
  args_schema: {
    arguments: [{ token: '[command...]', key: 'command', description: 'Command and arguments after --.' }],
    options: [
      { flags: '--key <names>', description: 'Comma-separated Vault key names to inject (repeatable). Optional when --repository is given.', collect: true },
      { flags: '--space <space_id>', description: 'Resolve Space-linked keys for this Space.' },
      { flags: '--repository <name>', description: 'Resolve keys linked to this repository (all of them when --key is omitted).' },
    ],
  },
  examples: ['notis vault run --key STRIPE_SECRET_KEY -- python sync.py', 'notis vault run --repository notis -- npm test'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const keys = splitCsv(ctx.options.key);
    const repository = String(ctx.options.repository || '').trim();
    if (!keys.length && !repository) throw usageError('Pass --key KEY_NAME (or --repository <name>).');
    const argv = Array.isArray(ctx.args.command) ? ctx.args.command.map(String) : [];
    if (!argv.length) throw usageError('Give the command after --, e.g. notis vault run --key STRIPE_SECRET_KEY -- python sync.py');
    const { payload } = await call(ctx, {
      action: 'resolve',
      keys,
      ...(ctx.options.space ? { space_id: ctx.options.space } : {}),
      ...(repository ? { repository, ...(keys.length ? {} : { all_repository: true }) } : {}),
      machine: 'cli',
      command_preview: argv.join(' ').slice(0, 80),
    });
    const variables = Object.fromEntries(
      Object.entries(payload?.variables || {}).filter(([k, v]) => k && typeof v === 'string'),
    );
    return runVaultCommand(ctx.runtime, argv, variables, payload);
  },
}, {
  command_path: ['vault', 'env'],
  summary: 'Start an interactive subshell with named Vault keys (or all keys for a repository) in its environment (values are never printed).',
  when_to_use: 'Open a temporary shell session preloaded with specific Vault keys without writing a .env file.',
  args_schema: {
    options: [
      { flags: '--key <names>', description: 'Comma-separated Vault key names to inject (repeatable). Optional when --repository is given.', collect: true },
      { flags: '--space <space_id>', description: 'Resolve Space-linked keys for this Space.' },
      { flags: '--repository <name>', description: 'Resolve keys linked to this repository (all of them when --key is omitted).' },
    ],
  },
  examples: ['notis vault env --key STRIPE_SECRET_KEY,RESEND_API_KEY', 'notis vault env --repository notis'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const keys = splitCsv(ctx.options.key);
    const repository = String(ctx.options.repository || '').trim();
    if (!keys.length && !repository) throw usageError('Pass --key KEY_NAME (or --repository <name>).');
    const { payload } = await call(ctx, {
      action: 'resolve',
      keys,
      ...(ctx.options.space ? { space_id: ctx.options.space } : {}),
      ...(repository ? { repository, ...(keys.length ? {} : { all_repository: true }) } : {}),
      machine: 'cli',
      command_preview: 'interactive vault subshell',
    });
    const variables = Object.fromEntries(
      Object.entries(payload?.variables || {}).filter(([k, v]) => k && typeof v === 'string'),
    );
    const shell = process.env.SHELL || '/bin/sh';
    process.stderr.write(`notis vault env: loaded ${Object.keys(variables).sort().join(', ')} into ${shell}\n`);
    return runVaultCommand(ctx.runtime, [shell], variables, payload);
  },
}, {
  command_path: ['vault', 'check-env'],
  summary: 'Compare a .env.example file against stored Vault/repository keys and report missing key names.',
  when_to_use: 'Check which keys a repository workspace still needs before asking the user for missing keys.',
  args_schema: {
    options: [
      { flags: '--file <path>', description: 'Path to .env.example (default .env.example).' },
      { flags: '--repository <name>', description: 'Check repository secrets for this repository short name.' },
      { flags: '--space <space_id>', description: 'Check Space-linked keys for this Space.' },
    ],
  },
  examples: ['notis vault check-env --file .env.example --repository notis'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const filePath = ctx.options.file || '.env.example';
    let envExampleText;
    try {
      envExampleText = readFileSync(filePath, 'utf8');
    } catch {
      throw usageError(`Could not read ${filePath}. Pass --file <path> to your .env.example.`);
    }
    const { payload, requestId } = await call(ctx, {
      action: 'check_env',
      env_example: envExampleText,
      ...(ctx.options.repository ? { repository: ctx.options.repository } : {}),
      ...(ctx.options.space ? { space_id: ctx.options.space } : {}),
    });
    const present = Array.isArray(payload?.present) ? payload.present : [];
    const missing = Array.isArray(payload?.missing) ? payload.missing : [];
    const summary = missing.length
      ? `Present (${present.length}): ${present.map(p => p.name).join(', ') || 'none'}\nMissing (${missing.length}): ${missing.map(m => m.name).join(', ')}`
      : `All ${present.length} keys from ${filePath} are already in Vault.`;
    return ctx.output.emitSuccess({
      command: 'vault check-env',
      data: payload,
      meta: { mutating: false, request_id: requestId },
      humanSummary: summary,
    });
  },
}, {
  command_path: ['vault', 'sync-env'],
  summary: 'Append-only, hash-diffed sync of local .env* files with Notis Vault (never prints values).',
  when_to_use: 'Keep local .env files, Notis Vault, and Cloud Computer workspaces in sync. Defaults to two-way append-only locally and pull-only on Cloud Computer sandboxes.',
  args_schema: {
    options: [
      { flags: '--repository <name>', description: 'Repository short name, such as notis.' },
      { flags: '--dir <path>', description: 'Repository checkout directory to sync (default: current directory).' },
      { flags: '--mode <mode>', description: 'Sync direction: sync (two-way append-only), pull (Vault -> local only), or push (local -> Vault only).' },
      { flags: '--prefer <side>', description: 'Conflict policy for differing values: none (default, keep both), local (overwrite Vault), or vault (overwrite local).' },
      { flags: '--file <path>', description: 'Sync only specific relative .env path(s), repeatable (e.g. server/.env).', collect: true },
    ],
  },
  examples: [
    'notis vault sync-env --repository notis',
    'notis vault sync-env --repository notis --mode pull --file server/.env',
    'notis vault sync-env --repository notis --prefer local',
  ],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/repository_secrets' },
  async handler(ctx) {
    return runEnvFileSyncCommand(ctx, 'vault sync-env');
  },
}, {
  command_path: ['vault', 'bundles', 'list'],
  summary: 'List encrypted CLI credential bundles stored in Notis Vault (metadata only, never secret bytes).',
  when_to_use: 'Inspect which CLI sessions (e.g. gh-auth, vercel-cli) are synced in Vault and which Spaces they are linked to.',
  args_schema: {
    arguments: [],
    options: [
      { flags: '--space <space_id>', description: 'Filter to bundles linked to this Space.' },
    ],
  },
  examples: ['notis vault bundles list'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const { payload, requestId } = await call(ctx, {
      action: 'bundle_list',
      ...(ctx.options.space ? { space_id: ctx.options.space } : {}),
    });
    const bundles = Array.isArray(payload?.bundles) ? payload.bundles : [];
    const lines = bundles.map(b => {
      const files = Array.isArray(b.files) ? b.files.map(f => f.path).join(', ') : '';
      const spaces = Array.isArray(b.links) && b.links.length
        ? b.links.map(l => l.space_name || l.space_id).join(', ')
        : 'Only me';
      return `${b.name}  [${b.sync_status}]  ${spaces}  (${files || '0 files'})`;
    });
    return ctx.output.emitSuccess({
      command: 'vault bundles list',
      data: { bundles },
      meta: { mutating: false, request_id: requestId },
      humanSummary: bundles.length ? lines.join('\n') : 'No CLI credential bundles stored in Vault yet.',
    });
  },
}, {
  command_path: ['vault', 'bundles', 'revoke'],
  summary: 'Revoke a CLI credential bundle in Notis Vault so it is wiped and purged on next sandbox boot.',
  when_to_use: 'Immediately invalidate a synced CLI session (e.g. gh-auth or vercel-cli) across your Cloud Computer.',
  args_schema: {
    arguments: [{ token: '<bundle>', key: 'bundle', description: 'Bundle name or UUID to revoke.' }],
    options: [],
  },
  examples: ['notis vault bundles revoke gh-auth'],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const target = String(ctx.args.bundle || '').trim();
    if (!target) throw usageError('Pass the bundle name or id to revoke.');
    const { payload, requestId } = await call(ctx, {
      action: 'bundle_revoke',
      name: target,
      bundle_id: target,
    });
    return ctx.output.emitSuccess({
      command: 'vault bundles revoke',
      data: payload,
      meta: { mutating: true, request_id: requestId },
      humanSummary: `Revoked CLI bundle ${payload?.bundle?.name || target}.`,
    });
  },
}];
