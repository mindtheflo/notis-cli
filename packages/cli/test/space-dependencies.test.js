import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ensureSpaceDependencies, spaceDependenciesInstalled } from '../src/runtime/space-dependencies.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const TYPESCRIPT = join(repo, 'packages/sdk/node_modules/typescript');

function workspace({ lock = true, installed = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'notis-space-deps-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'space-deps-fixture', private: true, devDependencies: { typescript: '*' } }));
  if (lock) writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ name: 'space-deps-fixture', lockfileVersion: 3, packages: {} }));
  if (installed) install(root);
  return root;
}

/** What a successful npm run leaves behind: this workspace's TypeScript. */
function install(root) {
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  symlinkSync(TYPESCRIPT, join(root, 'node_modules/typescript'), 'dir');
}

function recorder(outcomes) {
  const calls = [];
  const run = (args, cwd) => {
    calls.push(args.join(' '));
    const outcome = outcomes.shift() || { status: 0 };
    if (outcome.status === 0 && !outcome.error && !outcome.leaveEmpty) install(cwd);
    return { stdout: '', stderr: '', ...outcome };
  };
  return { calls, run };
}

test('a Space folder that already has its packages is never reinstalled', () => {
  const root = workspace({ installed: true });
  try {
    const { calls, run } = recorder([]);
    assert.equal(spaceDependenciesInstalled(root), true);
    assert.equal(ensureSpaceDependencies(root, { run }), null);
    assert.deepEqual(calls, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the first build of a folder with no packages installs them once from its lock file, preferring npm\'s cache', () => {
  const root = workspace();
  try {
    const { calls, run } = recorder([{ status: 0 }]);
    const lines = [];
    assert.equal(spaceDependenciesInstalled(root), false);
    const installed = ensureSpaceDependencies(root, { run, log: line => lines.push(line) });
    assert.deepEqual(calls, ['ci --include=dev --prefer-offline --no-audit --no-fund']);
    assert.equal(installed.command, 'npm ci --include=dev --prefer-offline --no-audit --no-fund');
    assert.equal(typeof installed.seconds, 'number');
    assert.match(lines[0], /no installed packages yet: running npm ci --include=dev --prefer-offline --no-audit --no-fund once/);
    assert.match(lines.at(-1), /^Installed this Space's packages in /);
    assert.equal(spaceDependenciesInstalled(root), true);
    assert.equal(ensureSpaceDependencies(root, { run }), null, 'the next build installs nothing');
    assert.equal(calls.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a folder without a lock file, or whose lock is behind package.json, installs with npm install', () => {
  const unlocked = workspace({ lock: false });
  const behind = workspace();
  try {
    const first = recorder([{ status: 0 }]);
    assert.equal(ensureSpaceDependencies(unlocked, { run: first.run }).command, 'npm install --include=dev --prefer-offline --no-audit --no-fund');
    assert.deepEqual(first.calls, ['install --include=dev --prefer-offline --no-audit --no-fund']);

    const second = recorder([{ status: 1, stderr: 'npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.' },
      { status: 0 }]);
    const lines = [];
    assert.equal(ensureSpaceDependencies(behind, { run: second.run, log: line => lines.push(line) }).command,
      'npm install --include=dev --prefer-offline --no-audit --no-fund');
    assert.deepEqual(second.calls, ['ci --include=dev --prefer-offline --no-audit --no-fund', 'install --include=dev --prefer-offline --no-audit --no-fund']);
    assert.ok(lines.some(line => /does not match package.json yet: running npm install/.test(line)));
  } finally {
    rmSync(unlocked, { recursive: true, force: true });
    rmSync(behind, { recursive: true, force: true });
  }
});

test('a failed install names npm\'s reason, says nothing was built and what to run', () => {
  const failures = [
    [{ status: 1, stderr: 'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/@notis%2fmissing' }, /404 Not Found/],
    [{ status: null, error: Object.assign(new Error('spawnSync npm ETIMEDOUT'), { code: 'ETIMEDOUT' }) }, /did not finish within 10 minutes/],
    [{ status: null, error: Object.assign(new Error('spawnSync npm ENOENT'), { code: 'ENOENT' }) }, /npm is not installed on this machine/],
  ];
  for (const [outcome, reason] of failures) {
    const root = workspace();
    try {
      const { run } = recorder([outcome]);
      assert.throws(() => ensureSpaceDependencies(root, { run }), error => {
        assert.equal(error.code, 'usage_error');
        assert.match(error.message, /^Installing this Space's packages failed \(npm ci --include=dev --prefer-offline --no-audit --no-fund: /);
        assert.match(error.message, reason);
        assert.match(error.message, /Nothing was built\. .*run npm ci --include=dev --prefer-offline --no-audit --no-fund in .* yourself, then build again\./);
        return true;
      });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('an install that leaves TypeScript out says what to add instead of failing later', () => {
  const root = workspace();
  try {
    const { run } = recorder([{ status: 0, leaveEmpty: true }]);
    assert.throws(() => ensureSpaceDependencies(root, { run }), /TypeScript is still missing.*Add typescript to its devDependencies/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a folder with no package.json is left to the build to explain', () => {
  const root = mkdtempSync(join(tmpdir(), 'notis-space-deps-'));
  try {
    const { calls, run } = recorder([]);
    assert.equal(ensureSpaceDependencies(root, { run }), null);
    assert.deepEqual(calls, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a Space folder inside an npm workspace installed at its root is already installed', () => {
  const root = workspace({ installed: true });
  try {
    const member = join(root, 'spaces-member');
    mkdirSync(member);
    writeFileSync(join(member, 'package.json'), JSON.stringify({ name: 'member', private: true }));
    const { calls, run } = recorder([]);
    assert.equal(spaceDependenciesInstalled(member), true);
    assert.equal(ensureSpaceDependencies(member, { run }), null);
    assert.deepEqual(calls, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lockfile-keyed deps cache restores onto a second Space folder and relinks local file: dependencies (PRF-212)', async t => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'notis-deps-cache-test-'));
  const first = mkdtempSync(join(tmpdir(), 'notis-space-cache-1-'));
  const second = mkdtempSync(join(tmpdir(), 'notis-space-cache-2-'));
  const prevCache = process.env.NOTIS_SPACE_DEPS_CACHE_DIR;
  const prevNoCache = process.env.NOTIS_NO_DEPS_CACHE;
  process.env.NOTIS_SPACE_DEPS_CACHE_DIR = cacheDir;
  delete process.env.NOTIS_NO_DEPS_CACHE;
  try {
    const pkg = {
      name: 'cached-space',
      private: true,
      dependencies: { '@notis/sdk': 'file:packages/sdk' },
      devDependencies: { typescript: '*' },
    };
    const lockFor = (spaceName, extraPackages = {}) => ({
      name: spaceName,
      lockfileVersion: 3,
      packages: {
        '': { name: spaceName, dependencies: pkg.dependencies, devDependencies: pkg.devDependencies },
        ...extraPackages,
      },
    });
    for (const [dir, marker, spaceName] of [[first, 'FIRST_SDK', 'space-alpha'], [second, 'SECOND_SDK', 'space-beta']]) {
      mkdirSync(join(dir, 'packages/sdk'), { recursive: true });
      writeFileSync(join(dir, 'packages/sdk/package.json'), JSON.stringify({ name: '@notis/sdk', version: '0.0.1', marker }));
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, name: spaceName }));
      writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(lockFor(spaceName)));
    }
    // Test real spawnSync-backed cache using a shim PATH `npm`.
    const binDir = mkdtempSync(join(tmpdir(), 'notis-fake-npm-'));
    const npmCounter = join(binDir, 'count');
    writeFileSync(npmCounter, '0');
    const fakeNpm = join(binDir, 'npm');
    writeFileSync(fakeNpm, `#!/bin/sh
echo $(( $(cat "${npmCounter}") + 1 )) > "${npmCounter}"
mkdir -p node_modules/@notis
ln -s "${TYPESCRIPT}" node_modules/typescript
ln -s "$PWD/packages/sdk" node_modules/@notis/sdk
exit 0
`, { mode: 0o755 });
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath || ''}`;
    try {
      const r1 = ensureSpaceDependencies(first);
      assert.match(r1.command, /^npm ci /);
      assert.equal(readFileSync(npmCounter, 'utf8').trim(), '1');
      assert.equal(JSON.parse(readFileSync(join(first, 'node_modules/@notis/sdk/package.json'), 'utf8')).marker, 'FIRST_SDK');

      // Second fresh folder with identical package-lock.json restores from cache with 0 npm invocations
      // and relinks @notis/sdk to second/packages/sdk (never pointing at first!).
      const r2 = ensureSpaceDependencies(second);
      assert.equal(r2.command, 'cache restore');
      assert.equal(readFileSync(npmCounter, 'utf8').trim(), '1', 'second Space must restore from cache without running npm');
      assert.equal(lstatSync(join(second, 'node_modules/@notis/sdk')).isSymbolicLink(), true);
      assert.equal(realpathSync(join(second, 'node_modules/@notis/sdk')), realpathSync(join(second, 'packages/sdk')));
      assert.equal(JSON.parse(readFileSync(join(second, 'node_modules/@notis/sdk/package.json'), 'utf8')).marker, 'SECOND_SDK');
      assert.equal(spaceDependenciesInstalled(second), true);

      // NOTIS_NO_DEPS_CACHE=1 and custom install scripts bypass the cache even with matching in-sync lockfiles.
      const third = mkdtempSync(join(tmpdir(), 'notis-space-cache-3-'));
      const fourth = mkdtempSync(join(tmpdir(), 'notis-space-cache-4-'));
      try {
        for (const [dir, extraScripts, spaceName] of [[third, {}, 'space-gamma'], [fourth, { postinstall: 'echo custom' }, 'space-delta']]) {
          mkdirSync(join(dir, 'packages/sdk'), { recursive: true });
          writeFileSync(join(dir, 'packages/sdk/package.json'), JSON.stringify({ name: '@notis/sdk', version: '0.0.1' }));
          writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, name: spaceName, scripts: extraScripts }));
          writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(lockFor(spaceName)));
        }
        process.env.NOTIS_NO_DEPS_CACHE = '1';
        assert.match(ensureSpaceDependencies(third).command, /^npm ci /);
        assert.equal(readFileSync(npmCounter, 'utf8').trim(), '2');
        delete process.env.NOTIS_NO_DEPS_CACHE;
        assert.match(ensureSpaceDependencies(fourth).command, /^npm ci /);
        assert.equal(readFileSync(npmCounter, 'utf8').trim(), '3');

        // Security & correctness bypasses: traversal pkgName, out-of-sync package.json, .tgz file dep,
        // local file: package with postinstall, overrides file:, and non-dev nested packages/sdk/node_modules/*.
        const victim = mkdtempSync(join(tmpdir(), 'notis-victim-dir-'));
        const markerFile = join(victim, 'keep.txt');
        writeFileSync(markerFile, 'safe');
        const extraDirs = Array.from({ length: 8 }, (_, i) => mkdtempSync(join(tmpdir(), `notis-space-cache-edge-${i}-`)));
        const [traversalDir, driftDir, tgzDir, localScriptDir, overrideDir, nestedModDir, localDriftDir, devNestedDir] = extraDirs;
        try {
          mkdirSync(join(traversalDir, 'packages/sdk'), { recursive: true });
          writeFileSync(join(traversalDir, 'packages/sdk/package.json'), JSON.stringify({ name: '@notis/sdk', version: '0.0.1' }));
          writeFileSync(join(traversalDir, 'package.json'), JSON.stringify({
            ...pkg,
            dependencies: { ...pkg.dependencies, '../../../../../../tmp/notis-escape': 'file:packages/sdk' },
          }));
          writeFileSync(join(traversalDir, 'package-lock.json'), JSON.stringify(lockFor('trav')));
          assert.match(ensureSpaceDependencies(traversalDir).command, /^npm ci /, 'invalid pkgName must bypass cache');
          assert.equal(readFileSync(markerFile, 'utf8'), 'safe');

          mkdirSync(join(driftDir, 'packages/sdk'), { recursive: true });
          writeFileSync(join(driftDir, 'packages/sdk/package.json'), JSON.stringify({ name: '@notis/sdk', version: '0.0.1' }));
          writeFileSync(join(driftDir, 'package.json'), JSON.stringify({
            ...pkg,
            dependencies: { ...pkg.dependencies, recharts: '^2.0.0' },
          }));
          writeFileSync(join(driftDir, 'package-lock.json'), JSON.stringify(lockFor('drift')));
          assert.match(ensureSpaceDependencies(driftDir).command, /^npm ci /, 'out-of-sync package.json must bypass cache');

          mkdirSync(join(tgzDir, 'packages/sdk'), { recursive: true });
          writeFileSync(join(tgzDir, 'packages/sdk/package.json'), JSON.stringify({ name: '@notis/sdk', version: '0.0.1' }));
          writeFileSync(join(tgzDir, 'local.tgz'), 'not-a-dir');
          const tgzDeps = { ...pkg.dependencies, 'local-tar': 'file:local.tgz' };
          writeFileSync(join(tgzDir, 'package.json'), JSON.stringify({ ...pkg, name: 'tgz', dependencies: tgzDeps }));
          writeFileSync(join(tgzDir, 'package-lock.json'), JSON.stringify({
            name: 'tgz', lockfileVersion: 3, packages: { '': { name: 'tgz', dependencies: tgzDeps, devDependencies: pkg.devDependencies } },
          }));
          assert.match(ensureSpaceDependencies(tgzDir).command, /^npm ci /, '.tgz file: dependency must bypass cache');

          mkdirSync(join(localScriptDir, 'packages/sdk'), { recursive: true });
          writeFileSync(join(localScriptDir, 'packages/sdk/package.json'), JSON.stringify({
            name: '@notis/sdk', version: '0.0.1', scripts: { postinstall: 'echo local-hook' },
          }));
          writeFileSync(join(localScriptDir, 'package.json'), JSON.stringify({ ...pkg, name: 'local-script' }));
          writeFileSync(join(localScriptDir, 'package-lock.json'), JSON.stringify(lockFor('local-script')));
          assert.match(ensureSpaceDependencies(localScriptDir).command, /^npm ci /, 'local file: package with install script must bypass cache');

          mkdirSync(join(overrideDir, 'packages/sdk'), { recursive: true });
          writeFileSync(join(overrideDir, 'packages/sdk/package.json'), JSON.stringify({ name: '@notis/sdk', version: '0.0.1' }));
          writeFileSync(join(overrideDir, 'package.json'), JSON.stringify({
            ...pkg, name: 'override-file', overrides: { '@notis/sdk': 'file:packages/sdk' },
          }));
          writeFileSync(join(overrideDir, 'package-lock.json'), JSON.stringify(lockFor('override-file')));
          assert.match(ensureSpaceDependencies(overrideDir).command, /^npm ci /, 'overrides with file: must bypass cache');

          mkdirSync(join(nestedModDir, 'packages/sdk'), { recursive: true });
          writeFileSync(join(nestedModDir, 'packages/sdk/package.json'), JSON.stringify({ name: '@notis/sdk', version: '0.0.1' }));
          writeFileSync(join(nestedModDir, 'package.json'), JSON.stringify({ ...pkg, name: 'nested-mod' }));
          writeFileSync(join(nestedModDir, 'package-lock.json'), JSON.stringify(lockFor('nested-mod', {
            'packages/sdk/node_modules/foo': { version: '1.0.0' },
          })));
          assert.match(ensureSpaceDependencies(nestedModDir).command, /^npm ci /, 'nested node_modules under local file: package must bypass cache');

          // Local file: package dependency drift vs package-lock.json must bypass cache.
          mkdirSync(join(localDriftDir, 'packages/sdk'), { recursive: true });
          writeFileSync(join(localDriftDir, 'packages/sdk/package.json'), JSON.stringify({
            name: '@notis/sdk', version: '0.0.1', dependencies: { zod: '^3.0.0' },
          }));
          writeFileSync(join(localDriftDir, 'package.json'), JSON.stringify({ ...pkg, name: 'local-drift' }));
          writeFileSync(join(localDriftDir, 'package-lock.json'), JSON.stringify(lockFor('local-drift')));
          assert.match(ensureSpaceDependencies(localDriftDir).command, /^npm ci /, 'local file: package dep drift must bypass cache');

          // Dev-flagged nested node_modules owned by a dev local file: package must bypass cache too.
          mkdirSync(join(devNestedDir, 'packages/sdk'), { recursive: true });
          writeFileSync(join(devNestedDir, 'packages/sdk/package.json'), JSON.stringify({ name: '@notis/sdk', version: '0.0.1' }));
          writeFileSync(join(devNestedDir, 'package.json'), JSON.stringify({ ...pkg, name: 'dev-nested' }));
          writeFileSync(join(devNestedDir, 'package-lock.json'), JSON.stringify(lockFor('dev-nested', {
            'packages/sdk': { name: '@notis/sdk', version: '0.0.1', dev: true },
            'packages/sdk/node_modules/dep-a': { version: '2.0.0', dev: true },
          })));
          assert.match(ensureSpaceDependencies(devNestedDir).command, /^npm ci /, 'dev local package nested node_modules must bypass cache');
        } finally {
          rmSync(victim, { recursive: true, force: true });
          for (const dir of extraDirs) rmSync(dir, { recursive: true, force: true });
        }
      } finally {
        rmSync(third, { recursive: true, force: true });
        rmSync(fourth, { recursive: true, force: true });
      }
    } finally {
      process.env.PATH = prevPath;
      rmSync(binDir, { recursive: true, force: true });
    }
  } finally {
    if (prevCache === undefined) delete process.env.NOTIS_SPACE_DEPS_CACHE_DIR;
    else process.env.NOTIS_SPACE_DEPS_CACHE_DIR = prevCache;
    if (prevNoCache === undefined) delete process.env.NOTIS_NO_DEPS_CACHE;
    else process.env.NOTIS_NO_DEPS_CACHE = prevNoCache;
    rmSync(cacheDir, { recursive: true, force: true });
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});
