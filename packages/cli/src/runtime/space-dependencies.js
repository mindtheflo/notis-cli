/**
 * A Space workspace builds with its own packages (TypeScript, Vite, Tailwind, React, the SDK). A folder that
 * has never been installed (a copy, a fresh clone, a scaffold) gets them on its first `notis spaces build`:
 * `npm ci` from its lock file, `--prefer-offline` so every package this machine has already downloaded for
 * another Space comes from npm's shared cache instead of the network. A workspace that is already installed
 * is never touched.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { usageError } from './errors.js';
import { npmFailureReason } from './app-platform.js';

const INSTALL_TIMEOUT_MS = 10 * 60_000;
// --include=dev: a build needs the devDependencies (TypeScript, Vite, Tailwind) even under NODE_ENV=production or omit=dev.
const INSTALL_FLAGS = Object.freeze(['--include=dev', '--prefer-offline', '--no-audit', '--no-fund']);
const DEPS_CACHE_VERSION = 1;
const DEPS_CACHE_MAX_ENTRIES = 4;
const DEPS_STAGE_STALE_MS = 15 * 60_000;
const CUSTOM_INSTALL_SCRIPTS = Object.freeze(['preinstall', 'install', 'postinstall', 'prepare']);
const VALID_NPM_PKG_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const DEP_SECTIONS = Object.freeze(['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides', 'bundledDependencies', 'bundleDependencies']);

/**
 * True when the package a build loads first resolves from this workspace, the way the build resolves it:
 * from its own node_modules or an ancestor's (an npm workspace member installed at the root).
 */
export function spaceDependenciesInstalled(projectDir) {
  const require = createRequire(join(projectDir, 'package.json'));
  try { require.resolve('typescript/package.json'); return true; } catch { return false; }
}

function runNpm(args, projectDir) {
  // A verbose npm config can print more than spawnSync's 1 MB default before it finishes.
  return spawnSync('npm', args, { cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
    timeout: INSTALL_TIMEOUT_MS, shell: process.platform === 'win32' });
}

function depsCacheRoot() {
  const base = process.env.NOTIS_SPACE_DEPS_CACHE_DIR
    || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'notis', 'space-deps');
  return resolve(base);
}

function isSafeCacheRoot(root) {
  const stat = lstatSync(root, { throwIfNoEntry: false });
  if (!stat) return true;
  if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
  if (process.platform !== 'win32' && typeof process.getuid === 'function') {
    if (stat.uid !== process.getuid()) return false;
    if ((stat.mode & 0o022) !== 0) return false;
  }
  return true;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function normalizedSection(obj, section) {
  const val = obj?.[section];
  if (!val || (typeof val === 'object' && !Array.isArray(val) && Object.keys(val).length === 0)
    || (Array.isArray(val) && val.length === 0)) {
    return null;
  }
  return val;
}

function hasLocalOrLinkSpec(value) {
  if (typeof value === 'string') return /^(?:file|link|workspace):/i.test(value.trim());
  if (Array.isArray(value)) return value.some(hasLocalOrLinkSpec);
  if (value && typeof value === 'object') return Object.values(value).some(hasLocalOrLinkSpec);
  return false;
}

/**
 * Collect local `file:` directory dependencies declared in package.json (e.g. `@notis/sdk -> file:packages/sdk`).
 * Strictly validates package names, target containment inside `projectDir`, and absence of custom install
 * scripts in both the root package and local `file:` packages; bypasses cache for workspaces, `.tgz` file
 * specs, `link:`/`workspace:` specs, or local specs in `overrides`/`peerDependencies`.
 */
function readProjectCacheMeta(projectDir) {
  let pkg;
  try { pkg = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8')); }
  catch { return null; }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg) || pkg.workspaces) return null;
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  if (CUSTOM_INSTALL_SCRIPTS.some((name) => typeof scripts[name] === 'string' && scripts[name].trim())) {
    return null; // Projects with custom lifecycle scripts always run npm directly.
  }
  if (hasLocalOrLinkSpec(pkg.overrides) || hasLocalOrLinkSpec(pkg.peerDependencies)) {
    return null; // Local or linked specs in overrides/peerDependencies bypass cache.
  }
  let projectReal;
  try { projectReal = realpathSync(projectDir); } catch { return null; }
  const links = {};
  const localPkgs = {};
  for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies]) {
    if (!deps || typeof deps !== 'object') continue;
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec !== 'string') continue;
      if (/^(?:link|workspace):/i.test(spec.trim())) return null;
      if (!/^file:/i.test(spec)) continue;
      if (!spec.startsWith('file:')) return null;
      if (!VALID_NPM_PKG_NAME.test(name)) return null;
      const rel = spec.slice('file:'.length).replace(/^\.\//, '').replace(/\/+$/, '');
      if (!rel || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0') || rel.split('/').includes('..') || rel.split('/').includes('.')) {
        return null;
      }
      const targetAbs = resolve(projectDir, rel);
      let targetReal;
      try {
        const st = statSync(targetAbs);
        if (!st.isDirectory()) return null; // `.tgz` tarballs or missing targets bypass cache.
        targetReal = realpathSync(targetAbs);
      } catch {
        return null;
      }
      if (!targetReal.startsWith(projectReal + sep)) return null;
      // Local `file:` packages carry no integrity hash in package-lock.json; inspect their package.json
      // to reject install scripts and local/link specs, and retain them for lockfile sync validation.
      let localPkg;
      try {
        localPkg = JSON.parse(readFileSync(join(targetReal, 'package.json'), 'utf8'));
        if (!localPkg || typeof localPkg !== 'object' || Array.isArray(localPkg)) return null;
        const localScripts = localPkg.scripts && typeof localPkg.scripts === 'object' ? localPkg.scripts : {};
        if (CUSTOM_INSTALL_SCRIPTS.some((s) => typeof localScripts[s] === 'string' && localScripts[s].trim())) {
          return null;
        }
        if (DEP_SECTIONS.some((section) => hasLocalOrLinkSpec(localPkg[section]))) {
          return null;
        }
      } catch {
        return null;
      }
      links[name] = rel;
      localPkgs[rel] = localPkg;
    }
  }
  return { pkg, fileLinks: links, localPkgs };
}

function lockCacheKey(lockPath, pkg, fileLinks, localPkgs = {}) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(lockPath, 'utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const packages = parsed.packages && typeof parsed.packages === 'object' && !Array.isArray(parsed.packages) ? parsed.packages : null;
  const rootEntry = packages ? packages[''] : null;
  if (!rootEntry || typeof rootEntry !== 'object' || Array.isArray(rootEntry)) return null;
  // Verify package.json and local file: package dependency declarations match package-lock.json
  // so any dependency drift misses the cache and triggers `npm ci` -> `npm install`.
  for (const section of DEP_SECTIONS) {
    if (canonicalJson(normalizedSection(pkg, section)) !== canonicalJson(normalizedSection(rootEntry, section))) {
      return null;
    }
  }
  for (const [rel, localPkg] of Object.entries(localPkgs)) {
    const relEntry = packages[rel];
    for (const section of DEP_SECTIONS) {
      if (canonicalJson(normalizedSection(localPkg, section)) !== canonicalJson(normalizedSection(relEntry, section))) {
        return null;
      }
    }
  }
  // Ensure every linked package in the lockfile is one of our validated top-level `fileLinks`,
  // no `node_modules/...` entry resolves via `file:`, and no nested `<dir>/node_modules/<dep>`
  // that `npm ci --include=dev` extracts outside root `node_modules/` is silently skipped.
  const fileTargets = new Set(Object.values(fileLinks));
  for (const [pkgPath, entry] of Object.entries(packages)) {
    if (!pkgPath || !entry || typeof entry !== 'object') continue;
    if (!pkgPath.startsWith('node_modules/') && pkgPath.includes('/node_modules/')) {
      const ownerPath = pkgPath.slice(0, pkgPath.indexOf('/node_modules/'));
      const ownerEntry = packages[ownerPath];
      const isOrphanedDevEntry = entry.dev === true
        && fileTargets.has(ownerPath)
        && ownerEntry && typeof ownerEntry === 'object' && !Array.isArray(ownerEntry)
        && !ownerEntry.dev
        && !normalizedSection(ownerEntry, 'devDependencies')
        && !normalizedSection(localPkgs[ownerPath], 'devDependencies');
      if (!isOrphanedDevEntry) return null;
    }
    if (entry.link === true) {
      if (!pkgPath.startsWith('node_modules/')) return null;
      const pkgName = pkgPath.slice('node_modules/'.length);
      if (pkgName.includes('/node_modules/') || !Object.hasOwn(fileLinks, pkgName)) return null;
      const resolvedTarget = typeof entry.resolved === 'string'
        ? entry.resolved.replace(/^\.\//, '').replace(/\/+$/, '')
        : '';
      if (resolvedTarget !== fileLinks[pkgName]) return null;
    } else if (pkgPath.startsWith('node_modules/') && typeof entry.resolved === 'string' && /^file:/i.test(entry.resolved)) {
      return null;
    }
  }
  // Every scaffolded Space has its own cosmetic project `name` in package-lock.json
  // (`lock.name` and `lock.packages[""].name`), while the installed `node_modules` tree
  // is identical. Strip only the root package's name so sibling Spaces share the cache.
  if (typeof parsed.name === 'string') parsed.name = '';
  if (typeof rootEntry.name === 'string') rootEntry.name = '';
  return createHash('sha256')
    .update(`v${DEPS_CACHE_VERSION}\0${process.platform}\0${process.arch}\0${process.versions.node}\0`)
    .update(canonicalJson(parsed))
    .digest('hex')
    .slice(0, 32);
}

function cloneTree(src, dst) {
  // Prefer copy-on-write clones (APFS `cp -cR` on macOS, `--reflink=auto` on Linux) so cloning
  // a Space's node_modules uses minimal extra disk blocks instead of re-extracting via npm ci.
  if (process.platform === 'darwin') {
    const res = spawnSync('cp', ['-cR', '--', src, dst], { stdio: 'ignore', timeout: 60_000 });
    if (res.status === 0) return;
    rmSync(dst, { recursive: true, force: true });
  } else if (process.platform === 'linux') {
    const res = spawnSync('cp', ['-a', '--reflink=auto', '--', src, dst], { stdio: 'ignore', timeout: 60_000 });
    if (res.status === 0) return;
    rmSync(dst, { recursive: true, force: true });
  }
  cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
}

function safePackageSlotPath(nodeModulesDir, pkgName) {
  if (!VALID_NPM_PKG_NAME.test(pkgName)) throw new Error(`Invalid package name: ${pkgName}`);
  const rootAbs = resolve(nodeModulesDir);
  const rootStat = lstatSync(rootAbs, { throwIfNoEntry: false });
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('node_modules root must be a real non-symlink directory');
  }
  const parts = pkgName.split('/');
  const slotPath = resolve(rootAbs, ...parts);
  if (!slotPath.startsWith(rootAbs + sep)) throw new Error(`Package path escapes node_modules: ${pkgName}`);
  if (parts.length === 2) {
    const scopeDir = resolve(rootAbs, parts[0]);
    const st = lstatSync(scopeDir, { throwIfNoEntry: false });
    if (st && st.isSymbolicLink()) throw new Error(`Scoped directory is a symlink: ${parts[0]}`);
  }
  return slotPath;
}

function linkLocalFileDeps(nodeModulesDir, projectDir, fileLinks) {
  for (const [pkgName, relTarget] of Object.entries(fileLinks)) {
    const linkPath = safePackageSlotPath(nodeModulesDir, pkgName);
    mkdirSync(dirname(linkPath), { recursive: true });
    rmSync(linkPath, { recursive: true, force: true });
    const targetAbs = join(projectDir, relTarget);
    const linkTarget = process.platform === 'win32'
      ? targetAbs
      : relative(dirname(linkPath), targetAbs);
    symlinkSync(linkTarget, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  }
}

function sweepStaleStages(dir, prefix) {
  const cutoff = Date.now() - DEPS_STAGE_STALE_MS;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix)) continue;
      const full = join(dir, name);
      try {
        const st = lstatSync(full);
        if (!st.isSymbolicLink() && st.mtimeMs < cutoff) rmSync(full, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}

function tryRestoreDepsCache(projectDir, cacheKey, fileLinks) {
  const root = depsCacheRoot();
  if (!isSafeCacheRoot(root)) return false;
  sweepStaleStages(projectDir, '.node_modules-cache-');
  const entryDir = join(root, cacheKey);
  const readyPath = join(entryDir, 'ready.json');
  const cachedModules = join(entryDir, 'node_modules');
  let entryStat;
  let readyStat;
  try {
    entryStat = lstatSync(entryDir, { throwIfNoEntry: false });
    if (!entryStat || entryStat.isSymbolicLink() || !entryStat.isDirectory()) return false;
    readyStat = lstatSync(readyPath, { throwIfNoEntry: false });
    if (!readyStat || readyStat.isSymbolicLink() || !readyStat.isFile()) return false;
    const ready = JSON.parse(readFileSync(readyPath, 'utf8'));
    if (ready?.version !== DEPS_CACHE_VERSION || ready?.key !== cacheKey
      || ready?.platform !== process.platform || ready?.arch !== process.arch
      || ready?.node !== process.versions.node) return false;
    const modStat = lstatSync(cachedModules, { throwIfNoEntry: false });
    if (!modStat || modStat.isSymbolicLink() || !modStat.isDirectory()) return false;
  } catch {
    return false;
  }
  const dest = join(projectDir, 'node_modules');
  const stage = join(projectDir, `.node_modules-cache-${randomUUID()}`);
  let renamed = false;
  try {
    if (existsSync(dest)) return spaceDependenciesInstalled(projectDir);
    cloneTree(cachedModules, stage);
    // Verify the cache entry was not evicted or replaced mid-clone (pruneDepsCache renames before unlink).
    const postEntry = lstatSync(entryDir, { throwIfNoEntry: false });
    const postReady = lstatSync(readyPath, { throwIfNoEntry: false });
    if (!postEntry || !postReady
      || postEntry.dev !== entryStat.dev || postEntry.ino !== entryStat.ino
      || postReady.dev !== readyStat.dev || postReady.ino !== readyStat.ino) {
      rmSync(stage, { recursive: true, force: true });
      return false;
    }
    linkLocalFileDeps(stage, projectDir, fileLinks);
    renameSync(stage, dest);
    renamed = true;
    try { const now = new Date(); utimesSync(entryDir, now, now); } catch {}
    if (!spaceDependenciesInstalled(projectDir)) {
      rmSync(dest, { recursive: true, force: true });
      return false;
    }
    return true;
  } catch {
    rmSync(stage, { recursive: true, force: true });
    if (renamed) {
      rmSync(dest, { recursive: true, force: true });
      return false;
    }
    return spaceDependenciesInstalled(projectDir);
  }
}

function pruneDepsCache(root) {
  sweepStaleStages(root, '.stage-');
  try {
    const entries = readdirSync(root)
      .filter((name) => /^[0-9a-f]{32}$/.test(name))
      .map((name) => {
        const full = join(root, name);
        try { return { full, mtimeMs: statSync(full).mtimeMs }; } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of entries.slice(DEPS_CACHE_MAX_ENTRIES)) {
      const tomb = join(root, `.stage-evict-${randomUUID()}`);
      try { renameSync(stale.full, tomb); } catch { continue; }
      rmSync(tomb, { recursive: true, force: true });
    }
  } catch {}
}

function populateDepsCache(projectDir, cacheKey, fileLinks) {
  const root = depsCacheRoot();
  if (!isSafeCacheRoot(root)) return;
  const srcModules = join(projectDir, 'node_modules');
  const srcStat = lstatSync(srcModules, { throwIfNoEntry: false });
  if (!srcStat || srcStat.isSymbolicLink() || !srcStat.isDirectory()) return;
  // Never cache if npm extracted nested node_modules inside a local `file:` package directory.
  for (const relTarget of Object.values(fileLinks)) {
    if (existsSync(join(projectDir, relTarget, 'node_modules'))) return;
  }
  const entryDir = join(root, cacheKey);
  if (existsSync(join(entryDir, 'ready.json'))) return;
  const stage = join(root, `.stage-${cacheKey}-${randomUUID()}`);
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    if (!isSafeCacheRoot(root)) return;
    mkdirSync(stage, { recursive: true, mode: 0o700 });
    const stagedModules = join(stage, 'node_modules');
    cloneTree(srcModules, stagedModules);
    // Strip project-local `file:` links so cached entries never point back into a transient Space folder.
    for (const pkgName of Object.keys(fileLinks)) {
      rmSync(safePackageSlotPath(stagedModules, pkgName), { recursive: true, force: true });
    }
    writeFileSync(join(stage, 'ready.json'), JSON.stringify({
      version: DEPS_CACHE_VERSION,
      key: cacheKey,
      platform: process.platform,
      arch: process.arch,
      node: process.versions.node,
    }));
    try {
      renameSync(stage, entryDir);
    } catch {
      rmSync(stage, { recursive: true, force: true });
    }
    pruneDepsCache(root);
  } catch {
    rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * Install this workspace's packages when it has none yet. Returns what it did, for the build answer:
 * `null` when nothing was needed, else `{ command, seconds }`.
 */
export function ensureSpaceDependencies(projectDir, { log = () => {}, run = runNpm } = {}) {
  projectDir = resolve(projectDir);
  if (!existsSync(join(projectDir, 'package.json')) || spaceDependenciesInstalled(projectDir)) return null;
  const lockPath = join(projectDir, 'package-lock.json');
  const locked = existsSync(lockPath);
  const useCache = run === runNpm && locked && process.env.NOTIS_NO_DEPS_CACHE !== '1';
  const cacheMeta = useCache ? readProjectCacheMeta(projectDir) : null;
  const cacheKey = cacheMeta ? lockCacheKey(lockPath, cacheMeta.pkg, cacheMeta.fileLinks, cacheMeta.localPkgs) : null;
  if (cacheKey) {
    const started = Date.now();
    if (tryRestoreDepsCache(projectDir, cacheKey, cacheMeta.fileLinks)) {
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      log(`Restored this Space's packages from local lockfile cache in ${seconds} s.`);
      return { command: 'cache restore', seconds };
    }
  }
  let args = [locked ? 'ci' : 'install', ...INSTALL_FLAGS];
  let command = `npm ${args.join(' ')}`;
  log(`This Space folder has no installed packages yet: running ${command} once (packages this machine already has come from npm's cache).`);
  const started = Date.now();
  let result = run(args, projectDir);
  let fellBackToInstall = false;
  if (locked && result.status !== 0 && !result.error && /in sync/i.test(`${result.stderr || ''}\n${result.stdout || ''}`)) {
    // package.json gained a package its lock file does not hold yet: npm install records it instead of refusing.
    args = ['install', ...INSTALL_FLAGS];
    command = `npm ${args.join(' ')}`;
    fellBackToInstall = true;
    log(`package-lock.json does not match package.json yet: running ${command} instead.`);
    result = run(args, projectDir);
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  if (result.error || result.status !== 0) {
    const reason = result.error?.code === 'ETIMEDOUT' ? 'it did not finish within 10 minutes'
      : result.error?.code === 'ENOENT' ? 'npm is not installed on this machine'
        : npmFailureReason(`${result.stderr || ''}\n${result.stdout || ''}`) || `npm exited with code ${result.status}`;
    throw usageError(`Installing this Space's packages failed (${command}: ${reason}). Nothing was built. `
      + `Fix that, or run ${command} in ${projectDir} yourself, then build again.`);
  }
  if (!spaceDependenciesInstalled(projectDir)) {
    throw usageError(`${command} finished but TypeScript is still missing from this Space's packages. Add typescript to its devDependencies, then build again.`);
  }
  if (cacheKey && cacheMeta && !fellBackToInstall) {
    populateDepsCache(projectDir, cacheKey, cacheMeta.fileLinks);
  }
  log(`Installed this Space's packages in ${seconds} s.`);
  return { command, seconds };
}
