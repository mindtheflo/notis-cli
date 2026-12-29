// `notis env`: manage Render, Vercel, and GitHub environment settings through
// the Key Keeper without ever printing or bringing Stable secrets onto the
// calling computer (Nightly–Stable isolation plan, Part 1 "Services that store keys").

import { readFileSync, writeFileSync } from 'node:fs';
import { httpRequest } from '../runtime/transport.js';
import { CliError, usageError } from '../runtime/errors.js';

const PATH = '/env_settings';
const KEY_NAME = /^[A-Z_][A-Z0-9_]*$/;
const DECIMAL_INT = /^[0-9]+$/;
const KEEPER_REF = /^keeper:\/\/revision\/[0-9a-f-]{36}$/;

async function callDesk(ctx, body) {
  return httpRequest({ runtime: ctx.runtime, method: 'POST', path: PATH, body });
}

function hasOption(options, key) {
  return Object.prototype.hasOwnProperty.call(options || {}, key) && options[key] !== undefined;
}

function readValueInput(options, { allowAbsent = false } = {}) {
  const hasFile = hasOption(options, 'file');
  const hasStdin = Boolean(options?.stdin);
  if (hasFile && hasStdin) {
    throw usageError('Pass only one of --stdin or --file <path>.');
  }
  if (hasFile) {
    const filePath = String(options.file ?? '').trim();
    if (!filePath) {
      throw usageError('--file requires a non-empty file path.');
    }
    const raw = readFileSync(filePath, 'utf8');
    return options.preserveTrailingNewline ? raw : raw.replace(/\r?\n$/, '');
  }
  if (hasStdin) {
    const raw = readFileSync(0, 'utf8');
    return options.preserveTrailingNewline ? raw : raw.replace(/\r?\n$/, '');
  }
  if (allowAbsent) {
    return undefined;
  }
  throw usageError('Pass --stdin or --file <path> to supply a setting value without putting it in command arguments.');
}

function optValue(options, prefix, name) {
  if (!prefix) return options[name];
  const camel = `${prefix}${name[0].toUpperCase()}${name.slice(1)}`;
  return options[camel];
}

function parseTarget(options, prefix = '') {
  const provider = String(optValue(options, prefix, 'provider') || 'render-group').trim();
  const resource = String(optValue(options, prefix, 'resource') || '').trim();
  const environment = String(optValue(options, prefix, 'env') || 'nightly').trim().toLowerCase();
  const flagPrefix = prefix ? `--${prefix}-` : '--';
  if (!resource) {
    throw usageError(`${flagPrefix}resource is required (exact Render env group ID, Vercel project ID, or GitHub environment).`);
  }
  if (!['nightly', 'stable'].includes(environment)) {
    throw usageError(`${flagPrefix}env must be nightly or stable.`);
  }
  return { kind: provider, resource, environment };
}

function requireKeyName(raw, flagLabel = '--name') {
  const name = String(raw || '').trim();
  if (!KEY_NAME.test(name)) {
    throw usageError(`${flagLabel} must be an uppercase environment variable name (e.g. APP_SECRET).`);
  }
  return name;
}

/**
 * Canonical reversible serialization for `notis env export` -> `notis env import`.
 * Plain values are JSON-quoted so spaces, quotes, newlines, and `=` survive losslessly;
 * secret references are emitted verbatim as `keeper://revision/<uuid>`.
 */
export function serializeEnvExport(items) {
  const lines = ['# notis-env-export-v1'];
  for (const item of items || []) {
    if (Object.prototype.hasOwnProperty.call(item, 'reference')) {
      lines.push(`${item.name}=${item.reference}`);
    } else if (Object.prototype.hasOwnProperty.call(item, 'value')) {
      lines.push(`${item.name}=${JSON.stringify(String(item.value))}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Parse an exported env file or JSON envelope produced by `notis env export`.
 * Rejects malformed lines with line numbers instead of silently discarding or mutating values.
 */
export function parseEnvImportFile(rawText) {
  const trimmedWhole = String(rawText ?? '').trim();
  if (trimmedWhole.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(trimmedWhole);
    } catch {
      throw usageError('Invalid JSON export file.');
    }
    const items = Array.isArray(parsed?.data?.items)
      ? parsed.data.items
      : (Array.isArray(parsed?.items) ? parsed.items : null);
    if (!items) {
      throw usageError('JSON export file must contain `items` or `data.items`.');
    }
    return items.map((entry, idx) => {
      if (!entry || typeof entry !== 'object') {
        throw usageError(`Export JSON entry #${idx + 1} must be an object.`);
      }
      const name = requireKeyName(entry.name, `entry #${idx + 1} name`);
      const hasRef = Object.prototype.hasOwnProperty.call(entry, 'reference') && entry.reference !== undefined;
      const hasVal = Object.prototype.hasOwnProperty.call(entry, 'value') && entry.value !== undefined;
      if (hasRef === hasVal) {
        throw usageError(`Export JSON entry #${idx + 1} (${name}) must specify exactly one of reference or value.`);
      }
      if (hasRef) {
        const ref = String(entry.reference);
        if (!KEEPER_REF.test(ref)) {
          throw usageError(`Export JSON entry #${idx + 1} (${name}) has invalid keeper reference.`);
        }
        return { name, reference: ref };
      }
      if (typeof entry.value !== 'string') {
        throw usageError(`Export JSON entry #${idx + 1} (${name}) value must be a string.`);
      }
      return { name, value: entry.value };
    });
  }

  const entries = [];
  const lines = String(rawText ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = rawLine.indexOf('=');
    if (eq <= 0) {
      throw usageError(`Malformed env line ${lineNo}: expected KEY=VALUE.`);
    }
    const name = requireKeyName(rawLine.slice(0, eq), `line ${lineNo} key`);
    const rhs = rawLine.slice(eq + 1);
    const rhsTrimmed = rhs.trim();
    if (KEEPER_REF.test(rhsTrimmed)) {
      entries.push({ name, reference: rhsTrimmed });
      continue;
    }
    if (rhs.startsWith('"')) {
      try {
        const decoded = JSON.parse(rhs);
        if (typeof decoded !== 'string') {
          throw new Error('not string');
        }
        entries.push({ name, value: decoded });
        continue;
      } catch {
        throw usageError(`Malformed quoted value on line ${lineNo} for ${name}.`);
      }
    }
    if (rhs.startsWith("'")) {
      if (rhs.length >= 2 && rhs.endsWith("'") && !rhs.slice(1, -1).includes("'")) {
        entries.push({ name, value: rhs.slice(1, -1) });
        continue;
      }
      throw usageError(`Malformed single-quoted value on line ${lineNo} for ${name}.`);
    }
    entries.push({ name, value: rhs });
  }
  return entries;
}

function formatSettingsTable(items) {
  if (!items || !items.length) return 'No settings found.';
  return items
    .map(item => {
      if (Object.prototype.hasOwnProperty.call(item, 'value')) return `${item.name}=${item.value}`;
      if (Object.prototype.hasOwnProperty.call(item, 'reference')) return `${item.name}=${item.reference}`;
      return `${item.name}  [secret fp:${item.fingerprint}]`;
    })
    .join('\n');
}

const TARGET_OPTIONS = [
  { flags: '--provider <kind>', description: 'Provider kind (render-group, vercel-production-sensitive, github-protected-environment).' },
  { flags: '--resource <id>', description: 'Exact provider resource ID.' },
  { flags: '--env <nightly|stable>', description: 'Target environment (nightly or stable).' },
];

export const envCommandSpecs = [
  {
    command_path: ['env', 'list'],
    summary: 'List settings in a Render, Vercel, or GitHub environment (plain values and secret fingerprints only).',
    when_to_use: 'Inspect environment variables across Render, Vercel, or GitHub without revealing secrets.',
    args_schema: { options: TARGET_OPTIONS },
    examples: ['notis env list --resource evg-123 --env nightly'],
    mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const target = parseTarget(ctx.options);
      const { payload, requestId } = await callDesk(ctx, { action: 'list', ...target });
      return ctx.output.emitSuccess({
        command: 'env list',
        data: payload,
        requestId,
        meta: { mutating: false },
        humanSummary: formatSettingsTable(payload?.items || []),
      });
    },
  },
  {
    command_path: ['env', 'diff'],
    summary: 'Compare two environments by keyed fingerprint without revealing secret values.',
    when_to_use: 'Check which settings match or differ between Nightly and Stable without reading secret values.',
    args_schema: {
      options: [
        { flags: '--left-provider <kind>', description: 'Left provider kind.' },
        { flags: '--left-resource <id>', description: 'Left exact provider resource ID.' },
        { flags: '--left-env <nightly|stable>', description: 'Left environment.' },
        { flags: '--right-provider <kind>', description: 'Right provider kind.' },
        { flags: '--right-resource <id>', description: 'Right exact provider resource ID.' },
        { flags: '--right-env <nightly|stable>', description: 'Right environment.' },
      ],
    },
    examples: ['notis env diff --left-resource evg-nightly --left-env nightly --right-resource evg-stable --right-env stable'],
    mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const left = parseTarget(ctx.options, 'left');
      const right = parseTarget(ctx.options, 'right');
      const { payload, requestId } = await callDesk(ctx, { action: 'diff', left, right });
      const lines = (payload?.diff || []).map(row => `${String(row.status || '').padEnd(10)} ${row.name}`);
      return ctx.output.emitSuccess({
        command: 'env diff',
        data: payload,
        requestId,
        meta: { mutating: false },
        humanSummary: lines.join('\n') || 'No differences.',
      });
    },
  },
  {
    command_path: ['env', 'set'],
    summary: 'Set a setting value from --stdin or --file (never command-line arguments).',
    when_to_use: 'Create or update an environment variable through the Key Keeper without putting values in shell history.',
    args_schema: {
      options: [
        ...TARGET_OPTIONS,
        { flags: '--name <NAME>', description: 'Environment variable name.' },
        { flags: '--stdin', description: 'Read setting value from stdin (strips one trailing newline unless --preserve-trailing-newline).' },
        { flags: '--file <path>', description: 'Read setting value from a file (strips one trailing newline unless --preserve-trailing-newline).' },
        { flags: '--preserve-trailing-newline', description: 'Keep a trailing newline from --stdin or --file verbatim.' },
      ],
    },
    examples: ['printf %s "$VAL" | notis env set --resource evg-123 --env nightly --name APP_SECRET --stdin'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const target = parseTarget(ctx.options);
      const name = requireKeyName(ctx.options.name);
      const value = readValueInput(ctx.options);
      const { payload, requestId } = await callDesk(ctx, { action: 'set', ...target, name, value });
      return ctx.output.emitSuccess({
        command: 'env set',
        data: payload,
        requestId,
        meta: { mutating: true },
        humanSummary: formatSettingsTable(payload?.item ? [payload.item] : []),
      });
    },
  },
  {
    command_path: ['env', 'generate'],
    summary: 'Generate a fresh secret inside the Key Keeper without returning its value.',
    when_to_use: 'Create a brand-new random secret directly inside the Key Keeper.',
    args_schema: {
      options: [
        ...TARGET_OPTIONS,
        { flags: '--name <NAME>', description: 'Environment variable name.' },
        { flags: '--bytes <n>', description: 'Entropy byte length (16..64, default 32).' },
      ],
    },
    examples: ['notis env generate --resource evg-123 --env nightly --name APP_SECRET'],
    mutates: true, idempotent: false, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const target = parseTarget(ctx.options);
      const name = requireKeyName(ctx.options.name);
      let num_bytes = 32;
      if (hasOption(ctx.options, 'bytes')) {
        const rawBytes = String(ctx.options.bytes).trim();
        if (!DECIMAL_INT.test(rawBytes)) {
          throw usageError('--bytes must be an integer between 16 and 64.');
        }
        num_bytes = Number(rawBytes);
        if (!Number.isInteger(num_bytes) || num_bytes < 16 || num_bytes > 64) {
          throw usageError('--bytes must be an integer between 16 and 64.');
        }
      }
      const { payload, requestId } = await callDesk(ctx, { action: 'generate', ...target, name, num_bytes });
      return ctx.output.emitSuccess({
        command: 'env generate',
        data: payload,
        requestId,
        meta: { mutating: true },
        humanSummary: formatSettingsTable(payload?.item ? [payload.item] : []),
      });
    },
  },
  {
    command_path: ['env', 'rotate'],
    summary: 'Rotate an existing secret inside the Key Keeper, saving an encrypted undo record.',
    when_to_use: 'Replace an existing secret with a new generated or supplied value with one-command undo.',
    args_schema: {
      options: [
        ...TARGET_OPTIONS,
        { flags: '--name <NAME>', description: 'Environment variable name.' },
        { flags: '--stdin', description: 'Optional replacement value from stdin.' },
        { flags: '--file <path>', description: 'Optional replacement value from a file.' },
        { flags: '--preserve-trailing-newline', description: 'Keep a trailing newline from --stdin or --file verbatim.' },
      ],
    },
    examples: ['notis env rotate --resource evg-123 --env nightly --name APP_SECRET'],
    mutates: true, idempotent: false, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const target = parseTarget(ctx.options);
      const name = requireKeyName(ctx.options.name);
      const body = { action: 'rotate', ...target, name };
      const supplied = readValueInput(ctx.options, { allowAbsent: true });
      if (supplied !== undefined) {
        body.new_value = supplied;
      }
      const { payload, requestId } = await callDesk(ctx, body);
      return ctx.output.emitSuccess({
        command: 'env rotate',
        data: payload,
        requestId,
        meta: { mutating: true },
        humanSummary: formatSettingsTable(payload?.item ? [payload.item] : []),
      });
    },
  },
  {
    command_path: ['env', 'copy'],
    summary: 'Copy a setting server-to-server inside the Key Keeper (policy blocks Stable -> Nightly secret copies).',
    when_to_use: 'Copy a setting between authorized services without revealing its value.',
    args_schema: {
      options: [
        { flags: '--from-provider <kind>', description: 'Source provider kind.' },
        { flags: '--from-resource <id>', description: 'Source exact provider resource ID.' },
        { flags: '--from-env <nightly|stable>', description: 'Source environment.' },
        { flags: '--from-name <NAME>', description: 'Source variable name.' },
        { flags: '--to-provider <kind>', description: 'Destination provider kind.' },
        { flags: '--to-resource <id>', description: 'Destination exact provider resource ID.' },
        { flags: '--to-env <nightly|stable>', description: 'Destination environment.' },
        { flags: '--to-name <NAME>', description: 'Destination variable name (defaults to --from-name).' },
      ],
    },
    examples: ['notis env copy --from-resource evg-a --from-env stable --from-name KEY --to-resource evg-b --to-env stable'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const fromName = requireKeyName(ctx.options.fromName, '--from-name');
      const toName = requireKeyName(ctx.options.toName || fromName, '--to-name');
      const source = { ...parseTarget(ctx.options, 'from'), name: fromName };
      const destination = { ...parseTarget(ctx.options, 'to'), name: toName };
      const { payload, requestId } = await callDesk(ctx, { action: 'copy', source, destination });
      return ctx.output.emitSuccess({
        command: 'env copy',
        data: payload,
        requestId,
        meta: { mutating: true },
        humanSummary: formatSettingsTable(payload?.item ? [payload.item] : []),
      });
    },
  },
  {
    command_path: ['env', 'rename'],
    summary: 'Rename a setting inside the Key Keeper without exposing its value.',
    when_to_use: 'Move an environment variable to a new name without reading its secret value.',
    args_schema: {
      options: [
        ...TARGET_OPTIONS,
        { flags: '--from <NAME>', description: 'Existing variable name.' },
        { flags: '--to <NAME>', description: 'New variable name.' },
      ],
    },
    examples: ['notis env rename --resource evg-123 --env nightly --from OLD_KEY --to NEW_KEY'],
    mutates: true, idempotent: false, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const target = parseTarget(ctx.options);
      const source = { ...target, name: requireKeyName(ctx.options.from, '--from') };
      const destination = { ...target, name: requireKeyName(ctx.options.to, '--to') };
      const { payload, requestId } = await callDesk(ctx, { action: 'rename', source, destination });
      return ctx.output.emitSuccess({
        command: 'env rename',
        data: payload,
        requestId,
        meta: { mutating: true },
        humanSummary: formatSettingsTable(payload?.item ? [payload.item] : []),
      });
    },
  },
  {
    command_path: ['env', 'unset'],
    summary: 'Delete a setting from a provider resource via the Key Keeper.',
    when_to_use: 'Remove an environment variable from a provider resource.',
    args_schema: {
      options: [
        ...TARGET_OPTIONS,
        { flags: '--name <NAME>', description: 'Variable name to delete.' },
      ],
    },
    examples: ['notis env unset --resource evg-123 --env nightly --name OLD_KEY'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const target = parseTarget(ctx.options);
      const name = requireKeyName(ctx.options.name);
      const { payload, requestId } = await callDesk(ctx, { action: 'unset', ...target, name });
      return ctx.output.emitSuccess({
        command: 'env unset',
        data: payload,
        requestId,
        meta: { mutating: true },
        humanSummary: `Deleted ${name}.`,
      });
    },
  },
  {
    command_path: ['env', 'undo'],
    summary: 'Restore the previous revision of a setting using the Key Keeper encrypted undo journal.',
    when_to_use: 'Roll back a setting change immediately without reading the previous value.',
    args_schema: {
      options: [
        ...TARGET_OPTIONS,
        { flags: '--name <NAME>', description: 'Variable name to restore.' },
      ],
    },
    examples: ['notis env undo --resource evg-123 --env nightly --name APP_SECRET'],
    mutates: true, idempotent: false, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const target = parseTarget(ctx.options);
      const name = requireKeyName(ctx.options.name);
      const { payload, requestId } = await callDesk(ctx, { action: 'undo', ...target, name });
      return ctx.output.emitSuccess({
        command: 'env undo',
        data: payload,
        requestId,
        meta: { mutating: true },
        humanSummary: formatSettingsTable(payload?.item ? [payload.item] : []),
      });
    },
  },
  {
    command_path: ['env', 'check'],
    summary: 'Verify that required setting names exist in an environment.',
    when_to_use: 'Check whether a service has every required variable before deploy.',
    args_schema: {
      options: [
        ...TARGET_OPTIONS,
        { flags: '--names <A,B,C>', description: 'Comma-separated setting names to check.' },
      ],
    },
    examples: ['notis env check --resource evg-123 --env nightly --names APP_SECRET,PUBLIC_URL'],
    mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const target = parseTarget(ctx.options);
      const required_names = String(ctx.options.names || '').split(',').map(s => s.trim()).filter(Boolean);
      if (!required_names.length) throw usageError('--names must list at least one setting name.');
      const { payload, requestId } = await callDesk(ctx, { action: 'check', ...target, required_names });
      if (!payload?.ok) {
        const missing = Array.isArray(payload?.missing) ? payload.missing : [];
        throw new CliError({
          code: 'env_settings_missing',
          message: `Missing required settings: ${missing.join(', ')}`,
          exitCode: 1,
          details: { ...payload, request_id: requestId },
        });
      }
      return ctx.output.emitSuccess({
        command: 'env check',
        data: payload,
        requestId,
        meta: { mutating: false },
        humanSummary: 'All required settings are present.',
      });
    },
  },
  {
    command_path: ['env', 'export'],
    summary: 'Export settings as a complete env file with keeper:// references for every secret.',
    when_to_use: 'Export an environment definition safely so another authorized service can import it.',
    args_schema: {
      options: [
        ...TARGET_OPTIONS,
        { flags: '--out <path>', description: 'Write canonical export file directly to <path>.' },
      ],
    },
    examples: ['notis env export --resource evg-123 --env stable --out stable.env'],
    mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const target = parseTarget(ctx.options);
      const { payload, requestId } = await callDesk(ctx, { action: 'export', ...target });
      const items = Array.isArray(payload?.items) ? payload.items : [];
      const canonical = serializeEnvExport(items);
      if (hasOption(ctx.options, 'out')) {
        const outPath = String(ctx.options.out ?? '').trim();
        if (!outPath) throw usageError('--out requires a non-empty file path.');
        writeFileSync(outPath, canonical, { mode: 0o600 });
        return ctx.output.emitSuccess({
          command: 'env export',
          data: { ...payload, written_to: outPath },
          requestId,
          meta: { mutating: false },
          humanSummary: `Exported ${items.length} setting(s) to ${outPath}.`,
        });
      }
      return ctx.output.emitSuccess({
        command: 'env export',
        data: payload,
        requestId,
        meta: { mutating: false },
        humanSummary: canonical.trimEnd(),
      });
    },
  },
  {
    command_path: ['env', 'import'],
    summary: 'Import an exported settings file (canonical env or JSON envelope, including keeper:// references) into a destination service.',
    when_to_use: 'Apply an exported env file into a target service inside the Key Keeper.',
    args_schema: {
      options: [
        ...TARGET_OPTIONS,
        { flags: '--file <path>', description: 'Path to exported env or JSON file.' },
      ],
    },
    examples: ['notis env import --resource evg-clone --env stable --file stable.env'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const target = parseTarget(ctx.options);
      if (!hasOption(ctx.options, 'file') || !String(ctx.options.file ?? '').trim()) {
        throw usageError('--file <path> is required.');
      }
      const raw = readFileSync(String(ctx.options.file), 'utf8');
      const entries = parseEnvImportFile(raw);
      const { payload, requestId } = await callDesk(ctx, { action: 'import', ...target, entries });
      return ctx.output.emitSuccess({
        command: 'env import',
        data: payload,
        requestId,
        meta: { mutating: true },
        humanSummary: formatSettingsTable(payload?.items || []),
      });
    },
  },
];
