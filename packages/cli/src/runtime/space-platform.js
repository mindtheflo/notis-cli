/** One authoring project, one selected immutable Space release at a time. */
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { appFilesDigest, buildArtifact, collectSourceFiles, freezeSourceWorkspace, prepareAppRelease, prepareSelectedBuild, saveSelectedBuild, syncSpaceSdk } from './app-platform.js';
import { validateProjectBoundary, validateProjectDesign, validateSourceDesign } from './app-boundary-validator.js';
import { checkStoreShips, collectSelectedSpaceSource, loadSelectedSpace, storeManifest } from './space-source.js';
import { collectionSidebarManifest, viewManifestFields } from './space-view-manifest.js';
import { editorsOnlySummary, manifestActions, manifestResources } from './space-audience.js';
import { usageError } from './errors.js';
import { assertSourceRoot } from './source-root.js';
import { ensureSpaceDependencies } from './space-dependencies.js';
import { buildSpaceFunctions, functionManifestFields } from './space-functions.js';
import { buildSpaceWidgets, widgetManifestFields } from './space-widgets.js';

const SPACE_ICON = /^(phosphor:[a-z0-9]+(-[a-z0-9]+)*|https:\/\/\S{1,2000})$/;

/** Publication requires a chosen icon: the manifest carries an empty one until the agent sets it. */
export function requireSpaceIcon(manifest, key) {
  if (typeof manifest?.icon === 'string' && SPACE_ICON.test(manifest.icon.trim())) return;
  throw usageError(`Set icon in the ${key} Space's space.config.ts before deploying: a Phosphor icon that fits what the Space is about, `
    + "written 'phosphor:<kebab-name>' (for example 'phosphor:calendar-check'), or an https image URL. Nothing was published.");
}

export function generateSpaceManifest(selection) {
  const definition = selection.definition;
  const editorsOnly = editorsOnlySummary(definition);
  // A record Site pins the entire wire collection. Sidebar preferences (`where`,
  // `groupBy`, `openChildSpace`) must never change that pin, even on an already published Site.
  const { where, groupBy, openChildSpace, ...collection } = definition.collection || {};
  const collectionSidebar = collectionSidebarManifest({ groupBy, openChildSpace });
  return { schema: 'notis-space/v1', kind: selection.entry ? 'presentation' : 'container', local_key: selection.key,
    name: definition.name, description: definition.description || '', icon: definition.icon || '', accent: definition.accent || null,
    // Editor-only markers never ride on the copied items: the one editors_only key below carries them.
    resources: manifestResources(definition.resources), actions: manifestActions(definition.actions),
    ...(definition.navigation ? { navigation: definition.navigation } : {}),
    // Absent when none, so manifests without viewer reads stay byte-identical.
    ...(definition.viewerReads?.length ? { viewer_reads: [...definition.viewerReads].sort() } : {}),
    // Absent when undeclared, for the same reason.
    ...(definition.cloudComputer ? { cloud_computer: definition.cloudComputer } : {}),
    // Vault keys this Space declares (SPC-134..139); absent when undeclared.
    ...(definition.keys && Object.keys(definition.keys).length ? { keys: definition.keys } : {}),
    // Agents its database changes wake; absent when undeclared.
    ...(definition.agents?.length ? { agents: definition.agents } : {}),
    // Live items agents attach to threads; absent when undeclared.
    ...(definition.threadItems && Object.keys(definition.threadItems).length ? { thread_items: definition.threadItems } : {}),
    // Server functions and what runs them; each absent when undeclared. Handler paths stay in the source.
    ...functionManifestFields(definition),
    // Native iOS widgets; absent when undeclared. Entry paths stay in the source.
    ...widgetManifestFields(definition),
    // Absent when nothing is editor-only (SPC-073: unmarked means public).
    ...(editorsOnly ? { editors_only: editorsOnly } : {}),
    // What ships to the Store (SPC-150); absent when undeclared, so existing manifests stay byte-identical.
    ...(definition.store ? { store: storeManifest(definition.store) } : {}),
    readable_context: definition.readableContext || '', collection: definition.collection ? collection : null,
    ...(where !== undefined ? { collection_where: where } : {}),
    ...(collectionSidebar !== undefined ? { collection_sidebar: collectionSidebar } : {}),
    // V4 declarations are mandatory for every presentation; the wire schema stays v1.
    ...viewManifestFields(definition, { entry: selection.entry, resources: definition.resources || {} }),
    ...(selection.entry ? { presentation: { export_name: 'SpaceView' }, bundle: { js: 'bundle/app.js', css: 'bundle/app.css' } } : {}),
  };
}

function prepareSelectedArtifact(projectDir, selection, { designBar = 'enforce', log = null } = {}) {
  validateProjectBoundary(projectDir);
  // Spaces render inside the Notis host: the app rules plus the Space-only ones. Only the
  // render boundary check (portal/scripts/spaces-boundary) reports instead of refusing, so it
  // can still draw a published Space whose source predates a design rule.
  validateProjectDesign(projectDir, { profile: 'space', enforce: designBar !== 'report', log });
  const entryPath = join(projectDir, '.notis/_entry.tsx');
  const manifestPath = join(projectDir, '.notis/output/manifest.json');
  mkdirSync(dirname(entryPath), { recursive: true });
  mkdirSync(dirname(manifestPath), { recursive: true });
  if (selection.entry) {
    const reference = path => JSON.stringify('./' + relative(dirname(entryPath), join(projectDir, path)).replaceAll('\\', '/'));
    const lines = [`export { default as SpaceView } from ${reference(selection.entry)};`];
    if (selection.layout) lines.push(`export { default as __AppShell } from ${reference(selection.layout)};`);
    if (selection.markdown) lines.push(`export { default as SpaceMarkdown } from ${reference(selection.markdown)};`);
    writeFileSync(entryPath, lines.join('\n') + '\n');
  }
  writeFileSync(manifestPath, JSON.stringify(generateSpaceManifest(selection), null, 2) + '\n');
}

// The SDK modules a Space host provides (packages/sdk/src/runtimeModules.ts;
// test/space-host-sdk.test.js keeps the two lists equal).
export const SPACE_HOST_SDK_MODULES = Object.freeze(['@notis/sdk', '@notis/sdk/ui']);
const SDK_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])(@notis\/sdk(?:\/[^"'\s]*)?)\1/g;

/**
 * A Space bundle imports the SDK from its host and never carries SDK code.
 * Refuses a bundle that contains SDK internals (their `notis.sdk.*` registry
 * keys) or imports an SDK entry the host does not provide.
 */
export function assertSpaceBundleUsesHostSdk(source) {
  if (/["']notis\.sdk\./.test(source)) {
    throw usageError('This Space bundle contains Notis SDK code. Spaces import @notis/sdk from the Notis host; reinstall the CLI and build again.');
  }
  const foreign = [...new Set([...source.matchAll(SDK_IMPORT)].map(match => match[2]))]
    .filter(specifier => !SPACE_HOST_SDK_MODULES.includes(specifier));
  if (foreign.length) {
    throw usageError(`This Space imports ${foreign.join(', ')}, which the Notis host does not provide. Use ${SPACE_HOST_SDK_MODULES.join(' or ')}.`);
  }
}

async function finalizeSelectedArtifact(projectDir, selection) {
  // The handlers of this Space's functions, as one module of their own next to the page bundle.
  await buildSpaceFunctions(projectDir, selection?.functionHandlers);
  // The renderers of this Space's iOS widgets, as one ES2020 IIFE module for JavaScriptCore.
  await buildSpaceWidgets(projectDir, selection?.widgetEntries);
  const manifestPath = join(projectDir, '.notis/output/manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.bundle?.js) assertSpaceBundleUsesHostSdk(readFileSync(join(projectDir, '.notis/output', manifest.bundle.js), 'utf8'));
  // A CSS-free Vite entry legitimately emits only JavaScript. Declare actual
  // output before the immutable build receipt, not a nonexistent stylesheet.
  if (manifest.bundle?.css && !existsSync(join(projectDir, '.notis/output', manifest.bundle.css))) {
    delete manifest.bundle.css;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  }
}

/**
 * Build from the selected source slice so CSS scans/config loaders cannot pull
 * in unshared sibling files. Staging resolves the original project's installed
 * dependencies; it is not another authoring project or dependency installation.
 * The existing pinned freeze/receipt code owns all staging writes and cleanup.
 */
export async function buildSpaceRelease(projectDir, selectedKey, { stdio = 'inherit', refreshSdk = true, runBuild, designBar = 'enforce', designLog = null,
  installDependencies = false, installLog } = {}) {
  projectDir = assertSourceRoot(projectDir);
  if (refreshSdk) syncSpaceSdk(projectDir);
  // After the SDK sync, so the install follows the lock file that sync keeps in step with the SDK.
  const installed = installDependencies ? ensureSpaceDependencies(projectDir, { log: installLog }) : null;
  const workspaceFilesHashBefore = appFilesDigest(collectSourceFiles(projectDir));
  const selection = await loadSelectedSpace(projectDir, selectedKey);
  // A shipped view never uses a database that stays private (SPC-152): refused before anything is built.
  await checkStoreShips(projectDir, selection);
  const sourceFiles = collectSelectedSpaceSource(projectDir, selection);
  const sourceHash = appFilesDigest(sourceFiles);
  const staging = freezeSourceWorkspace(projectDir, sourceFiles);
  let release;
  try {
    if (existsSync(join(projectDir, 'node_modules'))) {
      symlinkSync(join(projectDir, 'node_modules'), join(staging.projectDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    }
    const frozenSelection = await loadSelectedSpace(staging.projectDir, selectedKey);
    await buildArtifact(staging.projectDir, { stdio, refreshSdk: false, executable: Boolean(selection.entry),
      prepare: directory => prepareSelectedArtifact(directory, frozenSelection, { designBar, log: designLog }), finalize: directory => finalizeSelectedArtifact(directory, frozenSelection),
      ...(runBuild ? { runBuild } : {}) });
    if (workspaceFilesHashBefore !== appFilesDigest(collectSourceFiles(projectDir))) {
      const current = await loadSelectedSpace(projectDir, selectedKey);
      if (sourceHash !== appFilesDigest(collectSelectedSpaceSource(projectDir, current))) throw usageError('This Space source changed during the selected build. Build again.');
    }
    release = prepareAppRelease(staging.projectDir);
    const close = release.close;
    return { ...release, selectedKey, sourceHash, fixturePath: selection.fixturePath, ...(installed ? { installed } : {}),
      close() { try { close(); } finally { staging.close(); } } };
  } catch (error) {
    try { release?.close(); } finally { staging.close(); }
    throw error;
  }
}

export async function buildSpaceArtifact(projectDir, selectedKey, options) {
  const release = await buildSpaceRelease(projectDir, selectedKey, options);
  try {
    const receiptPath = saveSelectedBuild(projectDir, selectedKey, release);
    return { manifest: release.manifest, receiptPath, sourceHash: release.sourceHash, ...(release.installed ? { installed_dependencies: release.installed } : {}) };
  } finally { release.close(); }
}

const SQL_READ_HEADER = /^\/\* notis-postgres-read-v\d+ \*\/\n/;

/** Declared actions whose query starts with a SQL read header line (the server's requests_read). */
export function sqlReadActions(manifest) {
  return Object.fromEntries(Object.entries(manifest?.actions || {}).filter(([, template]) => {
    let query = template?.arguments?.query;
    if (query && typeof query === 'object') query = query.$literal ?? query.$sql?.parts?.[0];
    return typeof query === 'string' && SQL_READ_HEADER.test(query);
  }));
}

/**
 * Check every declared SQL read with the server's compiler before verification. A compiled read
 * passes unchanged; a header line and plain SELECT joins the release compiled, in memory only, so
 * the source keeps the plain query and each build compiles it to the same bytes. A refused read
 * stops here with the compiler's reason.
 */
export async function compileSpaceSqlReads(release, call) {
  const actions = sqlReadActions(release.manifest);
  if (!Object.keys(actions).length) return [];
  let response;
  try { response = await call('sql-reads', { actions }); }
  catch (error) {
    // A server from before this check: compiled reads go on to its own verification.
    if (error?.httpStatus !== 404) throw error;
    const plain = Object.values(actions).filter(template => !JSON.stringify(template.arguments.query).includes('/* guarded-relations:'));
    if (!plain.length) return [];
    throw usageError('This Notis server cannot compile SQL reads yet. Write each read compiled, or verify against a newer server.');
  }
  const compiled = response.payload?.actions || {};
  const names = Object.keys(compiled).filter(name => Object.hasOwn(actions, name));
  if (!names.length) return [];
  const manifest = { ...release.manifest, actions: { ...release.manifest.actions } };
  for (const name of names) manifest.actions[name] = compiled[name];
  release.manifest = manifest;
  release.files = { ...release.files, 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2), 'utf8').toString('base64') };
  return names;
}

export async function prepareSpaceRelease(projectDir, selectedKey) {
  const selection = await loadSelectedSpace(projectDir, selectedKey);
  const source = collectSelectedSpaceSource(projectDir, selection);
  const release = prepareSelectedBuild(projectDir, selectedKey, source);
  if (release.manifest?.schema !== 'notis-space/v1' || release.manifest.local_key !== selectedKey) {
    release.close(); throw usageError('The saved build belongs to a different Space.');
  }
  // Verify and deploy check the exact saved source the server will check again.
  try { validateSourceDesign(release.sourceFiles, { profile: 'space', encoding: 'base64' }); }
  catch (error) { release.close(); throw error; }
  return { ...release, fixturePath: selection.fixturePath };
}
