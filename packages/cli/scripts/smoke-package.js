#!/usr/bin/env node
// Pack the CLI exactly as it will be published, install the resulting tarball
// into a clean temp dir OUTSIDE the repo (no monorepo `server/` sibling -- the
// real end-user layout), and boot it. This is the last gate before `npm publish`
// and catches the failure modes that shipped 0.2.2 broken on npm `latest` for
// seven weeks:
//   - a runtime file missing from the tarball (config/ -> import-time ENOENT
//     boot crash on every command)
//   - a `--version` that no longer matches package.json (stale hardcoded string)
//   - anything that throws on a plain `notis --help` from a fresh install.
//   - missing runtime dependencies in the lazily loaded Space renderer.
//
// Run locally with `npm run smoke`; run in CI before publishing.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(cliRoot, 'package.json'), 'utf-8'));
const packageName = manifest.name;
const expectedVersion = manifest.version;

// npm flattens the scope for the tarball name: @notis_ai/cli -> notis_ai-cli.
const tarball = `${packageName.replace('@', '').replace('/', '-')}-${expectedVersion}.tgz`;
const tarballPath = join(cliRoot, tarball);

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf-8', ...opts });
}

// This gate exists to prove the tarball that is about to be published boots and
// reports its own version. An installed CLI normally hands its invocation to
// the channel the local profile is pinned to, which would silently validate a
// different build than the one being released.
function runPackagedCli(binPath, args, opts = {}) {
  return run(process.execPath, [binPath, ...args], {
    ...opts,
    env: { ...process.env, NOTIS_CLI_AUTO_CHANNEL: '0' },
  });
}

function fail(message) {
  process.stderr.write(`smoke-package: FAIL - ${message}\n`);
  process.exit(1);
}

// 1) Build, then pack with scripts disabled so the tarball is deterministic and
//    stdout stays clean (the build already ran). `npm pack` writes the tgz into
//    cliRoot.
run('npm', ['run', 'build'], { cwd: cliRoot, stdio: 'inherit' });
run('npm', ['pack', '--ignore-scripts', '--silent'], { cwd: cliRoot });
if (!existsSync(tarballPath)) {
  fail(`npm pack did not produce ${tarball}`);
}

const sandbox = mkdtempSync(join(tmpdir(), 'notis-cli-smoke-'));
try {
  // A configured TMPDIR may sit under another npm project. Give this directory
  // its own package boundary so npm cannot install into an ancestor instead.
  writeFileSync(join(sandbox, 'package.json'), JSON.stringify({ private: true }));

  // 2) Install the tarball in isolation (pulls commander etc. too).
  run('npm', ['install', '--engine-strict', '--no-audit', '--no-fund', '--silent', tarballPath], { cwd: sandbox });
  const installedRoot = join(sandbox, 'node_modules', ...packageName.split('/'));

  // 3) Runtime files that MUST ship (their absence caused the 0.2.2 boot crash).
  for (const rel of ['bin/notis.js', 'bin/check-runtime.js', 'config/notis_app_boundary_rules.json']) {
    if (!existsSync(join(installedRoot, rel))) {
      fail(`published package is missing ${rel} (add it to package.json "files")`);
    }
  }

  const binPath = join(installedRoot, 'bin', 'notis.js');

  // 4) `--version` must boot AND equal the manifest version (no hardcoded drift).
  const version = runPackagedCli(binPath, ['--version'], { cwd: sandbox }).trim();
  if (version !== expectedVersion) {
    fail(`--version printed "${version}" but package.json is "${expectedVersion}"`);
  }

  // 5) `--help` must boot without throwing. This imports the full command graph
  //    (incl. app-boundary-validator), so an import-time crash surfaces here.
  runPackagedCli(binPath, ['--help'], { cwd: sandbox });

  // 6) --help never loads the renderer. Resolve its imports from the installed
  //    tarball, without launching a browser or relying on a sibling checkout.
  const verifier = pathToFileURL(join(installedRoot, 'src/runtime/space-verification.js'));
  const { loadSpaceVerificationRenderer } = await import(verifier.href);
  const renderer = await loadSpaceVerificationRenderer();
  if (typeof renderer.renderView !== 'function' || typeof renderer.compileEmbed !== 'function') {
    fail('the installed CLI cannot render Spaces and embedded views');
  }

  process.stdout.write(`smoke-package: OK - installed and booted ${packageName}@${version} from a fresh tarball\n`);
} finally {
  rmSync(sandbox, { recursive: true, force: true });
  rmSync(tarballPath, { force: true });
}
