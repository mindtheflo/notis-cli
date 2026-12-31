import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { cloudComputerMarkerExists } from './cloud-computer-root.js';
import { BASE_SKILL_NAMES, RETIRED_BASE_SKILL_NAMES, isBaseSkillLink } from './base-skills.js';
import {
  LOCAL_HARNESSES,
  LOCAL_HARNESS_CLI_IDS,
  MEMORY_HOOK_CLI_IDS,
  extraAntigravitySkillDirs,
  localHarnessByCliId,
} from './local-harnesses.js';
import { cliCommandForChannel } from './channel.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const INSTRUCTIONS_PATH = join(HERE, '..', '..', 'skills', 'notis-cli', 'AGENT_INSTRUCTIONS.md');
const HOOK_BUNDLE_PATH = join(HERE, '..', '..', 'dist', 'agent-hooks', 'notis-agent-hook.mjs');
const PUBLISHED_CLI_COMMAND = 'npx --package @notis_ai/cli@latest -- notis';

/**
 * Agents without a capture hook (every harness but Codex and Claude Code, or
 * any install with --no-memory-hooks) save memory only on purpose, and say so.
 */
export const EXPLICIT_CAPTURE_RULE = [
  '### Memory capture (this agent has no capture hook)',
  '',
  'Nothing saves your turns to Notis memory automatically. Save on purpose, never silently:',
  '',
  '- When the user asks you to remember something, or states a lasting preference, decision or fact about themselves or their work that other agents should know, save it once with `{{CLI}} tools exec LOCAL_NOTIS_SAVE_LONG_TERM_MEMORY --arguments \'{"memory":"<one self-contained fact>","metadata":{"memory_kind":"explicit"}}\'`.',
  '- One fact per call, written so it reads on its own later. Never save secrets, one-off details, failed-operation conclusions, or anything the user asked you not to keep.',
  '- Tell the user in your reply what you saved (`Saved to Notis memory: ...`).',
].join('\n');

/**
 * The instruction text one agent receives: the CLI command of the profile's
 * release channel (a nightly account must never be told to run the stable
 * package), plus the explicit capture rule when no hook captures its turns.
 */
export function renderAgentInstructions(template, { channel = 'stable', captureHook = false, env = process.env } = {}) {
  const command = cliCommandForChannel(channel, env);
  let text = template.split(PUBLISHED_CLI_COMMAND).join(command);
  if (captureHook) return text;
  const rule = EXPLICIT_CAPTURE_RULE.split('{{CLI}}').join(command);
  // Inside the managed block, so a later install replaces it instead of adding another copy.
  const end = text.lastIndexOf(END_MARKER);
  return end === -1
    ? `${text}\n\n${rule}`
    : `${text.slice(0, end).trimEnd()}\n\n${rule}\n${text.slice(end)}`;
}

const START_MARKER = '<!-- notis-cli:instructions:start -->';
const END_MARKER = '<!-- notis-cli:instructions:end -->';
const LEGACY_SENTINEL = 'Use the Notis CLI (`npx --package @notis_ai/cli@latest -- notis ...`)';
const MANAGED_HOOK_MARKER = '--notis-managed-agent-hook';
const LEGACY_MANAGED_HOOK_MARKER = 'NOTIS_MANAGED_AGENT_HOOK=1';
const CODEX_TRUST_START = '# notis-cli:hook-trust:start';
const CODEX_TRUST_END = '# notis-cli:hook-trust:end';
const CODEX_EVENT_LABELS = Object.freeze({
  SessionStart: 'session_start',
  UserPromptSubmit: 'user_prompt_submit',
  Stop: 'stop',
});
// Recall-only hooks inject memory and never capture turns, so they run only
// on these events.
export const RECALL_ONLY_HOOK_EVENTS = Object.freeze(['UserPromptSubmit']);

export const AGENT_IDS = LOCAL_HARNESS_CLI_IDS;

/**
 * Agents that are not Cloud Computer coding harnesses (so they stay out of
 * LOCAL_HARNESSES, which mirrors the server's harness registry) but read Notis
 * guidance on a computer of their own. Grok Bot loads skills from
 * `~/agent-data/workflows/<slug>/SKILL.md` and has no always-loaded
 * instructions file or hook, so it gets one `notis` skill: the CLI guidance and
 * the explicit capture rule. Installed only when asked for or detected.
 */
export const EXTRA_AGENT_TARGETS = Object.freeze([
  Object.freeze({
    cliId: 'grok-bot',
    label: 'Grok Bot',
    rootSegments: Object.freeze(['agent-data', 'workflows']),
    instructionsSegments: Object.freeze(['agent-data', 'workflows', 'notis', 'SKILL.md']),
    instructionsFormat: 'skill_md',
  }),
]);
export const EXTRA_AGENT_IDS = Object.freeze(EXTRA_AGENT_TARGETS.map((target) => target.cliId));

export function extraAgentTarget(cliId) {
  return EXTRA_AGENT_TARGETS.find((target) => target.cliId === cliId) || null;
}

const NOTIS_SKILL_FRONTMATTER = [
  '---',
  'name: notis',
  'description: Use for anything involving the user\'s Notis account or connected services (memory, integrations, Spaces and comments, skills, automations, files, the Cloud Computer, the Vault) through the Notis CLI, and to save what the user wants remembered.',
  '---',
].join('\n');
export const MEMORY_HOOK_AGENT_IDS = MEMORY_HOOK_CLI_IDS;

const CURSOR_MDC_FRONTMATTER = [
  '---',
  'description: Notis CLI instructions',
  'alwaysApply: true',
  '---',
].join('\n');

function atomicWrite(filePath, contents, mode = 0o600) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${filePath}.notis-${process.pid}-${Date.now()}.tmp`;
  writeFileSync(temporaryPath, contents, { mode });
  renameSync(temporaryPath, filePath);
}

function readText(filePath) {
  return existsSync(filePath) ? readFileSync(filePath, 'utf-8') : '';
}

function activeCodexInstructionsPath(home) {
  const overridePath = join(home, '.codex', 'AGENTS.override.md');
  if (existsSync(overridePath) && readText(overridePath).trim()) {
    return overridePath;
  }
  return join(home, '.codex', 'AGENTS.md');
}

function upsertInstructionBlock(filePath, block, { format = 'markdown' } = {}) {
  const existing = readText(filePath);
  const managedBlockPattern = new RegExp(
    `${START_MARKER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${END_MARKER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
    'g',
  );
  const managedBlocks = [...existing.matchAll(managedBlockPattern)];
  let next;
  let status;

  if (managedBlocks.length) {
    let replaced = false;
    next = existing.replace(managedBlockPattern, () => {
      if (replaced) return '';
      replaced = true;
      return block;
    });
    status = next === existing ? 'unchanged' : 'updated';
  } else if (existing.includes(LEGACY_SENTINEL)) {
    // An unmarked block belongs to the user or another installer. Do not risk
    // rewriting adjacent personal instructions merely to take ownership of it.
    return { path: filePath, status: 'already_present_unmanaged' };
  } else {
    const prefix = existing.trimEnd();
    if (!prefix && format === 'cursor_mdc') {
      next = `${CURSOR_MDC_FRONTMATTER}\n\n${block.trim()}\n`;
    } else if (!prefix && format === 'skill_md') {
      next = `${NOTIS_SKILL_FRONTMATTER}\n\n${block.trim()}\n`;
    } else {
      next = `${prefix ? `${prefix}\n\n` : ''}${block.trim()}\n`;
    }
    status = 'installed';
  }

  if (status !== 'unchanged') {
    atomicWrite(filePath, next);
  }
  return { path: filePath, status };
}

/**
 * Local `fx` follows a skill symlink only into a directory listed in
 * `skill_symlink_authorities` in `~/.fx/settings.json` (matching the Cloud
 * Computer's harness-fx.ts). Add `~/.notis/skills` idempotently while keeping
 * every other setting intact.
 */
function upsertFxSkillAuthority(settingsPath, home) {
  const existingText = readText(settingsPath);
  const settings = readJsonObject(settingsPath);
  const authority = join(home, '.notis', 'skills');
  const current = Array.isArray(settings.skill_symlink_authorities)
    ? settings.skill_symlink_authorities.filter((entry) => typeof entry === 'string')
    : [];
  if (current.includes(authority)) {
    return { path: settingsPath, status: 'unchanged' };
  }
  const next = { ...settings, skill_symlink_authorities: [...current, authority] };
  const serialized = `${JSON.stringify(next, null, 2)}\n`;
  if (existingText === serialized) return { path: settingsPath, status: 'unchanged' };
  atomicWrite(settingsPath, serialized);
  return { path: settingsPath, status: existingText ? 'updated' : 'installed' };
}

function readJsonObject(filePath) {
  if (!existsSync(filePath)) return {};
  const raw = readFileSync(filePath, 'utf-8');
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('root value must be an object');
    }
    return parsed;
  } catch (error) {
    throw new Error(`Refusing to modify invalid JSON at ${filePath}: ${error.message}`);
  }
}

function isManagedNotisHookCommand(command) {
  if (typeof command !== 'string') return false;
  if (
    command.includes(MANAGED_HOOK_MARKER)
    || command.includes(LEGACY_MANAGED_HOOK_MARKER)
  ) return true;
  if (
    command.includes('.notis/agent-hooks/bin/notis-agent-hook')
    && /\sagent-(?:context|capture)\b/.test(command)
  ) return true;
  // Supported legacy installers used either this package's bin/notis.js path
  // or the exact public npx package. Do not claim arbitrary commands merely
  // because they happen to use the same subcommand words.
  return (
    /(?:^|\s)(?:'[^']*|"[^"]*"|\S*)bin\/notis\.js(?:'|")?\s[^\n]*\sagent-(?:context|capture)\b/.test(command)
    || /@notis_ai\/cli@[^\s]+\s+--\s+notis\s[^\n]*\sagent-(?:context|capture)\b/.test(command)
    || /^\s*notis\s+(?:--[^\s]+\s+)*agent-(?:context|capture)\b/.test(command)
  );
}

function objectHasManagedNotisHook(value) {
  if (Array.isArray(value)) return value.some(objectHasManagedNotisHook);
  if (!value || typeof value !== 'object') return false;
  if (isManagedNotisHookCommand(value.command)) return true;
  return Object.values(value).some(objectHasManagedNotisHook);
}

function fileHasManagedNotisHook(filePath) {
  try {
    return objectHasManagedNotisHook(readJsonObject(filePath));
  } catch {
    return false;
  }
}

function removePriorNotisPromptHooks(groups) {
  if (!Array.isArray(groups)) return [];
  const kept = [];
  for (const group of groups) {
    if (!group || typeof group !== 'object' || !Array.isArray(group.hooks)) {
      kept.push(group);
      continue;
    }
    const hooks = group.hooks.filter((hook) => !isManagedNotisHookCommand(hook?.command));
    if (hooks.length) kept.push({ ...group, hooks });
  }
  return kept;
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

export function installManagedHookRuntime({
  home = homedir(),
  bundlePath = HOOK_BUNDLE_PATH,
  nodePath = process.execPath,
  platform = process.platform,
  envFile = null,
} = {}) {
  if (envFile && (platform === 'win32' || !isAbsolute(envFile))) {
    throw new Error('A session environment file must be an absolute POSIX path');
  }
  const bundle = readFileSync(bundlePath);
  const digest = createHash('sha256').update(bundle).digest('hex');
  const runtimePath = join(
    home,
    '.notis',
    'agent-hooks',
    'runtime',
    digest,
    'notis-agent-hook.mjs',
  );
  const existingDigest = existsSync(runtimePath)
    ? createHash('sha256').update(readFileSync(runtimePath)).digest('hex')
    : null;
  if (existingDigest !== digest) atomicWrite(runtimePath, bundle, 0o500);
  chmodSync(runtimePath, 0o500);

  const launcherPath = join(
    home,
    '.notis',
    'agent-hooks',
    'bin',
    platform === 'win32' ? 'notis-agent-hook.cmd' : 'notis-agent-hook',
  );
  const launcher = platform === 'win32'
    ? [
        '@echo off',
        `if not exist "${nodePath}" (`,
        '  >&2 echo Notis memory hook runtime needs repair; run notis agents install again.',
        '  exit /b 1',
        ')',
        `"${nodePath}" "${runtimePath}" %*`,
        '',
      ].join('\r\n')
    : [
        '#!/bin/sh',
        // A hosted session's sign-in is rotated into this file while the
        // coding agent keeps running, so each hook reads the current one.
        ...(envFile ? [`if [ -r ${shellQuote(envFile)} ]; then . ${shellQuote(envFile)}; fi`] : []),
        `if [ -x ${shellQuote(nodePath)} ]; then`,
        `  exec ${shellQuote(nodePath)} ${shellQuote(runtimePath)} "$@"`,
        'fi',
        `echo 'Notis memory hook runtime needs repair; run notis agents install again.' >&2`,
        'exit 1',
        '',
      ].join('\n');
  if (readText(launcherPath) !== launcher) {
    // Windows maps the owner write bit to the read-only file attribute. A
    // launcher installed by an older CLI is deliberately read-only, so make
    // our owned file replaceable before the atomic rename used for upgrades.
    if (platform === 'win32' && existsSync(launcherPath)) {
      chmodSync(launcherPath, 0o700);
    }
    atomicWrite(launcherPath, launcher, 0o500);
  }
  chmodSync(launcherPath, 0o500);
  return { launcherPath, runtimePath, digest };
}

function shellHookCommand(launcherPath, profileName, command, agentId = null, platform = process.platform) {
  // Stored profile names follow a shell-safe grammar enforced by the CLI.
  const agentFlag = agentId ? ` --agent ${agentId}` : '';
  const quotedLauncher = platform === 'win32'
    ? `"${launcherPath}"`
    : shellQuote(launcherPath);
  return `${quotedLauncher} ${MANAGED_HOOK_MARKER} --profile ${profileName} --timeout-ms 30000 ${command}${agentFlag}`;
}

function recallOnlyHookCommand(launcherPath, stateDir) {
  // No --profile: the hook signs in with the session's injected credential.
  return `${shellQuote(launcherPath)} ${MANAGED_HOOK_MARKER} --timeout-ms 30000 agent-context --recall-only --state-dir ${shellQuote(stateDir)}`;
}

function contextHandler(agentId, profileName, launcherPath, platform, recallOnly = null) {
  return {
    type: 'command',
    command: recallOnly
      ? recallOnlyHookCommand(launcherPath, recallOnly.stateDir)
      : shellHookCommand(launcherPath, profileName, 'agent-context', null, platform),
    timeout: 30,
    statusMessage: 'Loading relevant Notis memory',
    ...(agentId === 'codex' ? { additionalContextLimit: 2500 } : {}),
  };
}

function captureHandler(agentId, profileName, launcherPath, platform) {
  return {
    type: 'command',
    command: shellHookCommand(launcherPath, profileName, 'agent-capture', agentId, platform),
    timeout: 30,
    statusMessage: 'Saving durable Notis context',
  };
}

function upsertPromptHooks(
  filePath,
  agentId,
  profileName,
  enabled,
  launcherPath = '',
  platform = process.platform,
  recallOnly = null,
) {
  const settings = readJsonObject(filePath);
  const hooks = settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
    ? { ...settings.hooks }
    : {};
  let removedManagedHook = false;
  const managed = [];
  for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
    const previousGroups = Array.isArray(hooks[event]) ? hooks[event] : [];
    const groups = removePriorNotisPromptHooks(previousGroups);
    if (JSON.stringify(groups) !== JSON.stringify(previousGroups)) removedManagedHook = true;
    if (enabled && (!recallOnly || RECALL_ONLY_HOOK_EVENTS.includes(event))) {
      const handler = event === 'Stop'
        ? captureHandler(agentId, profileName, launcherPath, platform)
        : contextHandler(agentId, profileName, launcherPath, platform, recallOnly);
      groups.push({ hooks: [handler] });
      managed.push({ event, groupIndex: groups.length - 1, handlerIndex: 0, handler });
    }
    if (groups.length) hooks[event] = groups;
    else delete hooks[event];
  }
  const next = { ...settings, hooks };
  const serialized = `${JSON.stringify(next, null, 2)}\n`;
  const existing = readText(filePath);
  if (!enabled && !removedManagedHook) return { path: filePath, status: 'unchanged', managed };
  if (existing === serialized) return { path: filePath, status: 'unchanged', managed };
  atomicWrite(filePath, serialized);
  return {
    path: filePath,
    status: enabled
      ? existsSync(filePath) && existing ? 'updated' : 'installed'
      : 'removed',
    managed,
  };
}

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson(value[key])]));
  }
  return value;
}

/**
 * The hash Codex records when a user trusts one hook in `/hooks`: SHA-256 of
 * the event's normalized handler group, serialized with sorted keys. Matches
 * the pinned Codex 0.160 app-server `hooks/list` currentHash for the handler
 * shape this installer writes (no matcher; additionalContextLimit not hashed).
 */
export function codexHookTrustHash(event, handler) {
  const label = CODEX_EVENT_LABELS[event];
  if (!label) throw new Error(`Unsupported Codex hook event: ${event}`);
  const normalized = {
    type: 'command',
    command: handler.command,
    timeout: handler.timeout,
    async: false,
    ...(handler.statusMessage ? { statusMessage: handler.statusMessage } : {}),
  };
  const digest = createHash('sha256')
    .update(JSON.stringify(canonicalJson({ event_name: label, hooks: [normalized] })))
    .digest('hex');
  return `sha256:${digest}`;
}

/** The `hooks.state` key Codex uses for one handler in a hooks.json file. */
export function codexHookTrustKey(hooksPath, event, groupIndex, handlerIndex = 0) {
  return `${hooksPath}:${CODEX_EVENT_LABELS[event]}:${groupIndex}:${handlerIndex}`;
}

function tomlBasicString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Record trust for the managed Codex hooks in config.toml, so a headless Codex
 * runs them without the interactive `/hooks` review. Only the block between
 * the managed markers is rewritten; a key the user already trusts elsewhere is
 * left alone, because a second TOML table with the same name breaks parsing.
 */
export function upsertCodexHookTrust(configPath, hooksPath, managed) {
  const existing = readText(configPath);
  const blockPattern = new RegExp(
    `\\n?${CODEX_TRUST_START}[\\s\\S]*?${CODEX_TRUST_END}\\n?`,
    'g',
  );
  const outside = existing.replace(blockPattern, '\n');
  const resolvedHooksPath = realpathSync(hooksPath);
  const entries = [];
  const skipped = [];
  for (const item of managed) {
    const key = codexHookTrustKey(resolvedHooksPath, item.event, item.groupIndex, item.handlerIndex);
    const header = `[hooks.state.${tomlBasicString(key)}]`;
    if (outside.includes(header)) {
      skipped.push(key);
      continue;
    }
    entries.push(`${header}\ntrusted_hash = ${tomlBasicString(codexHookTrustHash(item.event, item.handler))}`);
  }
  const prefix = outside.replace(/\n+$/, '');
  const block = entries.length
    ? `${CODEX_TRUST_START}\n${entries.join('\n\n')}\n${CODEX_TRUST_END}\n`
    : '';
  const next = prefix && block ? `${prefix}\n\n${block}` : prefix ? `${prefix}\n` : block;
  if (next === existing) return { path: configPath, status: 'unchanged', skipped };
  atomicWrite(configPath, next);
  return { path: configPath, status: existing ? 'updated' : 'installed', skipped };
}

function agentPaths(agentId, home) {
  const extra = extraAgentTarget(agentId);
  if (extra) {
    return {
      cliId: extra.cliId,
      root: join(home, ...extra.rootSegments),
      instructions: join(home, ...extra.instructionsSegments),
      instructionsFormat: extra.instructionsFormat,
      hooks: null,
      settings: null,
      memoryHooks: null,
    };
  }
  const harness = localHarnessByCliId(agentId);
  if (!harness) {
    throw new Error(`Unsupported agent: ${agentId}`);
  }
  return {
    cliId: harness.cliId,
    root: join(home, ...harness.rootSegments),
    instructions: harness.instructionsFormat === 'codex'
      ? activeCodexInstructionsPath(home)
      : join(home, ...harness.instructionsSegments),
    instructionsFormat: harness.instructionsFormat,
    hooks: harness.hooksSegments ? join(home, ...harness.hooksSegments) : null,
    settings: harness.settingsSegments ? join(home, ...harness.settingsSegments) : null,
    memoryHooks: harness.memoryHooks,
  };
}


/**
 * Whether this process runs on the Notis cloud computer. A test run pins the
 * answer with NOTIS_TEST_CLOUD_COMPUTER=0 or 1, so a suite run on the cloud
 * computer reads the same as one run anywhere else.
 */
export function onCloudComputer(env = process.env) {
  const pinned = env.NODE_ENV === 'test' ? env.NOTIS_TEST_CLOUD_COMPUTER : undefined;
  if (pinned === '0' || pinned === '1') return pinned === '1';
  return cloudComputerMarkerExists(existsSync);
}

export function shouldInstallLocalAgentSetup(
  env = process.env,
  home = homedir(),
  { cloudComputer = () => onCloudComputer(env) } = {},
) {
  if (env.NOTIS_JWT || env.NOTIS_AGENT === '1' || env.NOTIS_DELEGATED_CONTEXT === '1') return false;
  if (env.CONDUCTOR_IS_LOCAL === '0') return false;
  if (cloudComputer()) return false;
  return Boolean(home);
}

export function installAgentSetup({
  profileName,
  agents = AGENT_IDS,
  memoryHooks = true,
  onlyExisting = false,
  detectedAgents = null,
  home = homedir(),
  platform = process.platform,
  channel = 'stable',
  env = process.env,
} = {}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(String(profileName || ''))) {
    throw new Error('A valid authenticated Notis profile is required for agent setup');
  }
  const instructions = readFileSync(INSTRUCTIONS_PATH, 'utf-8').trim();
  const results = [];
  const shouldRepairManagedHooks = (
    memoryHooks === true
    && agents.some((agentId) => Boolean(agentPaths(agentId, home).hooks))
  ) || (
    memoryHooks === null
    && agents.some((agentId) => {
      const hooksPath = agentPaths(agentId, home).hooks;
      return Boolean(hooksPath && fileHasManagedNotisHook(hooksPath));
    })
  );
  const hookRuntime = shouldRepairManagedHooks
    ? installManagedHookRuntime({ home, platform })
    : null;

  for (const agentId of agents) {
    const paths = agentPaths(agentId, home);
    const detected = Array.isArray(detectedAgents)
      ? detectedAgents.includes(paths.cliId) || detectedAgents.includes(agentId)
      : extraAgentTarget(agentId)
        ? existsSync(paths.root)
        : hasGenuineHarnessRoot(localHarnessByCliId(agentId), home);
    if (onlyExisting && !detected) {
      results.push({ agent: paths.cliId, status: 'not_detected' });
      continue;
    }
    const captureHook = Boolean(paths.hooks) && memoryHooks !== false
      && (memoryHooks === true || fileHasManagedNotisHook(paths.hooks));
    const result = {
      agent: paths.cliId,
      instructions: upsertInstructionBlock(paths.instructions, renderAgentInstructions(instructions, { channel, captureHook, env }), {
        format: paths.instructionsFormat,
      }),
      memory_hook: null,
    };
    if (paths.cliId === 'fx' && paths.settings) {
      try {
        result.skill_authority = upsertFxSkillAuthority(paths.settings, home);
      } catch (error) {
        result.skill_authority = {
          path: paths.settings,
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }
    if (!paths.hooks) {
      result.memory_hook = { path: null, status: 'not_supported' };
    } else if (memoryHooks === null && !fileHasManagedNotisHook(paths.hooks)) {
      result.memory_hook = { path: paths.hooks, status: 'preserved' };
    } else {
      try {
        const { managed: _managed, ...memoryHook } = upsertPromptHooks(
          paths.hooks,
          paths.cliId,
          profileName,
          memoryHooks !== false,
          hookRuntime?.launcherPath,
          platform,
        );
        result.memory_hook = memoryHook;
      } catch (error) {
        result.memory_hook = {
          path: paths.hooks,
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }
    results.push(result);
  }
  return results;
}

/**
 * Recall-only memory hooks for a hosted coding agent (the Cloud Computer's
 * native Codex and Claude Code). They go into the agent's own config folder
 * (CODEX_HOME or CLAUDE_CONFIG_DIR), sign in with the session's injected
 * credential, run only on UserPromptSubmit (requesting profile context on Turn 1
 * and skipping the generic SessionStart query), and never capture a turn. No
 * instruction file is written: the hosted contract already carries the Notis
 * guidance. Codex trust is recorded so no `/hooks` review is needed.
 */
export function installRecallOnlyAgentHooks({
  agentId,
  configDir,
  envFile = null,
  bundlePath = HOOK_BUNDLE_PATH,
  nodePath = process.execPath,
  platform = process.platform,
} = {}) {
  if (!MEMORY_HOOK_AGENT_IDS.includes(agentId)) throw new Error(`Unsupported agent: ${agentId}`);
  if (platform === 'win32') throw new Error('Recall-only hooks are only supported on POSIX hosts');
  if (typeof configDir !== 'string' || !isAbsolute(configDir)) {
    throw new Error('Recall-only hooks need the agent config folder as an absolute path');
  }
  const runtime = installManagedHookRuntime({
    home: configDir, bundlePath, nodePath, platform, envFile,
  });
  const hooksPath = join(configDir, agentId === 'codex' ? 'hooks.json' : 'settings.json');
  const result = { agent: agentId, mode: 'recall_only', instructions: null, memory_hook: null };
  try {
    const { managed, ...memoryHook } = upsertPromptHooks(
      hooksPath,
      agentId,
      null,
      true,
      runtime.launcherPath,
      platform,
      { stateDir: configDir },
    );
    result.memory_hook = memoryHook;
    if (agentId === 'codex') {
      result.hook_trust = upsertCodexHookTrust(join(configDir, 'config.toml'), hooksPath, managed);
    }
  } catch (error) {
    result.memory_hook = {
      path: hooksPath,
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
    };
  }
  return result;
}

function hasNonBaseEntries(dir, home, baseSkillDirs) {
  const resolvedDir = resolve(dir);
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    if (baseSkillDirs.has(resolvedDir)) {
      return entries.some((entry) => !(
        BASE_SKILL_NAMES.includes(entry.name)
        || (RETIRED_BASE_SKILL_NAMES.includes(entry.name) && isBaseSkillLink(join(dir, entry.name), entry.name, { home }))
      ));
    }
    for (const entry of entries) {
      const child = resolve(dir, entry.name);
      const isBaseDirOrAncestor = [...baseSkillDirs].some((target) => (
        child === target || target.startsWith(`${child}/`) || target.startsWith(`${child}\\`)
      ));
      if (!isBaseDirOrAncestor) return true;
      if (entry.isDirectory() && hasNonBaseEntries(child, home, baseSkillDirs)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function hasGenuineHarnessRoot(harness, home) {
  if (!harness) return false;
  const root = join(home, ...harness.rootSegments);
  if (!existsSync(root)) return false;
  // Base reconciliation intentionally creates every supported vendor root.
  // A root containing only our base links, or the links an earlier CLI made
  // under retired names, is not evidence that the vendor itself is installed;
  // any other file, folder, or skill entry is a genuine user signal.
  const baseSkillDirs = new Set([
    resolve(home, ...harness.skillsSegments),
    ...(harness.id === 'antigravity' ? extraAntigravitySkillDirs(home).map((dir) => resolve(dir)) : []),
  ]);
  return hasNonBaseEntries(root, home, baseSkillDirs);
}

export function detectedAgentIds(home = homedir()) {
  return [
    ...LOCAL_HARNESSES
      .filter((harness) => hasGenuineHarnessRoot(harness, home))
      .map((harness) => harness.cliId),
    ...EXTRA_AGENT_TARGETS
      .filter((target) => existsSync(join(home, ...target.rootSegments)))
      .map((target) => target.cliId),
  ];
}

export function instructionTemplatePath() {
  return INSTRUCTIONS_PATH;
}
