import { scaffoldSpaceCollection } from '../runtime/space-collection-scaffold.js';
import { appFilesDigest, clearSpaceScreenshots, loadAppConfig, pullAppSource, readSpaceStateFile, resolveProjectDir, saveSpacePendingScreenshots, saveSpaceScreenshots, saveSpaceVerification, spacePublicationIntent, syncSpaceSdk, writeSpaceStateFile } from '../runtime/app-platform.js';
import { buildSpaceArtifact, compileSpaceSqlReads, prepareSpaceRelease, requireSpaceIcon } from '../runtime/space-platform.js';
import { loadSpaceVerificationRenderer, verifySpaceRelease } from '../runtime/space-verification.js';
import { fixtureDigestOf } from '../runtime/space-fixture-broker.js';
import { loadSelectedSpace } from '../runtime/space-source.js';
import { refreshSpaceAuthoring } from '../runtime/space-database-structures.js';
import { RESOURCES_FILE, SKILLS_DIR, applyPublication, collectSkillFolders, computeSpaceSourceChanges, describeAppliedChanges,
  lockAfterPull, readResourceList, readSpaceLock, resourceEntries, skillFolderFiles, writeResourceList, writeSkillFolder, writeSpaceLock, isFolderAlias } from '../runtime/space-lock.js';
import { CliError, usageError } from '../runtime/errors.js';
import { CLOUD_COMPUTER_ROOT, canonicalCloudPath, isCloudComputerPath } from '../runtime/cloud-computer-root.js';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { httpRequest } from '../runtime/transport.js';
import { assertSourceRoot } from '../runtime/source-root.js';
import { parseJson } from './helpers.js';
import { unifiedDiffSummary, versionName } from './version-history.js';
import { createHash } from 'node:crypto';
import { viewRenderCommandSpec } from './views.js';

async function selected(ctx) {
  // build, verify, preview, deploy and inspect write or stage inside this folder.
  const directory = assertSourceRoot(resolveProjectDir(ctx.args.dir || '.'));
  if (ctx.options.space) return { directory, key: ctx.options.space };
  // A folder that holds one Space (a pulled Space always does) needs no --space.
  const workspace = await loadAppConfig(directory);
  const keys = workspace && typeof workspace.spaces === 'object' && workspace.spaces ? Object.keys(workspace.spaces) : [];
  if (keys.length === 1) return { directory, key: keys[0] };
  throw usageError(keys.length ? `Choose the Space with --space <key>: this workspace declares ${keys.join(', ')}.`
    : 'Choose the independent Space with --space <key>.');
}

/** --space-id, else the Space this folder was pulled from on the same API (its lock file). */
function destinationSpaceId(ctx, directory) {
  if (ctx.options.spaceId) return ctx.options.spaceId;
  const lock = readSpaceLock(directory);
  if (lock && lock.api_base === ctx.runtime.apiBase.replace(/\/$/, '')) return lock.space_id;
  throw usageError('Pass --space-id <id> for the existing Space.');
}

function requestId(ctx) {
  const value = ctx.options.requestId || ctx.globalOptions.idempotencyKey;
  if (!value || value.length > 200) throw usageError('Pass --request-id <stable-key>; keep it unchanged when retrying this intent.');
  return value;
}

function revision(ctx) {
  const value = Number(ctx.options.revision);
  if (!Number.isSafeInteger(value) || value < 1) throw usageError('Pass the published --revision <number> from spaces get.');
  return value;
}

function schemaRevision(ctx) {
  if (ctx.options.schemaRevision === undefined) return undefined;
  const value = Number(ctx.options.schemaRevision);
  if (!Number.isSafeInteger(value) || value < 0) throw usageError('Pass the exact --schema-revision <number> returned by the native schema or query.');
  return value;
}

function object(value, label) {
  const parsed = parseJson(value, label);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw usageError(`${label} must be a JSON object.`);
  return parsed;
}

// Checking, publishing, installing or updating a Store copy reads and copies the whole Space: often 20 to 40 s, more on
// a busy server, so these commands wait at least three minutes instead of the default 30 s.
const STORE_COPY_TIMEOUT_MS = 180_000;

async function remote(ctx, operation, { method = 'POST', body, query, minTimeoutMs = 0 } = {}) {
  const suffix = query ? `?${new URLSearchParams(Object.entries(query).filter(([, value]) => value != null))}` : '';
  const runtime = minTimeoutMs ? { ...ctx.runtime, timeoutMs: Math.max(ctx.runtime.timeoutMs || 0, minTimeoutMs) } : ctx.runtime;
  const result = await httpRequest({ runtime, method, path: `/portal_spaces/${operation}${suffix}`, body, spacesProtocol: true });
  return ctx.output.emitSuccess({ command: ctx.spec.command_path.join(' '), data: result.payload,
    humanSummary: JSON.stringify(result.payload, null, 2), meta: { mutating: method !== 'GET' && !body?.dry_run && ctx.spec.mutates !== false, request_id: result.requestId } });
}

/**
 * What changed since the pull in `skills/` and `resources.json` (R5). Without a
 * lock file the workspace was authored, not pulled: those files are ignored and
 * the caller is told so. `recorded` replaces the lock and list on disk with the
 * ones a deploy intent was first made from (its Skill folders are still read).
 */
function localSpaceChanges(directory, spaceId, manifest, recorded = null) {
  const lock = recorded ? recorded.lock : readSpaceLock(directory);
  const folders = collectSkillFolders(directory);
  const resources = recorded ? recorded.resources ?? null : readResourceList(directory);
  if (!lock) {
    const warnings = Object.keys(folders).length || resources
      ? [`${SKILLS_DIR}/ and ${RESOURCES_FILE} are deployed only from a pulled Space (notis spaces pull); this workspace has no .notis/space-lock.json, so they were ignored.`]
      : [];
    return { lock: null, folders, changes: null, summary: null, fingerprint: null, warnings };
  }
  if (lock.space_id !== spaceId) {
    throw usageError(`This workspace was pulled from Space ${lock.space_id}. Deploy it with --space-id ${lock.space_id}, or pull the other Space into another directory.`);
  }
  return { lock, resources, folders, ...computeSpaceSourceChanges({ lock, resources, folders, manifest }), warnings: [] };
}

/**
 * The local changes a deploy intent stands for. A publication this request ID
 * completed rewrote the lock and list (recordPublication), so the identical
 * command finds nothing left to deploy against them: an untouched workspace is
 * then checked against the lock and list the intent was first made from, and
 * replays the same release. Anything edited since is still a different intent.
 */
function intentChanges(directory, spaceId, manifest, local, intent) {
  if (!intent?.local_state || local.fingerprint !== null
      || (intent.local_changes_fingerprint ?? null) === local.fingerprint) return local;
  const original = localSpaceChanges(directory, spaceId, manifest, intent.local_state);
  return (original.fingerprint ?? null) === (intent.local_changes_fingerprint ?? null) ? original : local;
}

/** After a publication, the lock and list record the applied versions and the Space's current links. */
function recordPublication(directory, local, result) {
  if (!local?.lock || !result || result.published_revision === undefined) return;
  const updated = applyPublication({ lock: local.lock, folders: local.folders, result });
  writeSpaceLock(directory, updated.lock);
  if (updated.resources) writeResourceList(directory, updated.resources);
}

/** Reviewable: a page with viewer reads shows each signed-in viewer what they can open, with their own access. */
function describeViewerReads(capabilities) {
  const families = capabilities?.viewerReads;
  return Array.isArray(families) && families.length
    ? ` Viewer reads: this page lists the ${families.join(' and ')} each signed-in viewer can open, with that viewer's own access (never on a Site).`
    : '';
}

/** Reviewable: a page that uses the cloud computer runs on each viewer's own one, after that viewer allows it. */
function describeCloudComputer(capabilities) {
  const level = capabilities?.cloudComputer;
  if (level === 'shell') return " Cloud Computer: this page runs commands and writes files on each signed-in viewer's own Cloud Computer, once that viewer allows it (never on a Site).";
  if (level === 'read') return " Cloud Computer: this page reads whether each signed-in viewer's own Cloud Computer is running and signed in to GitHub, once that viewer allows it.";
  return '';
}

function describePendingChanges(summary) {
  if (!summary) return '';
  const parts = [];
  if (summary.skills.edited.length) parts.push(`Skills to update: ${summary.skills.edited.join(', ')}`);
  if (summary.skills.created.length) parts.push(`Skills to create: ${summary.skills.created.join(', ')}`);
  if (summary.links.added.length) parts.push(`Links to add: ${summary.links.added.join(', ')}`);
  if (summary.links.removed.length) parts.push(`Links to remove: ${summary.links.removed.join(', ')}`);
  return parts.length ? ` ${parts.join('. ')}.` : '';
}

const SKELETON_FILE = 'bundle/skeleton.json';

/**
 * Reviewable: where the screenshots of the loaded view are (each width in English and French, per fixture context),
 * and each one that had not finished loading its data.
 */
function describeScreenshots(render) {
  const renders = render?.renders || [];
  const paths = renders.filter(value => value.loaded && value.screenshot_path).map(value => value.screenshot_path);
  const parts = render?.contexts?.length ? [`Fixture contexts checked: ${render.contexts.join(', ')}.`] : [];
  if (paths.length) parts.push(`Screenshots after the data loaded: ${paths.join(', ')}.`);
  for (const value of renders.filter(item => item.loaded === false)) {
    const message = value.message;
    if (message) parts.push(value.screenshot_path ? `${message.replace(/\.$/, '')}; ${value.screenshot_path} shows what it showed then.` : message);
  }
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/** Reviewable: the measured loading skeleton, its warnings and where the loading screenshots are. */
function describeSkeleton(skeleton) {
  if (!skeleton) return '';
  const parts = [skeleton.status === 'captured' ? `Loading skeleton measured for ${skeleton.regions.join(', ')}${skeleton.audience === 'public' ? ', as the public sees the view' : ''}.`
    : skeleton.status === 'failed' ? 'The loading skeleton could not be measured; the view keeps its fallback skeleton.' : ''];
  const groups = groupFindings(skeleton.findings || []);
  if (groups.length) {
    const shown = groups.slice(0, 5).map(value => `${value.where ? `[${value.where}] ` : ''}${value.message}`);
    parts.push(`Loading state warnings (${groups.length}): ${shown.join(' ')}${groups.length > 5 ? ` And ${groups.length - 5} more in the diagnostic.` : ''}`);
  }
  const paths = (skeleton.pending_screenshots || []).map(value => value.path).filter(Boolean);
  if (paths.length) parts.push(`Loading screenshots: ${paths.join(', ')}.`);
  const text = parts.filter(Boolean).join(' ');
  return text ? ` ${text}` : '';
}

/**
 * One line per identical finding across widths and locales: `{ where: '390 and 1440, EN and FR, reader', message }`.
 * The reader's loading state and each fixture context stay apart.
 */
function groupFindings(findings) {
  const groups = new Map();
  for (const value of findings) {
    const id = JSON.stringify([value.check, value.message, value.region ?? null, value.state ?? null, value.context ?? null]);
    const group = groups.get(id) || { widths: new Set(), locales: new Set(), state: value.state, context: value.context, message: value.message };
    if (value.width) group.widths.add(value.width);
    if (value.locale) group.locales.add(value.locale);
    groups.set(id, group);
  }
  const and = values => values.join(' and ');
  return [...groups.values()].map(group => ({ message: group.message, where: [and([...group.widths].sort((a, b) => a - b)),
    and([...group.locales].sort().map(value => value.toUpperCase())), group.context ? `context ${group.context}` : '', group.state || '']
    .filter(Boolean).join(', ') }));
}

/** Same server verification for this Space, source, grants and authorization mode. */
function sameVerification(verification, body, sourceDigest) {
  return verification?.valid === true && verification.space_id === body.space_id && verification.source_digest === sourceDigest
    && JSON.stringify(Object.entries(verification.reuse_grants || {}).sort()) === JSON.stringify(Object.entries(body.reuse_grants).sort())
    && (verification.authorization_mode ?? 'authorize_missing') === (body.authorization_mode ?? 'authorize_missing');
}

// What each server step of a verify or deploy is doing, said before it starts so a long wait never looks like a hang.
const RELEASE_STEPS = { 'sql-reads': 'Compiling the SQL reads', 'source-verify': 'Checking the source and its authorizations',
  'source-publish': 'Publishing', 'source-stage': 'Preparing the candidate revision' };

/**
 * A verify or deploy whose server step got no answer says how to continue: a deploy resumes under the same
 * request ID (the server finishes or confirms that release, never a second one); a verify published nothing.
 */
function resumableReleaseError(error, ctx, intentKey) {
  if (!(error instanceof CliError) || !['network_error', 'network_timeout'].includes(error.code)) return error;
  // The same command: its folder, --space, --space-id and --profile decide which release the request ID resumes.
  const command = `notis ${ctx.spec.command_path.join(' ')}`;
  const next = intentKey
    ? `Nothing is lost: run the same ${command} command again (same folder and options) with --request-id ${intentKey}; `
      + 'it resumes this release and never publishes it twice.'
    : `Nothing was published: run the same ${command} command again.`;
  return new CliError({ code: error.code, message: `${error.message} ${next}`, exitCode: error.exitCode, retryable: true,
    details: { ...error.details, ...(intentKey ? { request_id_to_reuse: intentKey } : {}) },
    hints: [intentKey ? { command: `--request-id ${intentKey}`, reason: `Add to the same ${command} command to resume this release` }
      : { command, reason: 'Run the same command again' }, ...(error.hints || [])], cause: error.cause });
}

const VERIFY_CACHE_SCHEMA = 'notis-space-verify-cache/v1';

function canonicalJsonValue(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJsonValue).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJsonValue(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

function capabilitiesDigest(verification) {
  return sha256Text(canonicalJsonValue({
    capabilities: verification?.capabilities ?? null,
    unavailable_actions: verification?.unavailable_actions ?? [],
  }));
}

function verifyCacheFileName(key) {
  return `space-verify-${sha256Text(String(key)).slice(0, 24)}.json`;
}

function verifyCachedScreenshotsIntact(directory, render) {
  let notisDir;
  try { notisDir = realpathSync(join(directory, '.notis')); } catch { return false; }
  if (!Array.isArray(render?.renders)) return false;
  if (render?.skeleton?.pending_screenshots !== undefined && !Array.isArray(render.skeleton.pending_screenshots)) {
    return false;
  }
  const rendersList = render.renders;
  const pendingList = render?.skeleton?.pending_screenshots ?? [];
  const checks = [
    ...rendersList.map(item => ({ path: item?.screenshot_path, sha256: item?.screenshot_sha256 })),
    ...pendingList.map(item => ({ path: item?.path, sha256: item?.sha256 })),
  ];
  if (!checks.length) return false;
  for (const item of checks) {
    if (typeof item.path !== 'string' || typeof item.sha256 !== 'string') return false;
    let resolvedPath;
    try {
      const st = lstatSync(item.path);
      if (!st.isFile() || st.isSymbolicLink()) return false;
      resolvedPath = realpathSync(item.path);
    } catch { return false; }
    if (!resolvedPath.startsWith(notisDir + sep)) return false;
    try {
      const digest = createHash('sha256').update(readFileSync(resolvedPath)).digest('hex');
      if (digest !== item.sha256) return false;
    } catch { return false; }
  }
  return true;
}

function validNotisFilePath(directory, filePath) {
  if (typeof filePath !== 'string' || !filePath) return null;
  try {
    const notisDir = realpathSync(join(directory, '.notis'));
    const st = lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    const resolvedPath = realpathSync(filePath);
    return resolvedPath.startsWith(notisDir + sep) ? resolvedPath : null;
  } catch {
    return null;
  }
}

async function tryMatchVerifyCache({ directory, key, spaceId, ctx, release, body, sourceDigest, builtDigest }) {
  if (process.env.NOTIS_NO_VERIFY_CACHE === '1' || release.manifest.kind === 'container') return null;
  let cached;
  try { cached = readSpaceStateFile(directory, verifyCacheFileName(key)); } catch { return null; }
  if (!cached || cached.schema !== VERIFY_CACHE_SCHEMA) return null;
  const apiBase = ctx.runtime.apiBase.replace(/\/$/, '');
  const authMode = body.authorization_mode ?? 'authorize_missing';
  const reuseKey = JSON.stringify(Object.entries(body.reuse_grants || {}).sort());
  if (cached.api_base !== apiBase || cached.profile !== ctx.runtime.profileName || cached.key !== key
      || cached.space_id !== spaceId || cached.source_digest !== sourceDigest
      || cached.built_artifact_digest !== builtDigest || cached.authorization_mode !== authMode
      || cached.reuse_grants_key !== reuseKey || cached.render?.status !== 'passed'
      || !Array.isArray(cached.render?.renders)
      || (cached.skeleton_json != null && typeof cached.skeleton_json !== 'string')
      || (cached.render?.skeleton != null && (typeof cached.render.skeleton !== 'object' || Array.isArray(cached.render.skeleton)))
      || cached.render?.skeleton?.status === 'failed') {
    return null;
  }
  const liveFixtureDigest = fixtureDigestOf(release);
  if (!liveFixtureDigest || liveFixtureDigest !== cached.fixture_digest) return null;
  const loadRenderer = typeof ctx.loadSpaceRenderer === 'function' ? ctx.loadSpaceRenderer : loadSpaceVerificationRenderer;
  let rendererDigest;
  try { rendererDigest = (await loadRenderer()).rendererDigest; } catch { return null; }
  if (!rendererDigest || rendererDigest !== cached.renderer_digest) return null;
  if (!verifyCachedScreenshotsIntact(directory, cached.render)) return null;
  return cached;
}

async function sourceRelease(ctx, publish, stageOnly = false) {
  const { directory, key } = await selected(ctx);
  const spaceId = destinationSpaceId(ctx, directory);
  const intentKey = publish ? requestId(ctx) : null;
  // `spaces verify` always renders fresh and clears old images even if the build itself is stale.
  if (!publish) clearSpaceScreenshots(directory, key);
  let release;
  try { release = await prepareSpaceRelease(directory, key); }
  catch (error) {
    if (publish) clearSpaceScreenshots(directory, key);
    throw error;
  }
  try {
    if (publish) requireSpaceIcon(release.manifest, key);
    const call = async (operation, data) => {
      ctx.output.emitProgress?.({ phase: operation, message: `${RELEASE_STEPS[operation] || operation} on the server` });
      try {
        return await httpRequest({ runtime: { ...ctx.runtime, timeoutMs: Math.max(ctx.runtime.timeoutMs || 0, 600_000) },
          method: 'POST', path: `/portal_spaces/${operation}`, body: data, spacesProtocol: true });
      } catch (error) { throw resumableReleaseError(error, ctx, publish && !ctx.options.dryRun ? intentKey : null); }
    };
    const compiledReads = await compileSpaceSqlReads(release, call);
    const identity = [ctx.runtime.apiBase.replace(/\/$/, ''), ctx.runtime.profileName, key, spaceId, intentKey];
    let verification = publish && !ctx.options.dryRun ? spacePublicationIntent(directory, identity) : null;
    const local = intentChanges(directory, spaceId, release.manifest,
      localSpaceChanges(directory, spaceId, release.manifest), verification);
    const body = { space_id: spaceId, manifest: release.manifest, source_files: release.sourceFiles,
      artifact_files: release.files, reuse_grants: object(ctx.options.reuseGrants || '{}', '--reuse-grants'),
      ...(ctx.options.reuseGrantsOnly ? { authorization_mode: 'reuse_only' } : {}),
      ...(local.changes ? { changes: local.changes } : {}) };
    const sourceDigest = appFilesDigest(release.sourceFiles), builtDigest = appFilesDigest(release.files);
    if (verification && (verification.local_changes_fingerprint ?? null) !== local.fingerprint) {
      throw usageError('This request ID belongs to different Skill folders or list entries. Restore the state you first deployed to retry, or use a new request ID for a new release.');
    }
    const retried = Boolean(verification);
    // A retry injects the exact skeleton bytes its first attempt sent, so the stored digest still matches.
    const pinnedSkeleton = retried && Object.hasOwn(verification, 'local_skeleton') ? verification.local_skeleton : undefined;
    // An intent stored before skeletons existed keeps the release exactly as it was built.
    const legacyRetry = retried && pinnedSkeleton === undefined;
    const mismatch = () => usageError('This request ID belongs to different source or grant choices. Keep the original bytes to retry, or use a new request ID for a new release.');

    // On deploy/preview right after a passing `spaces verify` on identical bytes, fixtures, renderer,
    // grants, and server capabilities, reuse the verified offline render & measured skeleton so
    // `source-verify` runs once (with the skeleton already attached) and Chromium does not re-render.
    const cachedVerify = publish && !ctx.options.dryRun && !retried
      ? await tryMatchVerifyCache({ directory, key, spaceId, ctx, release, body, sourceDigest, builtDigest })
      : null;
    const skeletonWarnings = [];
    const written = release.files[SKELETON_FILE];
    let reusedRender = null;
    let diagnosticPath = null;

    if (cachedVerify) {
      const cachedSkeletonFile = cachedVerify.skeleton_json
        ? Buffer.from(cachedVerify.skeleton_json, 'utf8').toString('base64')
        : null;
      const originalFiles = release.files;
      const candidateFiles = { ...originalFiles };
      if (cachedSkeletonFile) candidateFiles[SKELETON_FILE] = cachedSkeletonFile;
      else if (written !== undefined) delete candidateFiles[SKELETON_FILE];
      const candidateBody = { ...body, artifact_files: candidateFiles };
      const candidateDigest = appFilesDigest(candidateFiles);
      const liveVerification = (await call('source-verify', candidateBody)).payload;
      if (sameVerification(liveVerification, candidateBody, sourceDigest)
          && liveVerification.artifact_digest === candidateDigest
          && capabilitiesDigest(liveVerification) === cachedVerify.capabilities_digest) {
        verification = liveVerification;
        if (cachedSkeletonFile || written !== undefined) {
          if (cachedSkeletonFile && written !== undefined && written !== cachedSkeletonFile) {
            skeletonWarnings.push(`Replaced ${SKELETON_FILE} with the skeleton verify measured; verify writes this file, do not add it by hand.`);
          } else if (!cachedSkeletonFile && written !== undefined) {
            skeletonWarnings.push(`Removed ${SKELETON_FILE} from the release: verify measured no loading skeleton for this build, so the file would be stale. Verify writes this file, do not add it by hand.`);
          }
          release.files = candidateFiles;
          body.artifact_files = candidateFiles;
        }
        reusedRender = cachedVerify.render;
        diagnosticPath = validNotisFilePath(directory, cachedVerify.diagnostic_path)
          || saveSpaceVerification(directory, { ...reusedRender, space_id: body.space_id });
      } else if (candidateDigest === builtDigest
          && sameVerification(liveVerification, body, sourceDigest)
          && liveVerification.artifact_digest === builtDigest) {
        // Cache missed on live capabilities, but `candidateBody` was the unmodified built release:
        // keep `liveVerification` so the fresh render path does not call `source-verify` twice.
        verification = liveVerification;
      }
    }

    let render = reusedRender;
    let skeletonFile = pinnedSkeleton !== undefined ? pinnedSkeleton
      : reusedRender ? (cachedVerify.skeleton_json ? Buffer.from(cachedVerify.skeleton_json, 'utf8').toString('base64') : null)
        : null;

    if (!render) {
      // A verify that stops at any point (a build older than its source, a refused source check, a cancelled render), or
      // a release without a loading skeleton, leaves no image of an older build.
      clearSpaceScreenshots(directory, key);
      if (!verification) {
        verification = (await call('source-verify', body)).payload;
      }
      // The artifact digest is compared once the measured skeleton is in the release (below).
      if (!sameVerification(verification, body, sourceDigest) || (!retried && verification.artifact_digest !== builtDigest)) throw mismatch();
      const controller = new AbortController();
      const cancel = () => controller.abort();
      process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
      ctx.output.emitProgress?.({ phase: 'render', message: 'Rendering the fixtures in a local browser' });
      try { render = await verifySpaceRelease(release, { capabilities: verification.capabilities, signal: controller.signal,
        authorizationMode: body.authorization_mode, unavailableActions: verification.unavailable_actions,
        // Test seam only: the command context never carries it from user options.
        ...(typeof ctx.loadSpaceRenderer === 'function' ? { loadRenderer: ctx.loadSpaceRenderer } : {}) }); }
      finally { process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel); }
      const saved = saveSpaceScreenshots(directory, key, render.screenshots || []);
      if (render.renders) render.renders = render.renders.map(value => {
        const path = saved.find(item => item.width === value.width && item.locale === value.locale && item.context === value.context)?.path;
        return path ? { ...value, screenshot_path: path } : value;
      });
      if (render.skeleton) {
        const paths = saveSpacePendingScreenshots(directory, key, render.pendingScreenshots || []);
        render.skeleton.pending_screenshots = render.skeleton.pending_screenshots.map((value, index) => ({ ...value, ...(paths[index] ? { path: paths[index] } : {}) }));
      }
      diagnosticPath = saveSpaceVerification(directory, { ...render, space_id: body.space_id });
      if (!['passed', 'not_applicable_container'].includes(render.status)) {
        const reason = ['browser', 'fixture'].map(phase => render.errors?.find(value => value.phase === phase)?.message).find(Boolean);
        throw usageError(`The built Space did not pass offline render verification. Nothing was published.${reason ? ` ${reason}` : ''}${describeScreenshots(render)}`,
          { render, diagnostic_path: diagnosticPath });
      }
      // The measured skeleton joins the release in memory, replacing any file at its path; nothing is written to disk.
      skeletonFile = pinnedSkeleton !== undefined ? pinnedSkeleton
        : render.skeletonJson ? Buffer.from(render.skeletonJson, 'utf8').toString('base64') : null;
      if (!legacyRetry && (skeletonFile || written !== undefined)) {
        const files = { ...release.files };
        if (skeletonFile) {
          files[SKELETON_FILE] = skeletonFile;
          if (written !== undefined && written !== skeletonFile) skeletonWarnings.push(`Replaced ${SKELETON_FILE} with the skeleton verify measured; verify writes this file, do not add it by hand.`);
        } else {
          delete files[SKELETON_FILE];
          skeletonWarnings.push(`Removed ${SKELETON_FILE} from the release: verify measured no loading skeleton for this build, so the file would be stale. Verify writes this file, do not add it by hand.`);
        }
        release.files = files;
        body.artifact_files = files;
      }
      const artifactDigest = appFilesDigest(body.artifact_files);
      if (!retried && artifactDigest !== builtDigest) {
        // The server binds the release that carries the skeleton, and checks the file itself.
        verification = (await call('source-verify', body)).payload;
        if (!sameVerification(verification, body, sourceDigest)) throw mismatch();
      }
      if (verification.artifact_digest !== artifactDigest) throw mismatch();
      if (!publish && render.status === 'passed' && render.skeleton?.status !== 'failed') {
        try {
          writeSpaceStateFile(directory, verifyCacheFileName(key), {
            schema: VERIFY_CACHE_SCHEMA,
            api_base: ctx.runtime.apiBase.replace(/\/$/, ''),
            profile: ctx.runtime.profileName,
            key,
            space_id: spaceId,
            source_digest: sourceDigest,
            built_artifact_digest: builtDigest,
            fixture_digest: render.fixture_digest,
            renderer_digest: render.renderer_digest,
            authorization_mode: body.authorization_mode ?? 'authorize_missing',
            reuse_grants_key: JSON.stringify(Object.entries(body.reuse_grants || {}).sort()),
            capabilities_digest: capabilitiesDigest(verification),
            skeleton_json: render.skeletonJson ?? null,
            render,
            diagnostic_path: diagnosticPath,
          });
        } catch {
          // Cache write failure is purely advisory; verification itself already succeeded.
        }
      }
    }
    if (publish && !ctx.options.dryRun) {
      // The retained intent pins the local change set next to the server verification, with the
      // lock and list it was computed from: the lock and list this publication then rewrites can
      // never turn the identical command into a different intent.
      verification = spacePublicationIntent(directory, identity, { ...verification, local_changes_fingerprint: local.fingerprint,
        local_state: local.lock ? { lock: local.lock, resources: local.resources ?? null } : null, local_skeleton: skeletonFile });
    }
    const { local_changes_fingerprint: _fingerprint, local_state: _state, local_skeleton: _skeleton, ...serverVerification } = verification;
    // Close/check the pinned local snapshot before the first remote mutation.
    // The upload uses the captured bytes, not mutable working-tree paths.
    release.close();
    const result = publish && !ctx.options.dryRun
      ? (await call(stageOnly ? 'source-stage' : 'source-publish', { ...body, verification: serverVerification, request_id: intentKey })).payload
      : serverVerification;
    if (publish && !ctx.options.dryRun && !stageOnly) recordPublication(directory, local, result);
    const data = { ...result, render, diagnostic_path: diagnosticPath, ...(local.summary ? { local_changes: local.summary } : {}),
      ...(compiledReads.length ? { compiled_sql_reads: compiledReads } : {}) };
    const skeletonSummary = describeSkeleton(render.skeleton) + (compiledReads.length ? ` Compiled the SQL read${compiledReads.length > 1 ? 's' : ''} ${compiledReads.join(', ')}.` : ''), screenshotSummary = describeScreenshots(render);
    return ctx.output.emitSuccess({ command: ctx.spec.command_path.join(' '), data,
      humanSummary: publish && !ctx.options.dryRun
        ? stageOnly ? `Prepared ${key} as revision ${result.candidate_revision}. ${result.preview_url || 'This container has no executable preview.'} Live source was not changed.${describePendingChanges(local.summary).replace(/\.$/, '; they go live with notis spaces promote.')}${screenshotSummary}`
          : `Published ${key} as revision ${result.published_revision}${result.replayed ? ' (confirmed retry)' : ''}.${describeAppliedChanges(result)}${describeViewerReads(serverVerification.capabilities)}${describeCloudComputer(serverVerification.capabilities)}${screenshotSummary}${skeletonSummary}`
        : `Verified ${key}'s frozen source${render.status === 'passed' ? ', rendered fixtures' : ' (container)'} and current authorizations; nothing was published.${describePendingChanges(local.summary)}${describeViewerReads(serverVerification.capabilities)}${describeCloudComputer(serverVerification.capabilities)}${screenshotSummary}${skeletonSummary}`,
      warnings: skeletonWarnings.length ? [...(local.warnings || []), ...skeletonWarnings] : local.warnings, meta: { mutating: publish && !ctx.options.dryRun } });
  } finally { release.close(); }
}

/** Pull the Space's links as its resource list and every editable linked Skill as a folder (R5). */
async function materializeSpaceLinks(ctx, { projectDir, spaceId, sourceRevision }) {
  const sourceSkillFolders = collectSkillFolders(projectDir);
  const query = new URLSearchParams({ space_id: spaceId });
  const links = (await httpRequest({ runtime: ctx.runtime, method: 'GET', path: `/portal_spaces/space-links?${query}`, spacesProtocol: true })).payload?.links;
  const list = Array.isArray(links) ? links : [];
  const skills = {}, skipped = [];
  for (const link of list.filter((entry) => entry?.kind === 'skill')) {
    if (link.available === false) { skipped.push({ alias: link.alias, reason: 'unavailable' }); continue; }
    if (!isFolderAlias(link.alias)) {
      // A staged `skill:<id>` alias cannot name a folder: rename the link first to edit the Skill here.
      skipped.push({ alias: link.alias, reason: `rename with notis spaces resources name ${spaceId} ${link.binding_id}` }); continue;
    }
    let read;
    try {
      read = (await httpRequest({ runtime: ctx.runtime, method: 'POST', path: '/portal_skills/native-authoring', spacesProtocol: true,
        body: { operation: 'read', target: { space_id: spaceId, binding_id: link.binding_id }, include_files: true } })).payload;
    } catch (error) {
      // A curated or otherwise read-only Skill stays listed without a folder; the deploy never edits it.
      if (error instanceof CliError && ['forbidden', 'conflict', 'usage_error'].includes(error.code)) {
        skipped.push({ alias: link.alias, reason: 'read-only' }); continue;
      }
      throw error;
    }
    const files = read?.definition?.files;
    if (!files || typeof files !== 'object' || typeof files['SKILL.md'] !== 'string' || read.skill_id !== link.resource_id
      || read.target?.binding_id !== link.binding_id || !read.version) {
      throw usageError(`The server did not return the verified files of Skill ${link.alias}.`);
    }
    // Hash exactly what the folder keeps, so an untouched folder never reads as an edit (bytecode caches are not kept).
    const kept = skillFolderFiles(files);
    writeSkillFolder(projectDir, link.alias, kept, { sourceSnapshot: sourceSkillFolders[link.alias]?.files });
    skills[link.alias] = { skill_id: read.skill_id, binding_id: read.target.binding_id, binding_revision: read.target.binding_revision,
      version: read.version, folder_hash: appFilesDigest(kept) };
  }
  writeResourceList(projectDir, resourceEntries(list));
  writeSpaceLock(projectDir, lockAfterPull({ spaceId, apiBase: ctx.runtime.apiBase.replace(/\/$/, ''), sourceRevision, links: list, skills }));
  return { links: resourceEntries(list), skills: Object.keys(skills).sort(), skipped };
}

/**
 * A pulled Space runs `npm ci` and `npm test` at once: its packages/sdk becomes
 * this CLI's Space SDK, with the Node test runtime in dist/ that no upload
 * carries, and package-lock.json follows it. The source is already written,
 * so a failure here is a warning; every build refreshes the SDK again.
 */
function refreshPulledSdk(projectDir) {
  if (!existsSync(join(projectDir, 'packages', 'sdk', 'package.json'))) return { sdk: null, notes: [], warnings: [] };
  const messages = [];
  let sdk = null;
  try {
    const synced = syncSpaceSdk(projectDir, { log: (message) => messages.push(message) });
    if (!synced.reason) sdk = { version: synced.templateVersion, files_updated: synced.changed.length, lockfile: synced.lockfile };
  } catch (error) {
    sdk = { error: error.message };
    messages.push(`Warning: packages/sdk was not refreshed (${error.message.replace(/\.$/, '')}); the next notis spaces build retries.`);
  }
  const warning = /^Warning: /;
  return { sdk, notes: messages.filter((message) => !warning.test(message)),
    warnings: messages.filter((message) => warning.test(message)).map((message) => message.replace(warning, '')) };
}

function pageNumber(value, { flag, fallback, minimum, maximum }) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw usageError(`Pass ${flag} as a whole number from ${minimum} to ${maximum}.`);
  }
  return number;
}

/** One line per record: a tab or line break in a title would split the tab-separated output. */
const flatTitle = title => title.replace(/[\t\r\n]+/g, ' ');

/**
 * The records of one database linked into a Space, through its link like any native read: the alias
 * resolves among the links the caller can see, and the server's native query decides what they may open.
 * A direct query on a link is an editor read; anyone else reads through the Space's declared actions.
 */
async function listSpaceRecords(ctx) {
  const limit = pageNumber(ctx.options.limit, { flag: '--limit', fallback: 20, minimum: 1, maximum: 100 });
  const offset = pageNumber(ctx.options.offset, { flag: '--offset', fallback: 0, minimum: 0, maximum: 1_000_000 });
  const spaceId = ctx.args.spaceId, wanted = ctx.args.binding;
  const query = new URLSearchParams({ space_id: spaceId });
  const links = (await httpRequest({ runtime: ctx.runtime, method: 'GET', path: `/portal_spaces/space-links?${query}`,
    spacesProtocol: true })).payload?.links;
  const link = (Array.isArray(links) ? links : []).find(entry => entry?.kind === 'database'
    && (entry.binding_id === wanted || entry.alias === wanted));
  if (!link) {
    throw usageError(`This Space has no database link "${wanted}" you can open. List its links with notis spaces links list ${spaceId}.`);
  }
  const target = { space_id: spaceId, binding: link.binding_id, ...(ctx.options.record ? { document_id: ctx.options.record } : {}) };
  // Oldest first, then by key, so --offset pages never skip or repeat a record.
  const sorts = [{ field: { column: 'created_at' }, direction: 'asc' }, { field: { column: 'record_key' }, direction: 'asc' }];
  let result;
  try {
    result = await httpRequest({ runtime: ctx.runtime, method: 'POST', path: '/portal_spaces/data', spacesProtocol: true,
      body: { operation: 'query', target, input: { mode: 'rows', sorts, page_size: limit, offset, include_content: false } } });
  } catch (error) {
    if (error instanceof CliError && error.details?.error === 'action_required') {
      throw new CliError({ code: error.code, message: 'Only an editor of this Space can list a linked database\'s records; anyone else reads them through the Space\'s declared actions.',
        exitCode: error.exitCode, details: error.details });
    }
    throw error;
  }
  const answer = result.payload || {};
  const records = (Array.isArray(answer.rows) ? answer.rows : []).map(row => ({ record_key: row.record_key,
    title: typeof row.title === 'string' ? row.title : '' }));
  const data = { space_id: spaceId, alias: link.alias, target, records, has_more: Boolean(answer.has_more),
    next_offset: answer.next_offset ?? null, schema_revision: answer.schema_revision ?? null };
  const lines = records.map(record => `${record.record_key}\t${flatTitle(record.title)}`);
  if (data.has_more && data.next_offset !== null) lines.push(`More records: --offset ${data.next_offset}`);
  return ctx.output.emitSuccess({ command: ctx.spec.command_path.join(' '), data,
    humanSummary: lines.length ? lines.join('\n') : 'No records.', meta: { mutating: false, request_id: result.requestId } });
}

const idArgument = { token: '<space-id>', key: 'spaceId', description: 'Exact existing Space ID.' };
const recordOption = { flags: '--record <record-key>', description: 'Fixed record context, when this is a record-scoped Space.' };
const requestOption = { flags: '--request-id <key>', description: 'Stable intent key. Reuse after timeouts or lost replies.' };
const receiptOption = { flags: '--receipt <receipt-id>', description: 'The receipt_id store check returned for this exact version.' };
const confirmedOption = { flags: '--confirmed', description: 'The person said yes to the risks store check reported.' };

/** The Store check an agent install or update carries; the server refuses one without it. */
function checkedBody(ctx) {
  if (ctx.options.confirmed && !ctx.options.receipt) throw usageError('Pass --receipt <receipt-id> from notis spaces store check with --confirmed.');
  return { ...(ctx.options.receipt ? { receipt_id: ctx.options.receipt } : {}),
    ...(ctx.options.confirmed ? { confirmed: true } : {}) };
}

function historyRevision(value, flag) {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw usageError(`Pass ${flag} with a saved version number from history list.`);
  }
  return Number(value);
}

export const spacesCommandSpecs = [
  {
    command_path: ['spaces', 'history', 'list'],
    summary: 'Read a Space’s saved view versions, newest first.',
    when_to_use: 'Inspect when and by whom a view changed, before restoring or undoing a change.',
    args_schema: { arguments: [idArgument], options: [{ flags: '--before <revision>', description: 'Read versions before this cursor.' }] },
    examples: ['notis spaces history list <space-id>'], mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/history' },
    handler(ctx) {
      if (ctx.options.before !== undefined && !/^\d+$/.test(ctx.options.before)) throw usageError('Use the returned numeric --before cursor.');
      return remote(ctx, 'history', { method: 'GET', query: { space_id: ctx.args.spaceId, before: ctx.options.before } });
    },
  },
  {
    command_path: ['spaces', 'history', 'restore'],
    summary: 'Republish a saved view and its settings as a new version; records stay unchanged.',
    when_to_use: 'Restore a chosen version, or undo your last change using the version immediately before it.',
    args_schema: { arguments: [idArgument], options: [
      { flags: '--target-revision <revision>', description: 'The saved version to restore.' },
      { flags: '--revision <revision>', description: 'Current Space metadata revision from history list.' },
      { flags: '--request-id <id>', description: 'Stable restore request ID; reuse on retry.' },
      { flags: '--dry-run', description: 'Check current access, bindings and saved source without publishing.' },
    ] }, examples: ['notis spaces history restore <space-id> --target-revision 2 --revision 5 --request-id undo-last-change --dry-run'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/history-restore' },
    handler(ctx) {
      const target = ctx.options.targetRevision, revision = ctx.options.revision;
      if (![target, revision].every(value => typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
          || !ctx.options.requestId) throw usageError('Pass --target-revision, current --revision and a stable --request-id.');
      return remote(ctx, 'history-restore', { body: { space_id: ctx.args.spaceId, target_revision: Number(target),
        revision: Number(revision), request_id: ctx.options.requestId, dry_run: Boolean(ctx.options.dryRun) } });
    },
  },
  {
    command_path: ['spaces', 'history', 'read'],
    summary: 'Read the files of one saved Space version.',
    when_to_use: 'See exactly what a saved version contained, before comparing or restoring it. Editors only.',
    args_schema: { arguments: [idArgument], options: [
      { flags: '--revision <revision>', description: 'The saved version from history list.' },
      { flags: '--path <path>', description: 'Read only this file or folder.' },
    ] },
    examples: ['notis spaces history read <space-id> --revision 3 --path app/page.tsx'],
    mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/history-read' },
    handler(ctx) {
      return remote(ctx, 'history-read', { method: 'GET', query: { space_id: ctx.args.spaceId,
        revision: historyRevision(ctx.options.revision, '--revision'), path: ctx.options.path } });
    },
  },
  {
    command_path: ['spaces', 'history', 'diff'],
    summary: 'Compare two saved Space versions, or one with the current version.',
    when_to_use: 'See what changed between versions. Prints the unified diff; pass --json for the full comparison.',
    args_schema: { arguments: [idArgument], options: [
      { flags: '--from <revision>', description: 'The older saved version.' },
      { flags: '--to <revision>', description: 'The newer saved version, or current (default).' },
      { flags: '--path <path>', description: 'Compare only this file or folder.' },
    ] },
    examples: ['notis spaces history diff <space-id> --from 3', 'notis spaces history diff <space-id> --from 3 --to 5 --json'],
    mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/history-diff' },
    async handler(ctx) {
      const to = ctx.options.to === undefined || ctx.options.to === 'current' ? 'current' : historyRevision(ctx.options.to, '--to');
      const query = { space_id: ctx.args.spaceId, from: historyRevision(ctx.options.from, '--from'), to, path: ctx.options.path };
      const suffix = new URLSearchParams(Object.entries(query).filter(([, value]) => value != null));
      const result = await httpRequest({ runtime: ctx.runtime, method: 'GET', path: `/portal_spaces/history-diff?${suffix}`, spacesProtocol: true });
      return ctx.output.emitSuccess({ command: ctx.spec.command_path.join(' '), data: result.payload,
        humanSummary: unifiedDiffSummary(result.payload), meta: { mutating: false, request_id: result.requestId } });
    },
  },
  {
    command_path: ['spaces', 'history', 'name'],
    summary: 'Name a saved Space version, or clear its name.',
    when_to_use: 'Mark a version worth keeping, such as a launch. Named versions are kept past the usual retention.',
    args_schema: { arguments: [idArgument], options: [
      { flags: '--revision <revision>', description: 'The saved version from history list.' },
      { flags: '--name <name>', description: 'The version name.' },
      { flags: '--clear', description: 'Remove the version name.' },
    ] },
    examples: ['notis spaces history name <space-id> --revision 3 --name "Launch"', 'notis spaces history name <space-id> --revision 3 --clear'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/history-name' },
    handler(ctx) {
      return remote(ctx, 'history-name', { body: { space_id: ctx.args.spaceId,
        revision: historyRevision(ctx.options.revision, '--revision'), name: versionName(ctx.options) } });
    },
  },
  {
    command_path: ['spaces', 'history', 'delete'],
    summary: 'Delete one saved Space version for good.',
    when_to_use: 'Only when the user asked to delete this version. It cannot be restored afterwards.',
    args_schema: { arguments: [idArgument], options: [
      { flags: '--revision <revision>', description: 'The saved version from history list.' },
      { flags: '--yes', description: 'Confirm the user asked to delete this version for good.' },
    ] },
    examples: ['notis spaces history delete <space-id> --revision 3 --yes'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/history-delete' },
    handler(ctx) {
      const revision = historyRevision(ctx.options.revision, '--revision');
      if (!ctx.options.yes) throw usageError('Deleting a saved version cannot be undone. Only do it when the user asked, then pass --yes.');
      return remote(ctx, 'history-delete', { body: { space_id: ctx.args.spaceId, revision } });
    },
  },
  viewRenderCommandSpec({ screenshotOnly: true }),
  {
    command_path: ['spaces', 'init'], summary: 'Scaffold an editable collection view with first-party record components.',
    when_to_use: 'Start a local Space collection source for an existing linked database. Does not create or deploy remote resources.',
    args_schema: { arguments: [{ token: '<name>', key: 'name', description: 'Space display name.' },
      { token: '[dir]', key: 'dir', description: 'New or empty local source directory.' }], options: [
      { flags: '--database-key <key>', description: 'Portable key of the database this Space links.' },
      { flags: '--path <path>', description: 'Descriptive view path; defaults to records.' },
      { flags: '--title-property <id>', description: 'Canonical title/number property ID, or the title column (default).' },
    ] },
    examples: ['notis spaces init Notes ./notes --database-key notes --path notes'],
    mutates: true, idempotent: false, require_auth: false, backend_call: { type: 'local', name: 'scaffold_space_collection' },
    async handler(ctx) {
      const result = await scaffoldSpaceCollection({ projectDir: resolveProjectDir(ctx.args.dir || ctx.args.name), name: ctx.args.name,
        databaseKey: ctx.options.databaseKey, path: ctx.options.path, titleProperty: ctx.options.titleProperty });
      return ctx.output.emitSuccess({ command: 'spaces init', data: result,
        humanSummary: `Collection source created in ${result.projectDir}. Build with --space collection after linking the declared database.` });
    },
  },
  {
    command_path: ['spaces', 'navigation', 'bind'],
    summary: 'Bind a named destination for the next source publication without granting target access.',
    when_to_use: 'Connect a portable navigation alias to an existing Space or exact record before building and publishing.',
    args_schema: { arguments: [idArgument], options: [
      { flags: '--alias <name>', description: 'Declared portable navigation alias.' },
      { flags: '--target <json>', description: 'Exact {space_id,document_id?}, or null to remove the draft binding.' },
      { flags: '--revision <number>', description: 'Current source Space metadata revision.' },
      { flags: '--dry-run', description: 'Check current source/target access and revision without changing anything.' },
    ] },
    examples: ['notis spaces navigation bind <space-id> --alias history --target \'{"space_id":"<history-id>"}\' --revision 2 --dry-run'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/navigation-binding' },
    handler(ctx) {
      const expected = ctx.options.revision;
      if (typeof expected !== 'string' || !/^\d+$/.test(expected) || !Number.isSafeInteger(Number(expected))) throw usageError('Pass the current metadata --revision.');
      if (typeof ctx.options.alias !== 'string' || !/^[a-z][a-z0-9_-]{0,99}$/.test(ctx.options.alias)) throw usageError('Pass a stable lowercase --alias.');
      const target = ctx.options.target === 'null' ? null : object(ctx.options.target, '--target');
      return remote(ctx, 'navigation-binding', { body: { space_id: ctx.args.spaceId, alias: ctx.options.alias,
        target, revision: Number(expected), dry_run: Boolean(ctx.options.dryRun) } });
    },
  },
  // Linking a database, Skill or automation into a Space is the resource's own
  // operation (`notis skills links`, LOCAL_NOTIS_UPDATE_AUTOMATION links,
  // LOCAL_NOTIS_DATABASE_UPSERT_DATABASE links); there is no Space-side include.
  {
    command_path: ['spaces','resources','name'],
    summary: 'Give an included resource a portable alias before the first source revision.',
    when_to_use: 'Prepare staged resources for source authoring without replacing their IDs, scope or owners.',
    args_schema: { arguments: [idArgument,{token:'<binding-id>',key:'bindingId',description:'Exact included binding ID from spaces get.'}], options:[
      {flags:'--alias <name>',description:'Stable lowercase alias to use in source.'},
      {flags:'--revision <number>',description:'Current Space metadata revision.'},
      {flags:'--dry-run',description:'Check naming, current access and revision without changing metadata.'},
    ]},
    examples:['notis spaces resources name <space-id> <binding-id> --alias weekly-report --revision 0 --dry-run'],
    mutates:true,idempotent:true,require_auth:true,
    backend_call:{type:'http',path:'/portal_spaces/resource-name'},
    handler(ctx) {
      const expected=ctx.options.revision;
      if(typeof expected!=='string'||!/^\d+$/.test(expected)||!Number.isSafeInteger(Number(expected))) throw usageError('Pass the current --revision from spaces get.');
      if(typeof ctx.options.alias!=='string'||!/^[a-z][a-z0-9_-]{0,99}$/.test(ctx.options.alias)) throw usageError('Pass a stable lowercase --alias.');
      return remote(ctx,'resource-name',{body:{space_id:ctx.args.spaceId,binding_id:ctx.args.bindingId,
        alias:ctx.options.alias,revision:Number(expected),dry_run:Boolean(ctx.options.dryRun)}});
    },
  },
  {
    command_path: ['spaces', 'links', 'list'],
    summary: 'List the databases, Skills, automations and records linked into one Space.',
    when_to_use: 'Find a link binding and its revision before removing it, including a link left behind by a deleted Skill.',
    args_schema: { arguments: [idArgument], options: [] },
    examples: ['notis spaces links list <space-id>'],
    mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/space-links' },
    handler(ctx) {
      return remote(ctx, 'space-links', { method: 'GET', query: { space_id: ctx.args.spaceId } });
    },
  },
  {
    command_path: ['spaces', 'records'],
    summary: 'List the records of one database linked into a Space you edit: record key and title, oldest first, one page at a time.',
    when_to_use: 'Find the record keys and titles of a linked database, for example to write fixtures or link to one record. Editors only; anyone else reads through the Space\'s declared actions.',
    args_schema: { arguments: [idArgument, { token: '<binding>', key: 'binding',
      description: 'Database link alias or binding ID from spaces links list.' }], options: [
      { flags: '--limit <number>', description: 'Records per page, 1 to 100; defaults to 20.' },
      { flags: '--offset <number>', description: 'Zero-based start; pass next_offset from the previous page.' }, recordOption] },
    examples: ['notis spaces records <space-id> tasks --limit 20'],
    mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/data' },
    handler: listSpaceRecords,
  },
  {
    command_path: ['spaces', 'links', 'remove'],
    summary: 'Remove one database, Skill or automation link from a Space by its binding.',
    when_to_use: 'Unlist a resource from a Space you edit, including a link whose Skill was deleted. The resource keeps its ID; removing the last available link of a live resource keeps it as its owner\'s standalone resource.',
    args_schema: { arguments: [idArgument, { token: '<binding-id>', key: 'bindingId', description: 'Exact link binding ID from spaces links list.' }], options: [
      { flags: '--revision <number>', description: 'Current binding revision from spaces links list.' },
      { flags: '--request-id <key>', description: 'Stable intent key; reuse it unchanged when retrying this removal.' },
    ] },
    examples: ['notis spaces links remove <space-id> <binding-id> --revision 1 --request-id remove-link-1'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/space-link-remove' },
    handler(ctx) {
      const expected = ctx.options.revision;
      if (typeof expected !== 'string' || !/^\d+$/.test(expected) || !Number.isSafeInteger(Number(expected))) throw usageError('Pass the link\'s current --revision from spaces links list.');
      return remote(ctx, 'space-link-remove', { body: { space_id: ctx.args.spaceId, binding_id: ctx.args.bindingId,
        binding_revision: Number(expected), request_id: requestId(ctx) } });
    },
  },
  {
    command_path: ['spaces', 'folder'],
    summary: 'Show the folder a Space works in on your Cloud Computer or this computer, or map it to a folder of your own.',
    when_to_use: 'Find where a Space keeps its files and builds, or point it at an existing project folder. Each person maps their own folder; clearing a mapping goes back to the Space\'s own folder, which is never deleted by it.',
    args_schema: { arguments: [idArgument], options: [
      { flags: '--map <path>', description: `Use this folder instead: inside ${CLOUD_COMPUTER_ROOT} on the Cloud Computer, absolute or ~/ on this computer.` },
      { flags: '--unmap', description: 'Go back to the Space\'s own folder.' },
      { flags: '--target <where>', description: 'cloud (default) for the Cloud Computer, desktop for this computer through Notis Desktop.' },
    ] },
    examples: ['notis spaces folder <space-id>', `notis spaces folder <space-id> --map ${CLOUD_COMPUTER_ROOT}/my-app`,
      'notis spaces folder <space-id> --target desktop --map ~/code/my-app', 'notis spaces folder <space-id> --unmap'],
    output_schema: 'Returns { space_id, target, canonical_path, mapped_path, path }: path is the folder in use, mapped_path is null when unmapped.',
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/space-folder' },
    async handler(ctx) {
      const { unmap } = ctx.options;
      const target = ctx.options.target ?? 'cloud';
      // A path written for the Vercel-era root still names the same folder.
      const map = target === 'cloud' ? canonicalCloudPath(ctx.options.map) : ctx.options.map;
      if (map !== undefined && unmap) throw usageError('Use --map <path> or --unmap, not both.');
      if (!['cloud', 'desktop'].includes(target)) throw usageError('--target is cloud or desktop.');
      if (map !== undefined && (typeof map !== 'string' || !map.trim() || map.includes('\0'))) throw usageError('--map takes a folder path.');
      if (map !== undefined && target === 'cloud' && !isCloudComputerPath(map)) {
        throw usageError(`On the Cloud Computer, --map takes a folder inside ${CLOUD_COMPUTER_ROOT}.`);
      }
      if (map !== undefined && target === 'desktop' && !map.startsWith('/') && !map.startsWith('~/')) {
        throw usageError('On this computer, --map takes an absolute folder (/...) or one in your home folder (~/...).');
      }
      const action = map !== undefined ? 'set' : unmap ? 'clear' : 'get';
      const body = { space_id: ctx.args.spaceId, action, target, ...(action === 'set' ? { path: map } : {}) };
      const result = await httpRequest({ runtime: ctx.runtime, method: 'POST', path: '/portal_spaces/space-folder', body, spacesProtocol: true });
      const folder = result.payload || {};
      const where = folder.target === 'desktop' ? 'this computer' : 'the Cloud Computer';
      const summary = folder.mapped_path
        ? `On ${where} this Space works in ${folder.path} (mapped; its own folder is ${folder.canonical_path}).`
        : `On ${where} this Space works in its own folder ${folder.path} (not mapped).`;
      return ctx.output.emitSuccess({ command: ctx.spec.command_path.join(' '), data: folder, humanSummary: summary,
        requestId: result.requestId, meta: { mutating: action !== 'get' } });
    },
  },
  {
    command_path: ['spaces', 'aliases', 'list'],
    summary: 'List the old App page links you manage and the Space each one opens.',
    when_to_use: 'Find an old App page link that opens a binned Space (trashed: true) before repointing it.',
    args_schema: { arguments: [], options: [
      { flags: '--legacy-id <id>', description: 'Old App ID the links belong to.' },
      { flags: '--kind <kind>', description: 'app (default), report or html.' },
    ] },
    examples: ['notis spaces aliases list --legacy-id <app-id>'],
    mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/legacy-aliases' },
    handler(ctx) {
      if (!ctx.options.legacyId) throw usageError('Pass the old App ID with --legacy-id <id>.');
      return remote(ctx, 'legacy-aliases', { method: 'GET', query: { kind: ctx.options.kind || 'app', legacy_id: ctx.options.legacyId } });
    },
  },
  {
    command_path: ['spaces', 'aliases', 'repoint'],
    summary: 'Point one old App page link at a live Space you edit.',
    when_to_use: 'Repair an old App page link whose Space was binned. You must own the old App or edit the Space the link opens now, and edit the new Space; everyone who opens the link still needs their own access to it.',
    args_schema: { arguments: [], options: [
      { flags: '--legacy-id <id>', description: 'Old App ID the link belongs to.' },
      { flags: '--route <slug>', description: 'Old App page route from spaces aliases list.' },
      { flags: '--space <space-id>', description: 'Live Space the old link should open.' },
      { flags: '--expected-space <space-id>', description: 'Space the link opens now; the change is refused if it moved since you listed it.' },
      { flags: '--selection-param <name>', description: 'Declared view parameter that receives the old page selection, if any.' },
      { flags: '--request-id <key>', description: 'Stable intent key; reuse it unchanged when retrying this change.' },
      { flags: '--dry-run', description: 'Check authority and the new Space without changing the link.' },
    ] },
    examples: ['notis spaces aliases repoint --legacy-id <app-id> --route pages --space <space-id> --expected-space <binned-space-id> --request-id repoint-pages --dry-run'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/legacy-alias' },
    handler(ctx) {
      if (!ctx.options.legacyId) throw usageError('Pass the old App ID with --legacy-id <id>.');
      if (typeof ctx.options.route !== 'string') throw usageError('Pass the old App page with --route <slug>.');
      if (!ctx.options.space) throw usageError('Pass the Space the old link should open with --space <space-id>.');
      const body = { kind: 'app', legacy_id: ctx.options.legacyId, route_slug: ctx.options.route, space_id: ctx.options.space,
        request_id: requestId(ctx), dry_run: Boolean(ctx.options.dryRun) };
      if (ctx.options.expectedSpace) body.expected_space_id = ctx.options.expectedSpace;
      if (ctx.options.selectionParam) body.selection_param = ctx.options.selectionParam;
      return remote(ctx, 'legacy-alias', { body });
    },
  },
  {
    command_path: ['spaces', 'pull'], summary: 'Pull one editable Space source snapshot, its resource list and its Skill folders into an empty directory.',
    when_to_use: `Edit a Space you can administer: the source, its links (${RESOURCES_FILE}) and every editable linked Skill (${SKILLS_DIR}/<alias>/) arrive together, with a local lock file so a later deploy sends only what you changed.`,
    args_schema: { arguments: [idArgument, { token: '[dir]', key: 'dir', description: 'New or empty destination directory (defaults to the Space ID).' }],
      options: [{ flags: '--revision <number>', description: 'Exact published source revision; defaults to the current one.' }] },
    examples: ['notis spaces pull <space-id> ./space-source'], mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/source' },
    async handler(ctx) {
      const requestedRevision = ctx.options.revision === undefined ? null : revision(ctx);
      const sourceLink = { space_id: ctx.args.spaceId, api_base: ctx.runtime.apiBase.replace(/\/$/, '') };
      let databaseStructures, authoringOverrides;
      const result = await pullAppSource({ targetDir: resolve(ctx.args.dir || ctx.args.spaceId), force: false,
        sourceLink, version: requestedRevision || 'latest',
        async downloadSource() {
          const query = new URLSearchParams({ space_id: ctx.args.spaceId, format: 'archive',
            ...(requestedRevision === null ? {} : { revision: String(requestedRevision) }) });
          const source = (await httpRequest({ runtime: ctx.runtime, method: 'GET',
            path: `/portal_spaces/source?${query}`, spacesProtocol: true })).payload;
          if (source?.space_id !== ctx.args.spaceId || source.archive_format !== 'tar-gzip-v1'
            || typeof source.source_archive !== 'string' || !/^[a-f0-9]{64}$/.test(source.source_digest || '')) {
            throw usageError('The server did not return a verified Space source snapshot.');
          }
          const archiveBuffer = Buffer.from(source.source_archive, 'base64');
          if (archiveBuffer.toString('base64') !== source.source_archive
            || createHash('sha256').update(archiveBuffer).digest('hex') !== source.archive_sha256) {
            throw usageError('The downloaded Space source bytes do not match their fingerprint.');
          }
          sourceLink.source_digest = source.source_digest;
          sourceLink.local_key = source.manifest?.local_key;
          databaseStructures = source.database_structures;
          authoringOverrides = source.authoring_overrides;
          return { archiveBuffer, revision: source.revision };
        } });
      const authoringFiles = refreshSpaceAuthoring(result.projectDir, sourceLink.local_key, { databaseStructures, authoringOverrides });
      const materialized = await materializeSpaceLinks(ctx, { projectDir: result.projectDir, spaceId: ctx.args.spaceId, sourceRevision: result.version });
      const skipped = materialized.skipped.map((entry) => `${entry.alias} (${entry.reason})`);
      const refreshed = refreshPulledSdk(result.projectDir);
      return ctx.output.emitSuccess({ command: 'spaces pull',
        data: { ...result, space_id: ctx.args.spaceId, ...materialized, authoring_projection_files: authoringFiles, sdk: refreshed.sdk },
        humanSummary: `Pulled source revision ${result.version} into ${result.projectDir}: ${materialized.links.length} linked resources in ${RESOURCES_FILE}, `
          + `${materialized.skills.length} Skill folders under ${SKILLS_DIR}/.${skipped.length ? ` Listed without a folder: ${skipped.join(', ')}.` : ''}`
          + refreshed.notes.map((note) => ` ${note}`).join(''),
        warnings: [...(skipped.length ? [`Skills listed without an editable folder: ${skipped.join(', ')}.`] : []), ...refreshed.warnings] });
    },
  },
  ...['verify', 'preview', 'deploy'].map(operation => ({
    command_path: ['spaces', operation],
    summary: operation === 'verify' ? 'Render one frozen Space with offline fixtures and validate its current action authorizations.'
      : operation === 'preview' ? 'Seal a checked unpublished revision of the same Space and return its authenticated preview link.'
      : 'Publish one built Space with a retry-safe, independent source revision.',
    when_to_use: operation === 'verify' ? 'Check immutable build bytes and authoring compatibility without executing actions or publishing.'
      : operation === 'preview' ? 'Review a checked candidate using current Editor access without changing live source or cloning the Space.'
        : 'Update only the selected existing Space; this does not publish to the Store or change siblings.',
    args_schema: { arguments: [{ token: '[dir]', key: 'dir', description: 'Source workspace (default current directory).' }],
      options: [{ flags: '--space <key>', description: 'Exact source key from the workspace index. Optional when the workspace holds one Space.' },
        { flags: '--space-id <id>', description: 'Exact existing destination Space. Optional in a pulled workspace: the Space it was pulled from.' },
        { flags: '--reuse-grants <json>', description: 'Explicit action-key to saved-grant-ID map. Otherwise your own connections are used.' },
        { flags: '--reuse-grants-only', description: 'Never authorize new actions. Reuse only the supplied saved grants; other declarations remain unavailable. Requires existing bound databases.' },
        ...(operation !== 'verify' ? [requestOption, { flags: '--dry-run', description: 'Validate without uploading or publishing.' }] : [])] },
    examples: [`notis spaces ${operation} . --space overview --space-id <space-id>${operation !== 'verify' ? ' --request-id release-1' : ''}`],
    mutates: operation !== 'verify', idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: operation === 'deploy' ? '/portal_spaces/source-publish'
      : operation === 'preview' ? '/portal_spaces/source-stage' : '/portal_spaces/source-verify' },
    handler: ctx => sourceRelease(ctx, operation !== 'verify', operation === 'preview'),
  })),
  ...['promote', 'abandon'].map(operation => ({
    command_path: ['spaces', operation],
    summary: operation === 'promote' ? 'Publish the exact sealed Space revision, with its pending Skill and link changes, after current permission and concurrency checks.'
      : 'Close an unpublished Space preview without changing its live source, Skills or links, or deleting action history.',
    when_to_use: operation === 'promote' ? 'Finish a reviewed preview without rebuilding or substituting a different candidate. The Skill edits, new Skills and list changes the preview carried go live in the same transaction.'
      : 'Stop using a candidate while preserving live source and completed effects.',
    args_schema: { arguments: [{ token: '<release-id>', key: 'releaseId', description: 'Exact immutable release ID returned by spaces preview.' },
      ...(operation === 'promote' ? [{ token: '[dir]', key: 'dir', description: 'The pulled workspace of this Space; its lock file and resources.json then record what went live.' }] : [])] },
    examples: [`notis spaces ${operation} <release-id>`], mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: `/portal_spaces/source-${operation}` },
    async handler(ctx) {
      const result = await httpRequest({ runtime: ctx.runtime, method: 'POST', path: `/portal_spaces/source-${operation}`,
        body: { release_id: ctx.args.releaseId }, spacesProtocol: true });
      if (operation === 'promote' && ctx.args.dir) {
        const directory = resolveProjectDir(ctx.args.dir);
        const lock = readSpaceLock(directory);
        if (lock && result.payload?.space_id && lock.space_id !== result.payload.space_id) {
          throw usageError(`${directory} was pulled from Space ${lock.space_id}, not from the promoted Space.`);
        }
        if (lock) recordPublication(directory, { lock, folders: collectSkillFolders(directory) }, result.payload);
      }
      return ctx.output.emitSuccess({ command: ctx.spec.command_path.join(' '), data: result.payload,
        humanSummary: operation === 'promote' && result.payload?.published_revision !== undefined
          ? `Published revision ${result.payload.published_revision}${result.payload.replayed ? ' (confirmed retry)' : ''}.${describeAppliedChanges(result.payload)}`
          : JSON.stringify(result.payload, null, 2),
        meta: { mutating: true, request_id: result.requestId } });
    },
  })),
  {
    command_path: ['spaces', 'list'], summary: 'List Spaces currently available to your account.',
    when_to_use: 'Discover accessible Spaces without exposing an issuer-wide resource catalogue.',
    args_schema: {}, examples: ['notis spaces list'], mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/list' },
    handler: ctx => remote(ctx, 'list', { method: 'GET' }),
  },
  {
    command_path: ['spaces', 'get'], summary: 'Read one accessible Space and its scoped resources.',
    when_to_use: 'Inspect the current published revision and named capabilities before executing.',
    args_schema: { arguments: [idArgument], options: [recordOption] },
    examples: ['notis spaces get <space-id>'], mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/get' },
    handler: ctx => remote(ctx, 'get', { method: 'GET', query: { space_id: ctx.args.spaceId, document_id: ctx.options.record } }),
  },
  {
    command_path: ['spaces', 'action'], summary: 'Execute a declared action using its saved authorization.',
    when_to_use: 'Use Space capabilities as the actual actor, with the saved issuer connection and payer.',
    args_schema: { arguments: [idArgument, { token: '<action-id>', key: 'actionId', description: 'Declared action key.' }],
      options: [{ flags: '--revision <number>', description: 'Exact published source revision.' },
        { flags: '--preview-release <id>', description: 'Exact sealed candidate ID; requires current Editor access.' },
        { flags: '--schema-revision <number>', description: 'Native schema revision; required for native row writes.' },
        { flags: '--inputs <json>', description: 'Declared action input values; defaults to {}.' }, recordOption, requestOption,
        { flags: '--dry-run', description: 'Validate current access and action inputs without executing or billing.' }] },
    examples: ['notis spaces action <space-id> refresh --revision 1 --inputs \'{}\' --request-id refresh-1 --dry-run'],
    mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/action' },
    handler: ctx => remote(ctx, 'action', { body: { space_id: ctx.args.spaceId, action_id: ctx.args.actionId,
      revision: revision(ctx), inputs: object(ctx.options.inputs || '{}', '--inputs'), request_id: requestId(ctx),
      ...(ctx.options.previewRelease ? { preview_release_id: ctx.options.previewRelease } : {}),
      document_id: ctx.options.record, schema_revision: schemaRevision(ctx), dry_run: Boolean(ctx.options.dryRun) } }),
  },
  {
    command_path: ['spaces', 'viewer-read'], summary: 'Run one declared viewer read as yourself.',
    when_to_use: 'Check what an explorer Space shows you: the databases or Skills you can open, with your own access and never an issuer grant.',
    args_schema: { arguments: [idArgument, { token: '<operation>', key: 'operation',
      description: 'list_databases, get_database, query_database, list_skills, get_skill or read_usage.' }],
      options: [{ flags: '--revision <number>', description: 'Exact published source revision.' },
        { flags: '--preview-release <id>', description: 'Exact sealed candidate ID; requires current Editor access.' },
        { flags: '--input <json>', description: 'Read input, e.g. {"database_id":"<id>"}; defaults to {}.' }, recordOption] },
    examples: ['notis spaces viewer-read <space-id> list_databases --revision 3',
      'notis spaces viewer-read <space-id> query_database --revision 3 --input \'{"database_id":"<id>","request":{"page_size":20}}\''],
    mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/viewer-read' },
    handler: ctx => remote(ctx, 'viewer-read', { body: { space_id: ctx.args.spaceId, operation: ctx.args.operation,
      revision: revision(ctx), input: object(ctx.options.input || '{}', '--input'), document_id: ctx.options.record,
      ...(ctx.options.previewRelease ? { preview_release_id: ctx.options.previewRelease } : {}) } }),
  },
  {
    command_path: ['spaces', 'grants', 'list'], summary: 'Inspect authorization records for a Space you can edit.',
    when_to_use: 'Inspect issuers and exact constraints without exposing connection secrets.',
    args_schema: { arguments: [idArgument], options: [recordOption] }, examples: ['notis spaces grants list <space-id>'],
    mutates: false, idempotent: true, require_auth: true, backend_call: { type: 'http', path: '/portal_spaces/grants' },
    handler: ctx => remote(ctx, 'grants', { method: 'GET', query: { space_id: ctx.args.spaceId, document_id: ctx.options.record } }),
  },
  {
    command_path: ['spaces', 'grants', 'create'], summary: 'Authorize an exact template using your current connection.',
    when_to_use: 'Create a Space-bound authorization; the server resolves the signed-in issuer connection.',
    args_schema: { arguments: [idArgument], options: [{ flags: '--template <file>', description: 'Canonical action template JSON file.' },
      recordOption, requestOption, { flags: '--dry-run', description: 'Validate the template and Editor access without creating a grant.' }] },
    examples: ['notis spaces grants create <space-id> --template action.json --request-id grant-1 --dry-run'],
    mutates: true, idempotent: true, require_auth: true, backend_call: { type: 'http', path: '/portal_spaces/grant-authorize' },
    handler(ctx) {
      if (!ctx.options.template) throw usageError('Pass --template <file> with the canonical action template.');
      return remote(ctx, 'grant-authorize', { body: { space_id: ctx.args.spaceId, request_id: requestId(ctx),
        template: object(readFileSync(resolve(ctx.options.template), 'utf8'), '--template'),
        document_id: ctx.options.record, dry_run: Boolean(ctx.options.dryRun) } });
    },
  },
  {
    command_path: ['spaces', 'grants', 'revoke'], summary: 'Revoke one saved Space authorization.',
    when_to_use: 'Stop future dispatches for an authorization you issued or can administer.',
    args_schema: { arguments: [{ token: '<grant-id>', key: 'grantId', description: 'Exact grant ID from grants list.' }] },
    examples: ['notis spaces grants revoke <grant-id>'], mutates: true, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/grant-revoke' },
    handler: ctx => remote(ctx, 'grant-revoke', { body: { grant_id: ctx.args.grantId } }),
  },
  {
    command_path: ['spaces', 'store', 'list'], summary: 'List Space Store listings you can see.',
    when_to_use: 'Find Space templates published to your team or approved for everyone, and your own listings.',
    args_schema: { options: [{ flags: '--channel <team|public>', description: 'Only one channel.' }] },
    examples: ['notis spaces store list --channel team'], mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/store-listings' },
    handler: ctx => remote(ctx, 'store-listings', { method: 'GET', query: { channel: ctx.options.channel } }),
  },
  {
    command_path: ['spaces', 'store', 'get'], summary: 'Read one Store listing with its versions and your installs.',
    when_to_use: 'Check what a listing contains, its review state and whether your copies have an update.',
    args_schema: { arguments: [{ token: '<listing-id>', key: 'listingId', description: 'Exact listing ID.' }] },
    examples: ['notis spaces store get <listing-id>'], mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/store-listing' },
    handler: ctx => remote(ctx, 'store-listing', { method: 'GET', query: { listing_id: ctx.args.listingId } }),
  },
  {
    command_path: ['spaces', 'store', 'installs'], summary: 'List the Spaces you installed from the Store.',
    when_to_use: 'See which installed copies have an update or conflicts to resolve.',
    args_schema: {}, examples: ['notis spaces store installs'], mutates: false, idempotent: true, require_auth: true,
    backend_call: { type: 'http', path: '/portal_spaces/store-installs' },
    handler: ctx => remote(ctx, 'store-installs', { method: 'GET' }),
  },
  {
    command_path: ['spaces', 'store', 'check'], summary: 'Check a Store listing, or the update of an installed copy, before installing it.',
    when_to_use: 'Always before store install or store update: it returns the risks in plain words, a recommendation, the trust line of a Space shared by link and a receipt valid one hour. Tell the person, wait for their yes, then install with --receipt and --confirmed.',
    args_schema: { arguments: [{ token: '<listing-id>', key: 'listingId', description: 'Exact listing ID.' }],
      options: [{ flags: '--install <install-id>', description: 'Check only what the update of this installed copy changes.' },
        { flags: '--locale <en|fr>', description: "The person's language for the risks and the trust line." }] },
    examples: ['notis spaces store check <listing-id>', 'notis spaces store check <listing-id> --install <install-id> --locale fr'],
    mutates: true, idempotent: false, require_auth: true, backend_call: { type: 'http', path: '/portal_spaces/store-check' },
    handler(ctx) {
      if (ctx.options.locale && !['en', 'fr'].includes(ctx.options.locale)) throw usageError('Pass --locale en or --locale fr.');
      return remote(ctx, 'store-check', { minTimeoutMs: STORE_COPY_TIMEOUT_MS, body: { listing_id: ctx.args.listingId,
        ...(ctx.options.install ? { install_id: ctx.options.install } : {}),
        ...(ctx.options.locale ? { locale: ctx.options.locale } : {}) } });
    },
  },
  {
    command_path: ['spaces', 'store', 'publish'], summary: 'Publish what a Space\'s source lists in store.ships as the next Store version.',
    when_to_use: 'Share a Space you own as an installable template: link and team listings publish at once, public ones wait for review. A link listing never shows in the Store; only people with its link see it. Only what the root\'s defineSpace lists in store: { ships: { <source key>: [<alias>, ...] } } ships; every other sub-Space and linked item stays private, and publishing (an update of an existing listing included) is refused until that list is deployed. The result (and --dry-run) names what ships and what stays private under ships. Notis runs the same safety scan and Owner check as the submission page and explains any refusal, including a shipped view that reads or writes a database that stays private.',
    args_schema: { arguments: [idArgument], options: [{ flags: '--channel <link|team|public>', description: 'Where to publish: anyone with the link, your team or everyone.' },
      { flags: '--metadata <json>', description: 'Listing name, tagline, description, category, icon, accent.' },
      { flags: '--starter <json>', description: 'Starter row IDs per database ({"<database-id>":["<record-key>"]}).' },
      { flags: '--notes <text>', description: 'Release notes for this version.' },
      requestOption, { flags: '--dry-run', description: 'Show what ships and stays private, the package counts and the review diff without publishing.' }] },
    examples: ['notis spaces store publish <space-id> --channel team --request-id publish-1 --dry-run',
      'notis spaces store publish <space-id> --channel link --request-id share-link-1'],
    mutates: true, idempotent: true, require_auth: true, backend_call: { type: 'http', path: '/portal_spaces/store-publish' },
    handler(ctx) {
      if (!['link', 'team', 'public'].includes(ctx.options.channel)) throw usageError('Pass --channel link, --channel team or --channel public.');
      return remote(ctx, 'store-publish', { minTimeoutMs: STORE_COPY_TIMEOUT_MS, body: { space_id: ctx.args.spaceId, channel: ctx.options.channel, request_id: requestId(ctx),
        ...(ctx.options.metadata ? { metadata: object(ctx.options.metadata, '--metadata') } : {}),
        ...(ctx.options.starter ? { starter: object(ctx.options.starter, '--starter') } : {}),
        ...(ctx.options.notes ? { notes: ctx.options.notes } : {}), dry_run: Boolean(ctx.options.dryRun) } });
    },
  },
  {
    command_path: ['spaces', 'store', 'install'], summary: 'Install a Store listing as your own independent copy.',
    when_to_use: 'Add a published Space template to your account after store check and the person\'s yes; your copy keeps your changes on later updates and its automations arrive paused.',
    args_schema: { arguments: [{ token: '<listing-id>', key: 'listingId', description: 'Exact listing ID.' }],
      options: [{ flags: '--name <name>', description: 'Name of the installed top Space.' },
        { flags: '--parent <space-id>', description: 'Install under one of your Spaces.' },
        receiptOption, confirmedOption,
        requestOption, { flags: '--dry-run', description: 'Show what the copy contains without installing.' }] },
    examples: ['notis spaces store install <listing-id> --request-id install-1 --receipt <receipt-id> --confirmed'],
    mutates: true, idempotent: true, require_auth: true, backend_call: { type: 'http', path: '/portal_spaces/store-install' },
    handler: ctx => remote(ctx, 'store-install', { minTimeoutMs: STORE_COPY_TIMEOUT_MS, body: { listing_id: ctx.args.listingId, request_id: requestId(ctx),
      ...(ctx.options.name ? { name: ctx.options.name } : {}), ...(ctx.options.parent ? { parent_space_id: ctx.options.parent } : {}),
      ...checkedBody(ctx), dry_run: Boolean(ctx.options.dryRun) } }),
  },
  {
    command_path: ['spaces', 'store', 'update'], summary: 'Update an installed copy, keeping your changes, or resolve its conflicts.',
    when_to_use: 'Take a newer Store version: unchanged parts update, your edits stay, and parts both sides changed become conflicts you resolve.',
    args_schema: { arguments: [{ token: '<install-id>', key: 'installId', description: 'Exact install ID from store installs.' }],
      options: [{ flags: '--resolve <json>', description: 'Per conflict key: "keep_mine" or "take_theirs".' },
        receiptOption, confirmedOption,
        requestOption, { flags: '--dry-run', description: 'Show the three-way plan without changing anything.' }] },
    examples: ['notis spaces store update <install-id> --request-id update-1 --dry-run',
      'notis spaces store update <install-id> --request-id update-1 --receipt <receipt-id> --confirmed',
      'notis spaces store update <install-id> --resolve \'{"skill:<key>":"keep_mine"}\' --request-id resolve-1'],
    mutates: true, idempotent: true, require_auth: true, backend_call: { type: 'http', path: '/portal_spaces/store-update' },
    handler: ctx => remote(ctx, 'store-update', { minTimeoutMs: STORE_COPY_TIMEOUT_MS, body: { install_id: ctx.args.installId, request_id: requestId(ctx),
      ...(ctx.options.resolve ? { resolution: object(ctx.options.resolve, '--resolve') } : {}), ...checkedBody(ctx),
      dry_run: Boolean(ctx.options.dryRun) } }),
  },
  {
    command_path: ['spaces', 'store', 'unpublish'], summary: 'Stop new installs of a Store listing.',
    when_to_use: 'Withdraw a listing: existing copies keep working and a version waiting for review is withdrawn.',
    args_schema: { arguments: [{ token: '<listing-id>', key: 'listingId', description: 'Exact listing ID.' }], options: [requestOption] },
    examples: ['notis spaces store unpublish <listing-id> --request-id unpublish-1'],
    mutates: true, idempotent: true, require_auth: true, backend_call: { type: 'http', path: '/portal_spaces/store-unpublish' },
    handler: ctx => remote(ctx, 'store-unpublish', { body: { listing_id: ctx.args.listingId, request_id: requestId(ctx) } }),
  },
  {
    command_path: ['spaces', 'store', 'review-queue'], summary: 'List Store review submissions waiting for an operator decision or already decided.',
    when_to_use: 'Notis Store operators only: inspect pending public Store reviews (or completed history with --history) with their current revision and staged recommendation.',
    args_schema: { options: [
      { flags: '--history', description: 'Read decided Store reviews instead of the pending queue.' },
      { flags: '--offset <n>', description: 'Pagination offset from next_offset.' },
    ] },
    examples: ['notis spaces store review-queue', 'notis spaces store review-queue --history --offset 25'],
    mutates: false, idempotent: true, require_auth: true, backend_call: { type: 'http', path: '/portal_spaces/store-operator-review' },
    handler(ctx) {
      const tab = ctx.options.history ? 'history' : 'queue';
      const offset = ctx.options.offset !== undefined ? String(ctx.options.offset) : '0';
      if (!/^\d{1,6}$/.test(offset)) throw usageError('Pass a non-negative integer for --offset.');
      return remote(ctx, 'store-operator-review', { method: 'GET', query: { tab, offset } });
    },
  },
  {
    command_path: ['spaces', 'store', 'review-decide'], summary: 'Approve or reject a reviewed public Store submission (Store operators only).',
    when_to_use: 'Notis Store operators only: commit approve or reject on a submission awaiting decision using its exact updated_at revision.',
    args_schema: { arguments: [{ token: '<submission-id>', key: 'submissionId', description: 'Exact Store submission ID.' }],
      options: [
        { flags: '--decision <approve|reject>', description: 'Decision to commit: approve or reject.' },
        { flags: '--revision <iso>', description: 'Exact updated_at timestamp of the reviewed submission.' },
        { flags: '--summary <text>', description: 'Publisher feedback (required when --decision reject).' },
      ] },
    examples: ['notis spaces store review-decide <submission-id> --decision approve --revision <updated_at>',
      'notis spaces store review-decide <submission-id> --decision reject --revision <updated_at> --summary "Fix missing delete button."'],
    mutates: true, idempotent: true, require_auth: true, backend_call: { type: 'http', path: '/portal_spaces/store-operator-decide' },
    handler(ctx) {
      if (!['approve', 'reject'].includes(ctx.options.decision)) throw usageError('Pass --decision approve or --decision reject.');
      if (!ctx.options.revision || !String(ctx.options.revision).trim()) throw usageError('Pass --revision <updated_at> from the current Store review.');
      if (ctx.options.decision === 'reject' && (!ctx.options.summary || !String(ctx.options.summary).trim())) {
        throw usageError('Pass --summary <text> with the rejection feedback.');
      }
      return remote(ctx, 'store-operator-decide', { minTimeoutMs: STORE_COPY_TIMEOUT_MS, body: {
        submission_id: ctx.args.submissionId, decision: ctx.options.decision,
        summary: ctx.options.decision === 'reject' ? String(ctx.options.summary) : null,
        revision: String(ctx.options.revision),
      } });
    },
  },
  {
    command_path: ['spaces', 'store', 'submit'], summary: 'Submit a prepared Store submission to public review, team, or link channel.',
    when_to_use: 'Publish a prepared submission (from store_prepare / store_submission_update) once can_publish is true; public submissions automatically start the Store review run.',
    args_schema: { arguments: [{ token: '<submission-id>', key: 'submissionId', description: 'Exact prepared Store submission ID.' }],
      options: [
        { flags: '--channel <public|team|link>', description: 'Target channel: public, team or link.' },
        { flags: '--team-id <id>', description: 'Team ID when publishing to --channel team.' },
        { flags: '--notes <text>', description: 'Release notes for this Store version.' },
        requestOption,
      ] },
    examples: ['notis spaces store submit <submission-id> --channel public --request-id submit-v9'],
    mutates: true, idempotent: true, require_auth: true, backend_call: { type: 'http', path: '/portal_spaces/store-submission-publish' },
    handler(ctx) {
      if (!['public', 'team', 'link'].includes(ctx.options.channel)) throw usageError('Pass --channel public, --channel team or --channel link.');
      return remote(ctx, 'store-submission-publish', { minTimeoutMs: STORE_COPY_TIMEOUT_MS, body: {
        submission_id: ctx.args.submissionId, channel: ctx.options.channel, request_id: requestId(ctx),
        ...(ctx.options.teamId ? { team_id: ctx.options.teamId } : {}),
        ...(ctx.options.notes !== undefined ? { notes: ctx.options.notes } : {}),
      } });
    },
  },
  {
    command_path: ['spaces', 'build'],
    summary: 'Build one independent Space and save its frozen source/artifact snapshot.',
    when_to_use: 'Prepare a selected Space for verification without publishing it or changing siblings.',
    args_schema: { arguments: [{ token: '[dir]', key: 'dir', description: 'Source workspace (default current directory).' }],
      options: [{ flags: '--space <key>', description: 'Exact source key from the workspace Space index. Optional when the workspace holds one Space.' }] },
    examples: ['notis spaces build . --space overview'],
    mutates: true, idempotent: true, require_auth: false,
    backend_call: { type: 'local', name: 'space_build' },
    async handler(ctx) {
      const { directory, key } = await selected(ctx);
      // A folder with no packages yet (a copy, a fresh clone) installs them once here, never asking for a separate npm ci.
      const result = await buildSpaceArtifact(directory, key, { stdio: ctx.output.isMachineMode() ? 'pipe' : 'inherit', installDependencies: true,
        installLog: message => ctx.output.emitProgress?.({ phase: 'install', message }) });
      const installed = result.installed_dependencies;
      return ctx.output.emitSuccess({ command: 'spaces build', data: result,
        humanSummary: `${installed ? `Installed this Space's packages (${installed.command}, ${installed.seconds} s). ` : ''}Built ${key}; no Space was published.` });
    },
  },
  {
    command_path: ['spaces', 'inspect'],
    summary: 'Inspect one local Space definition and its declared capabilities.',
    when_to_use: 'Read the selected source definition without loading sibling definitions or account resources.',
    args_schema: { arguments: [{ token: '[dir]', key: 'dir', description: 'Source workspace (default current directory).' }],
      options: [{ flags: '--space <key>', description: 'Exact source key from the workspace Space index. Optional when the workspace holds one Space.' }] },
    examples: ['notis spaces inspect . --space overview'],
    mutates: false, idempotent: true, require_auth: false,
    backend_call: { type: 'local', name: 'space_source_inspect' },
    async handler(ctx) {
      const { directory, key } = await selected(ctx);
      const selection = await loadSelectedSpace(directory, key);
      return ctx.output.emitSuccess({ command: 'spaces inspect', data: { key, definition: selection.definition, definition_path: selection.definitionPath },
        humanSummary: `${selection.definition.name} (${key})` });
    },
  },
];
