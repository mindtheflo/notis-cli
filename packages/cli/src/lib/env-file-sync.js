// Append-only, hash-diffed .env* file sync between a local checkout and Notis Vault (/repository_secrets).
// Values travel only over HTTPS between local .env files and encrypted Vault rows; never printed or logged.

import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';

export const PER_MACHINE_SYNC_KEYS = new Set([
  'NOTIS_CODING_ACCOUNT_KEYS',
  'NOTIS_REPOSITORY_SECRETS_MASTER_KEY',
  'NOTIS_REPOSITORY_SECRETS_PREVIOUS_MASTER_KEY',
]);

const PRUNED_DIRS = new Set([
  'node_modules',
  '.git',
  '.venv',
  '.next',
  '.turbo',
  'dist',
  'build',
  '.context',
]);
const PRUNED_PATHS = ['.claude/worktrees', '.codex/worktrees'];
const BACKUP_NAME = /[._-](bak|backup|orig|old|save|tmp)([._-].*)?$|~$/i;
const EXAMPLE_SUFFIXES = ['.example', '.sample', '.template'];
const KEY_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=(.*)$/;
const ENV_FILE_BASENAME = /^(\.env(\..+)?|.+\.env)$/;

function closingQuoteIndex(text, quote) {
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
    } else if (ch === '\\' && quote === '"') {
      escaped = true;
    } else if (ch === quote) {
      return i;
    }
  }
  return -1;
}

export function normalizedEnvValue(value) {
  const trimmed = String(value || '').trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0];
    const body = trimmed.slice(1);
    const end = closingQuoteIndex(body, quote);
    return end >= 0 ? body.slice(0, end) : body;
  }
  const match = /\s+#/.exec(trimmed);
  return (match ? trimmed.slice(0, match.index) : trimmed).trim();
}

export function envValueHash(value) {
  return createHash('sha256').update(normalizedEnvValue(value), 'utf8').digest('hex');
}

function splitLinesKeepEnds(text) {
  const out = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

/**
 * Parse a .env file into a Map<key, { line, hash }>. Last occurrence of a key wins.
 * Matches server/lib/repository_secrets.py::parse_env_blocks and scripts/dev_env_sync.py::parse.
 */
export function parseEnvBlocks(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const lines = splitLinesKeepEnds(text);
  const entries = new Map();
  let index = 0;
  while (index < lines.length) {
    const bare = lines[index].replace(/\r?\n$/, '');
    const match = KEY_LINE.exec(bare);
    if (!match) {
      index += 1;
      continue;
    }
    const key = match[1];
    let value = match[2].trim();
    let block = [lines[index]];
    if ((value.startsWith('"') || value.startsWith("'")) && closingQuoteIndex(value.slice(1), value[0]) < 0) {
      const quote = value[0];
      let end = -1;
      for (let later = index + 1; later < lines.length; later += 1) {
        if (closingQuoteIndex(lines[later], quote) >= 0) {
          end = later;
          break;
        }
      }
      if (end >= 0) {
        block = lines.slice(index, end + 1);
        value = [value, ...lines.slice(index + 1, end + 1).map(l => l.replace(/\r?\n$/, ''))].join('\n');
        index = end;
      }
    }
    index += 1;
    entries.delete(key);
    entries.set(key, { line: block.join(''), hash: envValueHash(value) });
  }
  return entries;
}

export function isSafeRelativeEnvPath(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) return false;
  const normalized = relPath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (!normalized || isAbsolute(normalized)) return false;
  const parts = normalized.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) return false;
  const name = parts[parts.length - 1];
  if (!ENV_FILE_BASENAME.test(name)) return false;
  const lower = name.toLowerCase();
  if (EXAMPLE_SUFFIXES.some(suffix => lower.endsWith(suffix))) return false;
  if (BACKUP_NAME.test(name)) return false;
  return true;
}

export function listTrackedPaths(root, candidates) {
  const list = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
  if (!list.length) return { tracked: new Set(), gitError: false };
  const result = spawnSync('git', ['-C', root, 'ls-files', '-z', '--', ...list], {
    encoding: 'utf8',
    timeout: 30_000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result.error || result.status !== 0) {
    // When root is not a git repo, treat nothing as tracked; if .git exists and git failed, fail closed.
    if (existsSync(join(root, '.git'))) {
      return { tracked: new Set(list), gitError: true };
    }
    return { tracked: new Set(), gitError: false };
  }
  const tracked = new Set(String(result.stdout || '').split('\0').filter(Boolean));
  return { tracked, gitError: false };
}

export function listTrackedEnvPatterns(root) {
  if (!existsSync(join(root, '.git'))) return [];
  const { tracked } = listTrackedPaths(root, ['*.env', '**/*.env', '.env*', '**/.env*']);
  return [...tracked].sort();
}

function toPosixRelative(root, absPath) {
  const rel = relative(root, absPath);
  return sep === '/' ? rel : rel.split(sep).join(posix.sep);
}

/**
 * Discover untracked, non-backup .env* files under `root`.
 * Symlinks pointing to regular files are followed so symlinked env setups (e.g. a shared GitHub folder)
 * stay in sync cleanly; broken symlinks are skipped safely.
 */
export function discoverEnvFiles(root, { onlyFiles = null } = {}) {
  const absRoot = resolve(root);
  const found = [];

  if (Array.isArray(onlyFiles) && onlyFiles.length) {
    for (const raw of onlyFiles) {
      const clean = String(raw || '').replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
      if (!isSafeRelativeEnvPath(clean)) continue;
      const full = join(absRoot, clean);
      try {
        if (statSync(full).isFile()) found.push(clean);
      } catch {
        // File does not exist locally yet (may still be pulled from Vault).
      }
    }
  } else {
    const stack = [absRoot];
    while (stack.length) {
      const current = stack.pop();
      let entries;
      try {
        entries = readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = join(current, entry.name);
        const rel = toPosixRelative(absRoot, full);
        if (entry.isDirectory()) {
          if (PRUNED_DIRS.has(entry.name)) continue;
          if (PRUNED_PATHS.some(suffix => rel === suffix || rel.endsWith(`/${suffix}`))) continue;
          if (full !== absRoot && existsSync(join(full, '.git'))) continue;
          stack.push(full);
          continue;
        }
        if (!isSafeRelativeEnvPath(rel)) continue;
        if (entry.isFile()) {
          found.push(rel);
        } else if (entry.isSymbolicLink()) {
          try {
            if (statSync(full).isFile()) found.push(rel);
          } catch {
            // Broken symlink: do not crash discovery.
          }
        }
      }
    }
  }

  const { tracked, gitError } = listTrackedPaths(absRoot, found);
  const files = found.filter(rel => !tracked.has(rel)).sort();
  return { files, gitError };
}

export function buildSyncPayloadFiles(root, relPaths, { includeLines = true } = {}) {
  const absRoot = resolve(root);
  const files = {};
  for (const rel of relPaths) {
    let raw = '';
    try {
      raw = readFileSync(join(absRoot, rel), 'utf8');
    } catch {
      continue;
    }
    const parsed = parseEnvBlocks(raw);
    const entries = {};
    for (const [key, { line, hash }] of parsed.entries()) {
      if (PER_MACHINE_SYNC_KEYS.has(key)) continue;
      entries[key] = includeLines ? { hash, line } : { hash };
    }
    files[rel] = { entries };
  }
  return files;
}

function ensureTrailingNewline(block) {
  return block.endsWith('\n') ? block : `${block}\n`;
}

function mergeLocalEnvText(existingText, additions, replacements) {
  let result = existingText;
  const replaceMap = replacements && typeof replacements === 'object' ? replacements : {};
  const addMap = additions && typeof additions === 'object' ? additions : {};

  let replacedKeys = [];
  if (Object.keys(replaceMap).length) {
    const lines = splitLinesKeepEnds(existingText.replace(/^\uFEFF/, ''));
    const out = [];
    const done = new Set();
    let index = 0;
    while (index < lines.length) {
      const bare = lines[index].replace(/\r?\n$/, '');
      const match = KEY_LINE.exec(bare);
      if (!match) {
        out.push(lines[index]);
        index += 1;
        continue;
      }
      const key = match[1];
      const value = match[2].trim();
      let end = index;
      if ((value.startsWith('"') || value.startsWith("'")) && closingQuoteIndex(value.slice(1), value[0]) < 0) {
        const quote = value[0];
        for (let later = index + 1; later < lines.length; later += 1) {
          if (closingQuoteIndex(lines[later], quote) >= 0) {
            end = later;
            break;
          }
        }
      }
      if (Object.prototype.hasOwnProperty.call(replaceMap, key)) {
        if (!done.has(key)) {
          out.push(ensureTrailingNewline(String(replaceMap[key])));
          done.add(key);
        }
      } else {
        out.push(...lines.slice(index, end + 1));
      }
      index = end + 1;
    }
    result = out.join('');
    replacedKeys = [...done];
  }

  const addKeys = Object.keys(addMap).filter((key) => {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return !new RegExp(`^\\s*(?:export\\s+)?${escaped}\\s*=`, 'm').test(result);
  });
  if (addKeys.length) {
    const added = addKeys.map(k => ensureTrailingNewline(String(addMap[k]))).join('');
    if (result && !result.endsWith('\n')) result += '\n';
    result += added;
  }
  return { content: result, addedKeys: addKeys, replacedKeys };
}

/**
 * Atomically update `targetPath` (mode 0600).
 * If `targetPath` is a symlink to a regular file, resolves its real target and atomically replaces
 * the target file so the symlink itself stays intact.
 */
export function writeLocalEnvChanges(targetPath, { additions = {}, replacements = {} } = {}) {
  let writePath = targetPath;
  try {
    const lstat = lstatSync(targetPath);
    if (lstat.isSymbolicLink()) {
      try {
        const resolved = realpathSync(targetPath);
        if (!statSync(resolved).isFile()) return { status: 'not_file', added: [], replaced: [] };
        writePath = resolved;
      } catch {
        return { status: 'broken_link', added: [], replaced: [] };
      }
    } else if (!lstat.isFile()) {
      return { status: 'not_file', added: [], replaced: [] };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') return { status: `error:${err?.code || 'stat'}`, added: [], replaced: [] };
  }

  const parent = dirname(writePath);
  if (!existsSync(parent)) return { status: 'no_folder', added: [], replaced: [] };

  let beforeBuf = Buffer.alloc(0);
  try {
    beforeBuf = readFileSync(writePath);
  } catch (err) {
    if (err?.code !== 'ENOENT') return { status: `error:${err?.code || 'read'}`, added: [], replaced: [] };
  }

  const beforeText = beforeBuf.toString('utf8');
  const { content, addedKeys, replacedKeys } = mergeLocalEnvText(beforeText, additions, replacements);
  if (!addedKeys.length && !replacedKeys.length) {
    return { status: 'unchanged', added: [], replaced: [] };
  }

  const tmpPath = join(parent, `notis-env-sync-${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    chmodSync(tmpPath, 0o600);
    let nowBuf = Buffer.alloc(0);
    try {
      nowBuf = readFileSync(writePath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    if (!nowBuf.equals(beforeBuf)) {
      return { status: 'changed', added: [], replaced: [] };
    }
    renameSync(tmpPath, writePath);
    return { status: 'written', added: addedKeys.sort(), replaced: replacedKeys.sort() };
  } catch (err) {
    return { status: `error:${err?.code || 'write'}`, added: [], replaced: [] };
  } finally {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

export function applySyncResponseLocally(root, response) {
  const absRoot = resolve(root);
  const pull = response?.pull && typeof response.pull === 'object' ? response.pull : {};
  const replaceLocal = response?.replace_local && typeof response.replace_local === 'object' ? response.replace_local : {};
  const candidatePaths = [...new Set([...Object.keys(pull), ...Object.keys(replaceLocal)])].sort();
  const { tracked, gitError } = listTrackedPaths(absRoot, candidatePaths);

  const pulled = {};
  const replacedLocal = {};
  const waiting = {};

  for (const rel of candidatePaths) {
    if (!isSafeRelativeEnvPath(rel) || tracked.has(rel)) continue;
    const additions = {};
    for (const [k, line] of Object.entries(pull[rel] || {})) {
      if (!PER_MACHINE_SYNC_KEYS.has(k) && typeof line === 'string') additions[k] = line;
    }
    const replacements = {};
    for (const [k, line] of Object.entries(replaceLocal[rel] || {})) {
      if (!PER_MACHINE_SYNC_KEYS.has(k) && typeof line === 'string') replacements[k] = line;
    }
    if (!Object.keys(additions).length && !Object.keys(replacements).length) continue;

    const outcome = writeLocalEnvChanges(join(absRoot, rel), { additions, replacements });
    if (outcome.status === 'written') {
      if (outcome.added.length) pulled[rel] = outcome.added;
      if (outcome.replaced.length) replacedLocal[rel] = outcome.replaced;
    } else if (outcome.status !== 'unchanged') {
      waiting[rel] = {
        status: outcome.status,
        count: Object.keys(additions).length + Object.keys(replacements).length,
      };
    }
  }

  return { pulled, replacedLocal, waiting, gitError };
}

export function defaultSyncMode(env = process.env) {
  if (String(env?.NOTIS_EPHEMERAL_SANDBOX || '').trim() === '1') return 'pull';
  if (String(env?.NOTIS_SANDBOX_ID || '').trim()) return 'pull';
  return 'sync';
}

export function formatSyncHumanSummary(summary) {
  const lines = [];
  for (const [file, keys] of Object.entries(summary.pushed || {})) {
    if (keys.length) lines.push(`${file}: pushed ${keys.length} key(s) to Vault (${keys.join(', ')})`);
  }
  for (const [file, keys] of Object.entries(summary.replaced_in_vault || {})) {
    if (keys.length) lines.push(`${file}: replaced ${keys.length} key(s) in Vault (${keys.join(', ')})`);
  }
  for (const [file, keys] of Object.entries(summary.pulled || {})) {
    if (keys.length) lines.push(`${file}: pulled ${keys.length} key(s) from Vault (${keys.join(', ')})`);
  }
  for (const [file, keys] of Object.entries(summary.replaced_local || {})) {
    if (keys.length) lines.push(`${file}: updated ${keys.length} local key(s) from Vault (${keys.join(', ')})`);
  }
  for (const [file, keys] of Object.entries(summary.differ || {})) {
    if (keys.length) lines.push(`${file}: ${keys.join(', ')} differ between local and Vault (kept both; pass --prefer local or --prefer vault to resolve)`);
  }
  for (const [file, keys] of Object.entries(summary.refused || {})) {
    if (keys.length) lines.push(`${file}: skipped protected key(s) (${keys.join(', ')})`);
  }
  for (const [file, info] of Object.entries(summary.waiting || {})) {
    lines.push(`${file}: ${info.count} key(s) not written (${info.status})`);
  }
  if (!lines.length) {
    return `Env files for ${summary.repository} are already in sync with Vault (${summary.mode}).`;
  }
  return lines.join('\n');
}
