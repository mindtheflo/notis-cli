// `notis repository-secrets`: the repository secrets of your team (or your own), FAC-039 and FAC-070.
//
// A repository secret is a variable (STRIPE_SECRET_KEY) or a whole env file named by its path in the checkout
// (server/.env). Notis keeps it encrypted and never shows it again: list answers names, kinds, who set each one and
// when. set reads the value from a file or stdin here and sends it straight to POST /repository_secrets, never
// through the generic tool pipeline, so it is not part of any tool request record. exec is the only way a value
// leaves Notis: it asks for one repository's environment (the CLI-only `environment` action) and starts a command
// with those variables in its environment, so they never land in a file. It never prints a value.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { constants, hostname } from 'node:os';
import { resolve } from 'node:path';
import { httpRequest } from '../runtime/transport.js';
import { usageError } from '../runtime/errors.js';
import { startVaultSwapProxy } from '../lib/vault-swap-proxy.js';
import {
  applySyncResponseLocally,
  buildSyncPayloadFiles,
  defaultSyncMode,
  discoverEnvFiles,
  formatSyncHumanSummary,
  listTrackedEnvPatterns,
} from '../lib/env-file-sync.js';

const PATH = '/repository_secrets';
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

async function call(ctx, body) {
  return httpRequest({ runtime: ctx.runtime, method: 'POST', path: PATH, body });
}

function label(secret) {
  return secret?.kind === 'variable' ? `${secret.repository} · ${secret.name}` : `${secret.repository}/${secret.name}`;
}

function secretLine(secret) {
  const who = secret?.set_by?.you ? 'you' : (secret?.set_by?.name || 'a teammate');
  return `${label(secret)}  set by ${who}  ${secret.updated_at || ''}`.trimEnd();
}

function readValue(ctx, isVariable) {
  if (ctx.options.file && ctx.options.stdin) throw usageError('Choose --file or --stdin, not both.');
  let value;
  if (ctx.options.file) value = readFileSync(ctx.options.file, 'utf8');
  else if (ctx.options.stdin) value = readFileSync(0, 'utf8');
  else throw usageError('Pass --file <path> or --stdin with the value to store. Values are never typed as arguments.');
  // `echo value | ... --stdin` ends with a newline that is not part of a variable's value.
  return isVariable ? value.replace(/\r?\n$/, '') : value;
}

function names(items) {
  return (Array.isArray(items) ? items : []).map(item => (typeof item === 'string' ? item : label(item))).filter(Boolean);
}

/** Starts argv with env, inheriting stdio; resolves with its exit code (128 + the signal's number when killed). */
export function runWithEnvironment(argv, env) {
  return new Promise((resolve) => {
    let child;
    const forward = (signal) => {
      // From a terminal, Ctrl-C already reached the command (same foreground process group): a second SIGINT
      // would read as "force quit" to servers that stop gracefully on the first.
      if (signal === 'SIGINT' && process.stdin.isTTY) return;
      try { child?.kill(signal); } catch { /* already gone */ }
    };
    const stopForwarding = () => { for (const signal of FORWARDED_SIGNALS) process.removeListener(signal, forward); };
    for (const signal of FORWARDED_SIGNALS) process.on(signal, forward);
    try {
      child = spawn(argv[0], argv.slice(1), { stdio: 'inherit', env });
    } catch (error) {
      stopForwarding();
      process.stderr.write(`notis repository-secrets exec: could not start ${argv[0]} (${error?.code || 'error'})\n`);
      resolve(127);
      return;
    }
    child.once('error', (error) => {
      stopForwarding();
      process.stderr.write(`notis repository-secrets exec: could not start ${argv[0]} (${error?.code || 'error'})\n`);
      resolve(error?.code === 'ENOENT' ? 127 : 126);
    });
    child.once('exit', (code, signal) => {
      stopForwarding();
      resolve(typeof code === 'number' ? code : 128 + (constants.signals[signal] || 0));
    });
  });
}

const repositoryOption = { flags: '--repository <name>', description: 'The repository\'s short name, such as notis.' };

export const repositorySecretsCommandSpecs = [{
  command_path: ['repository-secrets', 'list'],
  summary: 'List the repository secrets of your team (or your own): names, kinds, who set each one and when.',
  when_to_use: 'See which variables and env files Notis keeps for a repository. Values are never shown.',
  args_schema: { options: [{ ...repositoryOption, description: 'Only this repository.' }] },
  examples: ['notis repository-secrets list', 'notis repository-secrets list --repository notis'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const { payload, requestId } = await call(ctx, { action: 'list', ...(ctx.options.repository ? { repository: ctx.options.repository } : {}) });
    const secrets = Array.isArray(payload?.secrets) ? payload.secrets : [];
    return ctx.output.emitSuccess({ command: 'repository-secrets list', data: payload, meta: { mutating: false, request_id: requestId },
      humanSummary: secrets.length ? secrets.map(secretLine).join('\n') : 'No repository secrets yet.' });
  },
}, {
  command_path: ['repository-secrets', 'set'],
  summary: 'Store or replace a variable or an env file as a repository secret, encrypted. It is never shown again.',
  when_to_use: 'Give the team\'s dev servers a key (--name STRIPE_SECRET_KEY --stdin) or a whole env file (--file server/.env). Any team member can replace one.',
  args_schema: { options: [
    repositoryOption,
    { flags: '--name <name>', description: 'A variable\'s name, such as STRIPE_SECRET_KEY, or the env file\'s path in the repository, such as server/.env (defaults to --file).' },
    { flags: '--file <path>', description: 'Read the value from this file.' },
    { flags: '--stdin', description: 'Read the value from standard input.' },
  ] },
  examples: [
    'notis repository-secrets set --repository notis --file server/.env',
    'printf %s "$KEY" | notis repository-secrets set --repository web --name STRIPE_SECRET_KEY --stdin',
  ],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const repository = ctx.options.repository;
    if (!repository) throw usageError('Pass --repository <name>.');
    const name = ctx.options.name || (ctx.options.file ? String(ctx.options.file).replace(/^\.\//, '') : '');
    if (!name) throw usageError('Pass --name <name> with --stdin.');
    const isVariable = VARIABLE_NAME.test(name);
    const { payload, requestId } = await call(ctx, { action: 'set', repository, name, secret: readValue(ctx, isVariable) });
    const shown = isVariable ? `${repository} · ${name}` : `${repository}/${name}`;
    return ctx.output.emitSuccess({ command: 'repository-secrets set', data: payload, meta: { mutating: true, request_id: requestId },
      humanSummary: `${payload?.replaced ? 'Replaced' : 'Stored'} ${shown}, encrypted. It is never shown again.` });
  },
}, {
  command_path: ['repository-secrets', 'delete'],
  summary: 'Remove a repository secret.',
  when_to_use: 'A variable or env file the repository no longer needs.',
  args_schema: { options: [repositoryOption, { flags: '--name <name>', description: 'The variable\'s name or the env file\'s path, such as server/.env.' }] },
  examples: ['notis repository-secrets delete --repository notis --name portal/.env.local', 'notis repository-secrets delete --repository web --name STRIPE_SECRET_KEY'],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    if (!ctx.options.repository || !ctx.options.name) throw usageError('Pass --repository <name> and --name <name>.');
    const { payload, requestId } = await call(ctx, { action: 'delete', repository: ctx.options.repository, name: ctx.options.name });
    return ctx.output.emitSuccess({ command: 'repository-secrets delete', data: payload, meta: { mutating: true, request_id: requestId },
      humanSummary: payload?.deleted ? `Removed ${ctx.options.name} from ${ctx.options.repository}.` : 'There was no such secret.' });
  },
}, {
  command_path: ['repository-secrets', 'exec'],
  summary: 'Run a command with the repository\'s secrets as environment variables. Never prints a value.',
  when_to_use: 'Start a dev server or a script that needs the repository\'s keys, without writing them to a file. Everything after -- is the command; it gets your environment plus the secrets, and NOTIS_REPOSITORY_SECRET_NAMES lists their names. Needs a CLI sign-in that can write.',
  args_schema: {
    arguments: [{ token: '[command...]', key: 'command', description: 'The command and its arguments, after --.' }],
    options: [repositoryOption],
  },
  examples: ['notis repository-secrets exec --repository notis -- ./dev.sh', 'notis repository-secrets exec --repository web -- npm run dev'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    const repository = ctx.options.repository;
    if (!repository) throw usageError('Pass --repository <name>.');
    const argv = Array.isArray(ctx.args.command) ? ctx.args.command.map(String) : [];
    if (!argv.length) throw usageError('Give the command after --, such as: notis repository-secrets exec --repository notis -- ./dev.sh');
    const { payload } = await call(ctx, { action: 'environment', repository });
    const given = payload?.variables && typeof payload.variables === 'object' ? payload.variables : {};
    const variables = Object.fromEntries(Object.entries(given).filter(([key, value]) => key && typeof value === 'string'));
    // Names only, on stderr: stdout belongs to the command.
    const notes = [
      [names(payload?.refused), 'not given (it holds a Notis credential)'],
      [names(payload?.overridden), 'set by more than one secret (the variable, or the deeper env file, won)'],
      [names(payload?.skipped), 'left out (a reserved or invalid name, a value no process can take, or past the size or count limits)'],
    ];
    // A stored name that replaces one already set here: named, so a surprise override is never silent.
    notes.push([Object.keys(variables).filter((key) => Object.prototype.hasOwnProperty.call(process.env, key)).sort(),
      'replaced the value already set in this environment']);
    for (const [list, why] of notes) {
      if (list.length) process.stderr.write(`notis repository-secrets exec: ${list.join(', ')}: ${why}\n`);
    }
    const keys = Object.keys(variables).sort();
    const env = { ...process.env, ...variables, NOTIS_REPOSITORY_SECRET_NAMES: keys.join(',') };
    if (!Object.keys(payload?.standin_hosts || {}).length) return runWithEnvironment(argv, env);
    const proxy = await startVaultSwapProxy(ctx.runtime, payload);
    try {
      return await runWithEnvironment(argv, { ...env, ...proxy.env });
    } finally {
      proxy.close();
    }
  },
}, {
  command_path: ['repository-secrets', 'sync'],
  summary: 'Append-only, hash-diffed sync of local .env* files with Notis Vault (never prints values).',
  when_to_use: 'Keep local Mac .env files, Notis Vault, and Cloud Computer workspaces in sync. Defaults to two-way append-only on local machines and pull-only on Cloud Computer sandboxes.',
  args_schema: {
    options: [
      repositoryOption,
      { flags: '--dir <path>', description: 'Repository checkout directory to sync (default: current directory).' },
      { flags: '--mode <mode>', description: 'Sync direction: sync (two-way append-only), pull (Vault -> local only), or push (local -> Vault only).' },
      { flags: '--prefer <side>', description: 'Conflict policy for differing values: none (default, keep both), local (overwrite Vault), or vault (overwrite local).' },
      { flags: '--file <path>', description: 'Sync only specific relative .env path(s), repeatable (e.g. server/.env).', collect: true },
    ],
  },
  examples: [
    'notis repository-secrets sync --repository notis',
    'notis repository-secrets sync --repository notis --mode pull --file server/.env',
    'notis repository-secrets sync --repository notis --prefer local',
  ],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: PATH },
  async handler(ctx) {
    return runEnvFileSyncCommand(ctx, 'repository-secrets sync');
  },
}];

function normalizeFileList(raw) {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  return items
    .flatMap(entry => String(entry).split(','))
    .map(part => part.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, ''))
    .filter(Boolean);
}

export async function runEnvFileSyncCommand(ctx, commandName = 'repository-secrets sync') {
  const repository = String(ctx.options.repository || '').trim();
  if (!repository) throw usageError('Pass --repository <name>.');
  const mode = String(ctx.options.mode || defaultSyncMode()).trim().toLowerCase();
  if (!['sync', 'pull', 'push'].includes(mode)) throw usageError('Pass --mode sync, pull, or push.');
  const prefer = String(ctx.options.prefer || 'none').trim().toLowerCase();
  if (!['none', 'local', 'vault'].includes(prefer)) throw usageError('Pass --prefer none, local, or vault.');
  const dir = resolve(ctx.options.dir || process.cwd());
  const onlyFiles = normalizeFileList(ctx.options.file);

  const { files: discovered, gitError } = discoverEnvFiles(dir, { onlyFiles: onlyFiles.length ? onlyFiles : null });
  const includeLines = mode === 'sync' || mode === 'push';
  const payloadFiles = buildSyncPayloadFiles(dir, discovered, { includeLines });
  const skip = listTrackedEnvPatterns(dir);

  const { payload, requestId } = await call(ctx, {
    action: 'sync_env_files',
    repository,
    mode,
    prefer,
    files: payloadFiles,
    skip,
    ...(onlyFiles.length ? { only_files: onlyFiles } : {}),
    machine: hostname().slice(0, 40) || 'cli',
  });

  const localResult = (mode === 'sync' || mode === 'pull')
    ? applySyncResponseLocally(dir, payload)
    : { pulled: {}, replacedLocal: {}, waiting: {}, gitError: false };

  // Strip raw values before emitting JSON or human output (names and counts only).
  const safeData = {
    status: 'success',
    scope: payload?.scope || null,
    repository,
    mode,
    prefer,
    dir,
    pushed: payload?.pushed || {},
    replaced_in_vault: payload?.replaced_in_vault || {},
    pulled: localResult.pulled,
    replaced_local: localResult.replacedLocal,
    differ: payload?.differ || {},
    refused: payload?.refused || {},
    waiting: localResult.waiting,
    skipped_files: payload?.skipped_files || [],
    git_error: Boolean(gitError || localResult.gitError),
  };

  return ctx.output.emitSuccess({
    command: commandName,
    data: safeData,
    meta: { mutating: mode !== 'pull', request_id: requestId },
    humanSummary: formatSyncHumanSummary(safeData),
  });
}
