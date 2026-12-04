import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Canonical registry of local coding harnesses supported by Notis skill sync,
 * base-skill installation, and local CLI context setup.
 *
 * Mirrors `server/lib/agent_runtime/coding-harnesses.json` in exact order
 * (`packages/cli/test/local-harnesses.test.js` fails when they drift) so local
 * harness support always matches remote Cloud Computer harness support.
 */
export const LOCAL_HARNESSES = Object.freeze([
  Object.freeze({
    id: 'claude_code',
    cliId: 'claude-code',
    label: 'Claude Code',
    rootSegments: Object.freeze(['.claude']),
    skillsSegments: Object.freeze(['.claude', 'skills']),
    instructionsSegments: Object.freeze(['.claude', 'CLAUDE.md']),
    instructionsFormat: 'markdown',
    hooksSegments: Object.freeze(['.claude', 'settings.json']),
    memoryHooks: 'claude',
    scanLabel: 'claude',
    scanPriority: 5,
  }),
  Object.freeze({
    id: 'codex',
    cliId: 'codex',
    label: 'Codex',
    rootSegments: Object.freeze(['.codex']),
    skillsSegments: Object.freeze(['.codex', 'skills']),
    instructionsSegments: Object.freeze(['.codex', 'AGENTS.md']),
    instructionsFormat: 'codex',
    hooksSegments: Object.freeze(['.codex', 'hooks.json']),
    memoryHooks: 'codex',
    scanLabel: 'codex',
    scanPriority: 3,
  }),
  Object.freeze({
    id: 'opencode',
    cliId: 'opencode',
    label: 'OpenCode',
    rootSegments: Object.freeze(['.config', 'opencode']),
    skillsSegments: Object.freeze(['.config', 'opencode', 'skills']),
    instructionsSegments: Object.freeze(['.config', 'opencode', 'AGENTS.md']),
    instructionsFormat: 'markdown',
    hooksSegments: null,
    memoryHooks: null,
    scanLabel: 'opencode',
    scanPriority: 6,
  }),
  Object.freeze({
    id: 'grok_build',
    cliId: 'grok-build',
    label: 'Grok Build',
    rootSegments: Object.freeze(['.grok']),
    skillsSegments: Object.freeze(['.grok', 'skills']),
    instructionsSegments: Object.freeze(['.grok', 'AGENTS.md']),
    instructionsFormat: 'markdown',
    hooksSegments: null,
    memoryHooks: null,
    scanLabel: 'grok-build',
    scanPriority: 7,
  }),
  Object.freeze({
    id: 'pi',
    cliId: 'pi',
    label: 'Pi',
    rootSegments: Object.freeze(['.pi', 'agent']),
    skillsSegments: Object.freeze(['.pi', 'agent', 'skills']),
    instructionsSegments: Object.freeze(['.pi', 'agent', 'AGENTS.md']),
    instructionsFormat: 'markdown',
    hooksSegments: null,
    memoryHooks: null,
    scanLabel: 'pi',
    scanPriority: 8,
  }),
  Object.freeze({
    id: 'fx',
    cliId: 'fx',
    label: 'fx',
    rootSegments: Object.freeze(['.fx']),
    skillsSegments: Object.freeze(['.agents', 'skills']),
    instructionsSegments: Object.freeze(['.fx', 'AGENTS.md']),
    instructionsFormat: 'markdown',
    settingsSegments: Object.freeze(['.fx', 'settings.json']),
    hooksSegments: null,
    memoryHooks: null,
    scanLabel: 'agents',
    scanPriority: 2,
  }),
  Object.freeze({
    id: 'cursor',
    cliId: 'cursor',
    label: 'Cursor',
    rootSegments: Object.freeze(['.cursor']),
    skillsSegments: Object.freeze(['.cursor', 'skills']),
    instructionsSegments: Object.freeze(['.cursor', 'rules', 'notis.mdc']),
    instructionsFormat: 'cursor_mdc',
    hooksSegments: null,
    memoryHooks: null,
    scanLabel: 'cursor',
    scanPriority: 4,
  }),
  Object.freeze({
    id: 'muse',
    cliId: 'muse',
    label: 'Muse Code',
    rootSegments: Object.freeze(['.config', 'muse']),
    skillsSegments: Object.freeze(['.config', 'muse', 'skills']),
    instructionsSegments: Object.freeze(['.config', 'muse', 'AGENTS.md']),
    instructionsFormat: 'markdown',
    hooksSegments: null,
    memoryHooks: null,
    scanLabel: 'muse',
    scanPriority: 9,
  }),
  Object.freeze({
    id: 'antigravity',
    cliId: 'antigravity',
    label: 'Antigravity',
    rootSegments: Object.freeze(['.gemini']),
    skillsSegments: Object.freeze(['.gemini', 'config', 'skills']),
    instructionsSegments: Object.freeze(['.gemini', 'GEMINI.md']),
    instructionsFormat: 'markdown',
    hooksSegments: null,
    memoryHooks: null,
    scanLabel: 'antigravity',
    scanPriority: 10,
  }),
  Object.freeze({
    id: 'kiro',
    cliId: 'kiro',
    label: 'Kiro',
    rootSegments: Object.freeze(['.kiro']),
    skillsSegments: Object.freeze(['.kiro', 'skills']),
    instructionsSegments: Object.freeze(['.kiro', 'steering', 'AGENTS.md']),
    instructionsFormat: 'markdown',
    hooksSegments: null,
    memoryHooks: null,
    scanLabel: 'kiro',
    scanPriority: 11,
  }),
]);

export const LOCAL_HARNESS_IDS = Object.freeze(LOCAL_HARNESSES.map((harness) => harness.id));
export const LOCAL_HARNESS_CLI_IDS = Object.freeze(LOCAL_HARNESSES.map((harness) => harness.cliId));
export const MEMORY_HOOK_CLI_IDS = Object.freeze(
  LOCAL_HARNESSES.filter((harness) => harness.memoryHooks !== null).map((harness) => harness.cliId),
);

export function localHarnessById(id) {
  return LOCAL_HARNESSES.find((harness) => harness.id === id) || null;
}

export function localHarnessByCliId(cliId) {
  return LOCAL_HARNESSES.find((harness) => harness.cliId === cliId || harness.id === cliId) || null;
}

/**
 * Extra skills directories that Google's CLI/ACP surfaces read in addition to
 * the canonical `~/.gemini/config/skills`:
 * - `~/.gemini/skills` (Google Gemini CLI & Antigravity CLI)
 * - `~/.t3/userdata/providers/antigravity/<profile>/config/skills` for any
 *   existing T3 Code Antigravity provider profile whose `config/` folder exists
 *   (T3 Code sets GEMINI_HOME to that profile folder while symlinking GEMINI.md).
 */
export function extraAntigravitySkillDirs(home = homedir()) {
  const dirs = [join(home, '.gemini', 'skills')];
  const t3Root = join(home, '.t3', 'userdata', 'providers', 'antigravity');
  if (existsSync(t3Root)) {
    try {
      for (const entry of readdirSync(t3Root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const configDir = join(t3Root, entry.name, 'config');
        if (existsSync(configDir)) {
          dirs.push(join(configDir, 'skills'));
        }
      }
    } catch {
      // Unreadable provider root must never block canonical skill sync.
    }
  }
  return dirs;
}

/** Primary local skills folder for every supported harness under `home`. */
export function localHarnessSkillDirs(home = homedir()) {
  return Object.fromEntries(
    LOCAL_HARNESSES.map((harness) => [harness.id, join(home, ...harness.skillsSegments)]),
  );
}

/** All local skills folders (primary + Antigravity mirror dirs) under `home`. */
export function allLocalHarnessSkillDirs(home = homedir()) {
  return [
    ...new Set([
      ...LOCAL_HARNESSES.map((harness) => join(home, ...harness.skillsSegments)),
      ...extraAntigravitySkillDirs(home),
    ]),
  ];
}
