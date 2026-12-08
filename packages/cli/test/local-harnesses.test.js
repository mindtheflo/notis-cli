import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  LOCAL_HARNESSES,
  LOCAL_HARNESS_IDS,
  allLocalHarnessSkillDirs,
  extraAntigravitySkillDirs,
} from '../src/runtime/local-harnesses.js';
import { detectedAgentIds, installAgentSetup } from '../src/runtime/agent-setup.js';
import { reconcileBaseSkills } from '../src/runtime/base-skills.js';
import {
  DEFAULT_AGENT_TARGETS,
  EXTERNAL_AGENT_IDS,
  removeAllSymlinksForSkill,
  syncSymlinks,
} from '../dist/skill-sync/index.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'notis-local-harnesses-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('local harnesses mirror server/lib/agent_runtime/coding-harnesses.json 1:1', () => {
  const routerHarnesses = JSON.parse(
    readFileSync(join(REPO_ROOT, 'server/lib/agent_runtime/coding-harnesses.json'), 'utf8'),
  );
  assert.deepEqual(LOCAL_HARNESS_IDS, routerHarnesses.map((entry) => entry.id));
  assert.deepEqual([...EXTERNAL_AGENT_IDS], routerHarnesses.map((entry) => entry.id));
  assert.deepEqual(Object.keys(DEFAULT_AGENT_TARGETS), ['notis', ...routerHarnesses.map((entry) => entry.id)]);
});

test('installAgentSetup installs managed Notis instructions across all 10 harnesses with harness-specific formats', (t) => {
  const home = tempHome(t);
  const results = installAgentSetup({ profileName: 'default', home, memoryHooks: false });
  assert.equal(results.length, LOCAL_HARNESSES.length);

  // Google CLI / Antigravity writes ~/.gemini/GEMINI.md
  const geminiMd = join(home, '.gemini', 'GEMINI.md');
  assert.ok(existsSync(geminiMd), 'Antigravity GEMINI.md created');
  assert.match(readFileSync(geminiMd, 'utf8'), /notis-cli:instructions:start/);

  // Cursor writes ~/.cursor/rules/notis.mdc with alwaysApply: true frontmatter
  const cursorRule = join(home, '.cursor', 'rules', 'notis.mdc');
  assert.ok(existsSync(cursorRule), 'Cursor rules/notis.mdc created');
  assert.match(readFileSync(cursorRule, 'utf8'), /^---\n[\s\S]*alwaysApply: true[\s\S]*---\n/);
  assert.match(readFileSync(cursorRule, 'utf8'), /notis-cli:instructions:start/);

  // Kiro writes ~/.kiro/steering/AGENTS.md
  assert.match(readFileSync(join(home, '.kiro', 'steering', 'AGENTS.md'), 'utf8'), /notis-cli:instructions:start/);

  // OpenCode, Grok Build, Pi, Muse, fx all receive AGENTS.md in their native config roots
  for (const rel of [
    ['.config', 'opencode', 'AGENTS.md'],
    ['.grok', 'AGENTS.md'],
    ['.pi', 'agent', 'AGENTS.md'],
    ['.config', 'muse', 'AGENTS.md'],
    ['.fx', 'AGENTS.md'],
  ]) {
    const file = join(home, ...rel);
    assert.ok(existsSync(file), `${rel.join('/')} created`);
    assert.match(readFileSync(file, 'utf8'), /notis-cli:instructions:start/);
  }

  // fx also registers ~/.notis/skills in skill_symlink_authorities
  const fxSettings = JSON.parse(readFileSync(join(home, '.fx', 'settings.json'), 'utf8'));
  assert.ok(fxSettings.skill_symlink_authorities.includes(join(home, '.notis', 'skills')));

  // Non-hook harnesses report memory_hook not_supported; second pass is byte-idempotent.
  const antigravity = results.find((entry) => entry.agent === 'antigravity');
  assert.equal(antigravity.memory_hook.status, 'not_supported');

  const second = installAgentSetup({ profileName: 'default', home, memoryHooks: false });
  assert.ok(second.every((entry) => entry.instructions.status === 'unchanged'));
  assert.equal(second.find((entry) => entry.agent === 'fx').skill_authority.status, 'unchanged');
});

test('detectedAgentIds recognizes genuine Antigravity, OpenCode, Kiro, Pi, fx, Cursor, Muse and ignores base-only roots', (t) => {
  const home = tempHome(t);
  const sourceRoot = join(home, '_base_src');
  for (const name of ['notis-spaces', 'notis-query', 'notis-cli', 'notis-work-in-comment']) {
    mkdirSync(join(sourceRoot, name), { recursive: true });
    writeFileSync(join(sourceRoot, name, 'SKILL.md'), `---\nname: ${name}\n---\nbody\n`);
  }
  reconcileBaseSkills({ home, sourceRoot, now: 1 });
  assert.deepEqual(detectedAgentIds(home), [], 'base-only vendor roots never look installed');

  writeFileSync(join(home, '.gemini', 'settings.json'), '{}\n');
  mkdirSync(join(home, '.kiro', 'settings'), { recursive: true });
  writeFileSync(join(home, '.kiro', 'settings', 'cli.json'), '{}\n');
  assert.deepEqual(detectedAgentIds(home), ['antigravity', 'kiro']);
});

test('Antigravity sync links ~/.gemini/config/skills, ~/.gemini/skills, and existing T3 Code Antigravity profiles', async (t) => {
  const home = tempHome(t);
  const t3ProfileSkills = join(home, '.t3', 'userdata', 'providers', 'antigravity', 'abc123', 'config', 'skills');
  mkdirSync(dirname(t3ProfileSkills), { recursive: true });

  const extra = extraAntigravitySkillDirs(home);
  assert.deepEqual(extra, [join(home, '.gemini', 'skills'), t3ProfileSkills]);
  assert.ok(allLocalHarnessSkillDirs(home).includes(t3ProfileSkills));

  const skillsDir = join(home, '.notis', 'skills', 'users', 'user-1', 'skills');
  const skillFolder = join(skillsDir, 'demo-skill');
  mkdirSync(skillFolder, { recursive: true });
  writeFileSync(join(skillFolder, 'SKILL.md'), '---\nname: demo-skill\n---\nhello\n');

  const cloudSkill = {
    id: 'skill-1',
    name: 'demo-skill',
    description: 'Demo',
    source: 'custom',
    status: 'active',
    skill_md: '---\nname: demo-skill\n---\nhello\n',
    agent_targets: { ...DEFAULT_AGENT_TARGETS },
  };
  const agentSkillDirs = {
    notis: skillsDir,
    antigravity: join(home, '.gemini', 'config', 'skills'),
  };

  const linked = await syncSymlinks([cloudSkill], skillsDir, {
    agentSkillDirs,
    legacyGlobalSkillsDir: join(home, '.agents', 'skills-legacy'),
    mirrorHome: home,
  });
  assert.equal(linked.linked, 1);

  for (const dir of [join(home, '.gemini', 'config', 'skills'), join(home, '.gemini', 'skills'), t3ProfileSkills]) {
    const linkPath = join(dir, 'demo-skill');
    assert.ok(lstatSync(linkPath).isSymbolicLink(), `expected symlink at ${linkPath}`);
    assert.equal(resolve(dir, readlinkSync(linkPath)), skillFolder);
  }

  // Disabling antigravity removes both the primary link and every Antigravity mirror.
  const disabled = await syncSymlinks(
    [{ ...cloudSkill, agent_targets: { ...DEFAULT_AGENT_TARGETS, antigravity: false } }],
    skillsDir,
    { agentSkillDirs, legacyGlobalSkillsDir: join(home, '.agents', 'skills-legacy'), mirrorHome: home },
  );
  assert.equal(disabled.removed, 1);
  for (const dir of [join(home, '.gemini', 'config', 'skills'), join(home, '.gemini', 'skills'), t3ProfileSkills]) {
    assert.equal(existsSync(join(dir, 'demo-skill')), false, `expected ${dir}/demo-skill removed`);
  }

  // Re-link and verify removeAllSymlinksForSkill removes mirrors too.
  await syncSymlinks([cloudSkill], skillsDir, {
    agentSkillDirs,
    legacyGlobalSkillsDir: join(home, '.agents', 'skills-legacy'),
    mirrorHome: home,
  });
  await removeAllSymlinksForSkill('demo-skill', skillsDir, {
    agentSkillDirs,
    legacyGlobalSkillsDir: join(home, '.agents', 'skills-legacy'),
    mirrorHome: home,
  });
  for (const dir of [join(home, '.gemini', 'config', 'skills'), join(home, '.gemini', 'skills'), t3ProfileSkills]) {
    assert.equal(existsSync(join(dir, 'demo-skill')), false);
  }
});

test('Antigravity mirror preserves unmanaged user symlinks in ~/.gemini/skills and falls back to native-<id>', async (t) => {
  const home = tempHome(t);
  const { symlinkSync } = await import('node:fs');
  const personalSkill = join(home, 'external-repo', 'demo-skill');
  mkdirSync(personalSkill, { recursive: true });
  writeFileSync(join(personalSkill, 'SKILL.md'), '---\nname: demo-skill\n---\npersonal\n');
  mkdirSync(join(home, '.gemini', 'skills'), { recursive: true });
  symlinkSync(personalSkill, join(home, '.gemini', 'skills', 'demo-skill'));

  const id = '11111111-1111-4111-8111-111111111111';
  const folder = `native-${id}`;
  const skillsDir = join(home, '.notis', 'skills', 'users', 'user-1', 'skills');
  mkdirSync(join(skillsDir, folder), { recursive: true });
  writeFileSync(join(skillsDir, folder, 'SKILL.md'), '---\nname: demo-skill\n---\nnotis\n');

  const cloudSkill = {
    id,
    name: folder,
    display_name: 'demo-skill',
    description: 'Demo',
    source: 'native',
    status: 'active',
    skill_md: '---\nname: demo-skill\n---\nnotis\n',
    agent_targets: { ...DEFAULT_AGENT_TARGETS },
  };
  const agentSkillDirs = {
    notis: skillsDir,
    antigravity: join(home, '.gemini', 'config', 'skills'),
  };

  await syncSymlinks([cloudSkill], skillsDir, {
    agentSkillDirs,
    legacyGlobalSkillsDir: join(home, '.agents', 'skills-legacy'),
    mirrorHome: home,
  });

  // Personal unmanaged symlink in ~/.gemini/skills is untouched, and the Notis skill falls back to native-<id> there.
  assert.equal(resolve(join(home, '.gemini', 'skills'), readlinkSync(join(home, '.gemini', 'skills', 'demo-skill'))), personalSkill);
  assert.equal(resolve(join(home, '.gemini', 'skills'), readlinkSync(join(home, '.gemini', 'skills', folder))), join(skillsDir, folder));
  // Meanwhile ~/.gemini/config/skills (unblocked) uses the readable name.
  assert.equal(resolve(join(home, '.gemini', 'config', 'skills'), readlinkSync(join(home, '.gemini', 'config', 'skills', 'demo-skill'))), join(skillsDir, folder));
});
