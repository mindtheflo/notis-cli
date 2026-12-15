import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { collectSelectedSpaceSource, loadSelectedSpace } from '../src/runtime/space-source.js';
import { loadAppConfig, prepareSelectedBuild } from '../src/runtime/app-platform.js';
import { buildSpaceArtifact, prepareSpaceRelease } from '../src/runtime/space-platform.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const VIEW_DECLARATION = `path:'contract',description:'A source contract fixture.',memory:{markdown:false,attachments:false,screenshot:false,snapshots:[]}`;

test('retired Site entry prefixes are available to ordinary Space views', async () => {
  const { validateViewPath } = await import('../src/runtime/space-view-manifest.js');
  for (const path of ['s', 'site', 's/detail', 'site/detail']) {
    assert.equal(validateViewPath(path), path);
  }
});

test('every presentation requires V4 declarations before build, with or without the version marker', async () => {
  const { viewManifestFields } = await import('../src/runtime/space-view-manifest.js');
  const valid = { name: 'Contract', path: 'contract', description: 'The selected fixture.',
    memory: {markdown:false,attachments:false,screenshot:false,snapshots:[]} };
  for (const version of [undefined, 2]) {
    const definition = { ...valid, ...(version === undefined ? {} : {specVersion:version}) };
    const fields = viewManifestFields(definition, {entry:'view.tsx',resources:{}});
    assert.equal(fields.path, 'contract');
    for (const field of ['path', 'description', 'memory']) {
      const missing = {...definition};delete missing[field];
      assert.throws(() => viewManifestFields(missing, {entry:'view.tsx',resources:{}}), new RegExp(`needs ${field}`));
    }
    for (const description of ['', ' ', '\n', 'x'.repeat(301)]) {
      assert.throws(() => viewManifestFields({...definition,description}, {entry:'view.tsx',resources:{}}), /description|Describe/);
    }
  }
  assert.deepEqual(viewManifestFields({name:'Container'}, {entry:null,resources:{}}), {});
  for (const [field,value] of Object.entries({params:{},shows:{},memory:valid.memory,chrome:'portal',markdown:'markdown.ts'})) {
    assert.throws(() => viewManifestFields({name:'Container',[field]:value}, {entry:null,resources:{}}), /container has no page/);
  }
  for (const version of [null, 1, true]) {
    assert.throws(() => viewManifestFields({...valid,specVersion:version}, {entry:'view.tsx',resources:{}}), /specVersion is 2/);
  }
  const root = fixture();
  try {
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'Undeclared',entry:'./view.tsx'};`);
    await assert.rejects(buildSpaceArtifact(root, 'a', {stdio:'pipe',refreshSdk:false}), /needs path, description, memory/);
    assert.equal(existsSync(join(root, '.notis/output/manifest.json')), false, 'No artifact is built from an undeclared view');
  } finally { rmSync(root, {recursive:true,force:true}); }
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'notis-space-source-'));
  for (const dir of ['spaces/a', 'spaces/b', 'shared', 'node_modules', 'private']) mkdirSync(join(root, dir), { recursive: true });
  symlinkSync(join(repo, 'packages/sdk/node_modules/typescript'), join(root, 'node_modules/typescript'), 'dir');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'space-source-fixture', type: 'module' }));
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { moduleResolution: 'bundler', module: 'ESNext', jsx: 'react-jsx' } }));
  writeFileSync(join(root, 'notis.config.ts'), `import { defineSpaces } from '@notis/sdk/config';
export default defineSpaces({ spaces: { a: { definition: 'spaces/a/space.config.ts' }, b: { definition: 'spaces/b/space.config.ts', parent: 'a' } } });`);
  writeFileSync(join(root, 'spaces/a/space.config.ts'), `import { defineSpace as space } from '@notis/sdk/config';
export default space({ name: 'A', ${VIEW_DECLARATION}, entry: './view.tsx', layout: '../../shared/layout.tsx' });`);
  writeFileSync(join(root, 'spaces/a/view.tsx'), `import type { Value } from '../../shared/value'; import '../../shared/style.css'; export default function View() { return null; }`);
  writeFileSync(join(root, 'shared/value.ts'), 'export interface Value { text: string }');
  writeFileSync(join(root, 'shared/layout.tsx'), 'export default function Layout() { return null; }');
  writeFileSync(join(root, 'shared/style.css'), 'main { color: red }');
  writeFileSync(join(root, 'spaces/b/space.config.ts'), `throw new Error('Do not load sibling definitions');`);
  writeFileSync(join(root, 'spaces/b/view.tsx'), 'export const privateSibling = "not-shared";');
  writeFileSync(join(root, '.env'), 'PRIVATE_SOURCE=must-not-export');
  return root;
}

test('unsupported Space fields name the field instead of claiming optional actions are missing', async () => {
  const root = fixture();
  try {
    const path = join(root, 'spaces/a/space.config.ts');
    const valid = `name: 'Queue', ${VIEW_DECLARATION}, entry: './view.tsx'`;
    writeFileSync(path, `export default { ${valid}, settings: ['folder', 'type'] };`);
    await assert.rejects(loadSelectedSpace(root, 'a'), (error) => {
      assert.equal(error.code, 'usage_error');
      assert.match(error.message, /Unsupported Space definition fields: settings/);
      assert.match(error.message, /params/);
      return true;
    });
    writeFileSync(path, `export default { ${valid} };`);
    assert.equal((await loadSelectedSpace(root, 'a')).definition.name, 'Queue', 'read-only views do not require actions');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('selected source includes shared/type/style dependencies but no sibling definition or private state', async () => {
  const root = fixture();
  try {
    const selection = await loadSelectedSpace(root, 'a');
    const source = collectSelectedSpaceSource(root, selection);
    for (const file of ['spaces/a/space.config.ts', 'spaces/a/view.tsx', 'shared/layout.tsx', 'shared/value.ts', 'shared/style.css', 'package.json', 'tsconfig.json']) assert.ok(source[file], file);
    for (const file of ['spaces/b/space.config.ts', 'spaces/b/view.tsx', '.env']) assert.equal(source[file], undefined);
    const projected = Buffer.from(source['notis.config.ts'], 'base64').toString('utf8');
    assert.ok(projected.includes('spaces/a/space.config.ts')); assert.ok(!projected.includes('spaces/b'));
    assert.equal(Buffer.from(source['shared/value.ts'], 'base64').toString('utf8'), readFileSync(join(root, 'shared/value.ts'), 'utf8'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the image files a fixture shows travel with the selected source, and nothing else from their folder', async () => {
  const root = fixture();
  try {
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `import { defineSpace as space } from '@notis/sdk/config';
export default space({ name: 'A', ${VIEW_DECLARATION}, entry: './view.tsx', verificationFixtures: './fixtures/day.json' });`);
    mkdirSync(join(root, 'spaces/a/fixtures/photos'), { recursive: true });
    writeFileSync(join(root, 'spaces/a/fixtures/day.json'), JSON.stringify({ actions: {}, images: { 'https://photos.example.com/noodles.jpg': './photos/noodles.jpg' } }));
    writeFileSync(join(root, 'spaces/a/fixtures/photos/noodles.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    writeFileSync(join(root, 'spaces/a/fixtures/photos/unused.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const source = collectSelectedSpaceSource(root, await loadSelectedSpace(root, 'a'));
    assert.equal(source['spaces/a/fixtures/photos/noodles.jpg'], Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'));
    assert.equal(source['spaces/a/fixtures/photos/unused.jpg'], undefined);
    // A picture outside the fixture folder (a sibling Space's) never joins this Space's source; verify names it.
    mkdirSync(join(root, 'spaces/b'), { recursive: true });
    writeFileSync(join(root, 'spaces/b/photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    writeFileSync(join(root, 'spaces/a/fixtures/day.json'), JSON.stringify({ actions: {}, images: { 'https://photos.example.com/b.jpg': '../../b/photo.jpg' } }));
    assert.equal(collectSelectedSpaceSource(root, await loadSelectedSpace(root, 'a'))['spaces/b/photo.jpg'], undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('linked Skill files stay on native transport rather than entering the view archive', async () => {
  const root = fixture();
  try {
    mkdirSync(join(root, 'skills/guide'), { recursive: true });
    writeFileSync(join(root, 'skills/guide/SKILL.md'), '# Current native Skill');
    writeFileSync(join(root, 'notis.config.ts'), `export default {spaces:{a:{definition:'spaces/a/space.config.ts'}},resources:{guide:{kind:'skill',source:'skills/guide/SKILL.md'}}};`);
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx',resources:{guide:{kind:'skill',key:'guide'}}};`);
    const selection = await loadSelectedSpace(root, 'a');
    assert.equal(collectSelectedSpaceSource(root, selection)['skills/guide/SKILL.md'], undefined);
    selection.definition.sourceIncludes = ['../../skills/guide'];
    assert.throws(() => collectSelectedSpaceSource(root, selection), /native Space transport/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('portable navigation keeps target keys but never pulls sibling executable source', async () => {
  const root = fixture();
  try {
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx',navigation:{history:{key:'b'}}};`);
    const selection = await loadSelectedSpace(root, 'a');
    assert.deepEqual(selection.definition.navigation, { history: { key: 'b' } });
    const source = collectSelectedSpaceSource(root, selection);
    assert.equal(source['spaces/b/space.config.ts'], undefined);
    assert.ok(Buffer.from(source['spaces/a/space.config.ts'], 'base64').toString().includes("key:'b'"));
    for (const target of [{ space_id: 'uuid' }, { key: 'https://example.com' }, { key: 'b', token: 'secret' }]) {
      writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default ${JSON.stringify({ name: 'A', navigation: { history: target } })};`);
      await assert.rejects(loadSelectedSpace(root, 'a'), /portable|source key/);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('source-created databases require their main record param and preserve creation structure', async () => {
  const root = fixture();
  try {
    const definition = { name: 'A', specVersion: 2, path: 'contract', description: 'Contract records', entry: './view.tsx',
      resources: { rows: { kind: 'database', create: { name: 'Tasks', schema: { properties: {} }, starterRows: [{ title: 'First' }] } } },
      params: { item: { type: 'record', database: 'rows', description: 'Open one row', main: true } },
      memory: { markdown: false, attachments: false, screenshot: false, snapshots: [] } };
    const save = value => writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default ${JSON.stringify(value)};`);
    save(definition);
    const selection = await loadSelectedSpace(root, 'a');
    assert.deepEqual(selection.definition.resources.rows.create, definition.resources.rows.create);
    assert.ok(collectSelectedSpaceSource(root, selection)['spaces/a/space.config.ts']);
    save({ ...definition, params: {} });
    await assert.rejects(loadSelectedSpace(root, 'a'), /record param marked main/);
    save({ ...definition, resources: { rows: { ...definition.resources.rows, key: 'ambiguous' } } });
    await assert.rejects(loadSelectedSpace(root, 'a'), /without an existing key/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('definitions cannot declare parent traversal, missing aliases or undeclared executable dependencies', async () => {
  const root = fixture();
  try {
    const selection = await loadSelectedSpace(root, 'a');
    writeFileSync(join(root, 'spaces/a/view.tsx'), `const moduleName = './hidden'; export const load = () => import(moduleName);`);
    assert.throws(() => collectSelectedSpaceSource(root, selection), /sourceIncludes/);
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A', entry:'../../../outside.tsx'};`);
    await assert.rejects(loadSelectedSpace(root, 'a'), /workspace|source path/);
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx',actions:{query:{tool:'TOOL',inputs:{type:'object',additionalProperties:false},arguments:{db:{$asset:'missing'}}}}};`);
    await assert.rejects(loadSelectedSpace(root, 'a'), /undeclared resource/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('projected workspace index does not export helpers containing sibling composition', async () => {
  const root = fixture();
  try {
    writeFileSync(join(root, 'index-only.mjs'), `export const spaces = { a: { definition: 'spaces/a/space.config.ts' }, b: { definition: 'spaces/b/space.config.ts' } };`);
    writeFileSync(join(root, 'notis.config.ts'), `import { spaces } from './index-only.mjs'; export default { spaces };`);
    writeFileSync(join(root, 'vite.config.ts'), `import workspace from './notis.config'; export default { workspace };`);
    const selection = await loadSelectedSpace(root, 'a');
    const source = collectSelectedSpaceSource(root, selection);
    assert.ok(source['vite.config.ts']);
    assert.equal(source['index-only.mjs'], undefined);
    assert.equal(source['spaces/b/space.config.ts'], undefined);
    assert.ok(!Buffer.from(source['notis.config.ts'], 'base64').toString().includes('spaces/b'));
    // Explicitly importing a shared helper still makes it a real dependency.
    writeFileSync(join(root, 'spaces/a/view.tsx'), `import { spaces } from '../../index-only.mjs'; export default () => spaces.a.definition;`);
    assert.ok(collectSelectedSpaceSource(root, selection)['index-only.mjs']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('config helper aliases work without changing matching text or loading the SDK', async () => {
  const root = fixture();
  try {
    writeFileSync(join(root, 'plain.mjs'), `import { defineSpace as value } from '@notis/sdk/config'; export default value({name:'defineSpace() remains text'});`);
    assert.deepEqual(await loadAppConfig(root, { file: 'plain.mjs' }), { name: 'defineSpace() remains text' });
    writeFileSync(join(root, 'typed.ts'), `import { defineSpace, type SpaceDefinition } from '@notis/sdk/config';
const value: SpaceDefinition = {name:'Typed'}; export default defineSpace(value satisfies SpaceDefinition);`);
    assert.deepEqual(await loadAppConfig(root, { file: 'typed.ts' }), { name: 'Typed' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('one selected real Vite build freezes only its source and does not go stale when an unshared sibling changes', async () => {
  const root = fixture();
  try {
    // The package a real Space installs: host-module types and build-time entries, no SDK runtime code.
    cpSync(join(repo, 'packages/cli/dist/space-sdk'), join(root, 'packages/sdk'), { recursive: true });
    assert.equal(existsSync(join(root, 'packages/sdk/src/provider.tsx')), false);
    mkdirSync(join(root, 'node_modules/@notis'), { recursive: true });
    symlinkSync(join(root, 'packages/sdk'), join(root, 'node_modules/@notis/sdk'), 'dir');
    for (const name of ['vite', 'react', 'react-dom']) symlinkSync(join(repo, 'packages/sdk/node_modules', name), join(root, 'node_modules', name), 'dir');
    mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
    symlinkSync(join(root, 'node_modules/vite/bin/vite.js'), join(root, 'node_modules/.bin/vite'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'space-build-fixture', type: 'module',
      scripts: { build: 'vite build' }, dependencies: { '@notis/sdk': 'file:./packages/sdk' } }));
    writeFileSync(join(root, 'vite.config.ts'), `import { notisViteConfig } from '@notis/sdk/vite'; import workspace from './notis.config'; export default notisViteConfig(workspace);`);
    writeFileSync(join(root, 'spaces/a/view.tsx'), `import type { Value } from '../../shared/value'; import '../../shared/style.css';
import { useNotis } from '@notis/sdk'; import * as ui from '@notis/sdk/ui';
export default function View() { useNotis(); return Object.keys(ui).length; }`);
    const built = await buildSpaceArtifact(root, 'a', { stdio: 'pipe', refreshSdk: false });
    assert.equal(built.manifest.schema, 'notis-space/v1');
    assert.ok(existsSync(built.receiptPath));
    writeFileSync(join(root, 'spaces/b/view.tsx'), 'export const changed = true;');
    const release = await prepareSpaceRelease(root, 'a');
    try {
      assert.ok(release.files['bundle/app.js']);
      // The SDK stays a host import: the bundle names both host modules and carries none of their code.
      const bundle = Buffer.from(release.files['bundle/app.js'], 'base64').toString();
      assert.match(bundle, /from\s*["']@notis\/sdk["']/);
      assert.match(bundle, /from\s*["']@notis\/sdk\/ui["']/);
      assert.doesNotMatch(bundle, /notis\.sdk\./);
      assert.equal(Object.keys(release.sourceFiles).some(file => file.startsWith('spaces/b/')), false);
      assert.equal(release.manifest.local_key, 'a');
      assert.equal(existsSync(join(release.projectDir, 'spaces/b/view.tsx')), false);
    } finally { release.close(); }
    // Vite emits no stylesheet for an inline-only presentation. Its immutable
    // manifest/receipt must reflect those actual output bytes.
    writeFileSync(join(root, 'spaces/a/view.tsx'), 'export default function View() { return "CSS-free presentation"; }');
    const cssFree = await buildSpaceArtifact(root, 'a', { stdio: 'pipe', refreshSdk: false });
    assert.equal(cssFree.manifest.bundle.css, undefined);
    const cssFreeRelease = await prepareSpaceRelease(root, 'a');
    try {
      assert.equal(cssFreeRelease.files['bundle/app.css'], undefined);
      assert.equal(cssFreeRelease.manifest.bundle.css, undefined);
      assert.deepEqual(JSON.parse(Buffer.from(cssFreeRelease.files['manifest.json'], 'base64').toString()), cssFreeRelease.manifest);
    } finally { cssFreeRelease.close(); }
    writeFileSync(join(root, 'shared/layout.tsx'), 'export default function Layout() { return "changed shared source"; }');
    await assert.rejects(prepareSpaceRelease(root, 'a'), /stale/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('container builds have source provenance without a JavaScript bundle', async () => {
  const root = fixture();
  try {
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'Container', actions:{read:{tool:'FIXTURE_READ',inputs:{type:'object',properties:{},additionalProperties:false},arguments:{fixed:'value'}}}};`);
    const built = await buildSpaceArtifact(root, 'a', { stdio: 'pipe', refreshSdk: false });
    assert.equal(built.manifest.kind, 'container');
    assert.equal(built.manifest.actions.read.tool, 'FIXTURE_READ');
    const release = await prepareSpaceRelease(root, 'a');
    try { assert.deepEqual(Object.keys(release.files), ['manifest.json']); }
    finally { release.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('deploying a Space whose selected build receipt is missing asks for a build instead of crashing', () => {
  const root = mkdtempSync(join(tmpdir(), 'notis-space-missing-build-'));
  try {
    mkdirSync(join(root, '.notis'));
    assert.throws(() => prepareSelectedBuild(root, 'day', {}), (error) => {
      assert.equal(error.code, 'usage_error');
      assert.match(error.message, /Selected Space build is missing or stale\. Build it again\./);
      return true;
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a relative style import stays in the source when an ambient module declaration matches it', async () => {
  const root = fixture();
  try {
    // Like vite/client: `declare module '*.css'` lets the checker resolve './style.css' to node_modules.
    mkdirSync(join(root, 'node_modules/ambient-styles'), { recursive: true });
    writeFileSync(join(root, 'node_modules/ambient-styles/package.json'), JSON.stringify({ name: 'ambient-styles', types: 'index.d.ts' }));
    writeFileSync(join(root, 'node_modules/ambient-styles/index.d.ts'), "declare module '*.css' { const value: string; export default value; }\n");
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { moduleResolution: 'bundler', module: 'ESNext', jsx: 'react-jsx',
      types: ['ambient-styles'] } }));
    const selection = await loadSelectedSpace(root, 'a');
    const source = collectSelectedSpaceSource(root, selection);
    assert.ok(source['shared/style.css']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('viewerReads is a reviewable page declaration: known families once each, emitted sorted, absent when none', async () => {
  const { generateSpaceManifest } = await import('../src/runtime/space-platform.js');
  const root = fixture();
  try {
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx',viewerReads:['skills','databases']};`);
    const selection = await loadSelectedSpace(root, 'a');
    assert.deepEqual(generateSpaceManifest(selection).viewer_reads, ['databases', 'skills']);
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx'};`);
    assert.equal(Object.hasOwn(generateSpaceManifest(await loadSelectedSpace(root, 'a')), 'viewer_reads'), false);
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx',viewerReads:[]};`);
    assert.equal(Object.hasOwn(generateSpaceManifest(await loadSelectedSpace(root, 'a')), 'viewer_reads'), false);
    for (const value of [`['rows']`, `['databases','databases']`, `'databases'`, `[{family:'skills'}]`]) {
      writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx',viewerReads:${value}};`);
      await assert.rejects(loadSelectedSpace(root, 'a'), /viewerReads/);
    }
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',viewerReads:['databases']};`);
    await assert.rejects(loadSelectedSpace(root, 'a'), /container/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('cloudComputer is a reviewable page declaration: read or shell, absent when undeclared, never on a container', async () => {
  const { generateSpaceManifest } = await import('../src/runtime/space-platform.js');
  const root = fixture();
  try {
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx',cloudComputer:'shell'};`);
    assert.equal(generateSpaceManifest(await loadSelectedSpace(root, 'a')).cloud_computer, 'shell');
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx'};`);
    assert.equal(Object.hasOwn(generateSpaceManifest(await loadSelectedSpace(root, 'a')), 'cloud_computer'), false);
    for (const value of [`'root'`, `true`, `['shell']`]) {
      writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx',cloudComputer:${value}};`);
      await assert.rejects(loadSelectedSpace(root, 'a'), /cloudComputer/);
    }
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',cloudComputer:'read'};`);
    await assert.rejects(loadSelectedSpace(root, 'a'), /container/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('cloudComputer object form declares access and services and is copied into the manifest as-is', async () => {
  const { generateSpaceManifest } = await import('../src/runtime/space-platform.js');
  const root = fixture();
  const write = value => writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx',cloudComputer:${value}};`);
  try {
    const declared = { access: 'shell', services: [
      { id: 'web', command: 'npm run dev -- --port $PORT', cwd: { space: 'source' }, ready: '/health' },
      { id: 'api-2', command: 'python -m http.server $PORT', cwd: 'repo/api' },
      { id: 'root', command: 'node server.js', cwd: { space: '' } },
    ] };
    write(JSON.stringify(declared));
    assert.deepEqual(generateSpaceManifest(await loadSelectedSpace(root, 'a')).cloud_computer, declared);
    write(`{access:'read'}`);
    assert.deepEqual(generateSpaceManifest(await loadSelectedSpace(root, 'a')).cloud_computer, { access: 'read' });
    write(`{access:'shell',services:[]}`);
    assert.deepEqual(generateSpaceManifest(await loadSelectedSpace(root, 'a')).cloud_computer, { access: 'shell', services: [] });
    write(`{access:'shell',services:[{id:'x',command:'a',cwd:'/home/user/app'}]}`);
    await loadSelectedSpace(root, 'a');
    // A Vercel-era folder still names the same folder in the home folder.
    write(`{access:'shell',services:[{id:'x',command:'a',cwd:'/vercel/sandbox/app'}]}`);
    await loadSelectedSpace(root, 'a');
    // A Space that needs the viewer's own files stays on the viewer's Cloud Computer.
    write(`{access:'shell',scope:'viewer',services:[{id:'x',command:'a'}]}`);
    await loadSelectedSpace(root, 'a');
    const service = extra => JSON.stringify({ access: 'shell', services: [{ id: 'web', command: 'npm start', ...extra }] });
    const rejected = [
      [`{}`, /cloudComputer is/],
      [`{access:'root'}`, /cloudComputer is/],
      [`{access:'shell',ports:[3000]}`, /Unsupported cloudComputer fields: ports/],
      [`{access:'shell',scope:'mine'}`, /cloudComputer.scope is 'viewer'/],
      [`{access:'shell',services:{}}`, /services is a list/],
      [`{access:'read',services:[{id:'web',command:'npm start'}]}`, /needs access: 'shell'/],
      [JSON.stringify({ access: 'shell', services: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, command: 'x' })) }), /at most 4 services/],
      [JSON.stringify({ access: 'shell', services: [{ id: 'web', command: 'a' }, { id: 'web', command: 'b' }] }), /declared twice/],
      [service({ id: 'Web' }), /service id/],
      [service({ id: '9web' }), /service id/],
      [service({ id: 'a'.repeat(41) }), /service id/],
      [service({ command: '' }), /command of 1 to 4096/],
      [service({ command: 'x'.repeat(4097) }), /command of 1 to 4096/],
      [service({ command: 'a\u0000b' }), /command of 1 to 4096/],
      [service({ port: 3000 }), /Unsupported cloudComputer service fields: port/],
      [service({ cwd: '/etc' }), /inside \/home\/user/],
      [service({ cwd: '../up' }), /inside \/home\/user/],
      [service({ cwd: { space: '/abs' } }), /relative to the Space folder/],
      [service({ cwd: { space: 'a/../../b' } }), /relative to the Space folder/],
      [service({ cwd: { space: 'x'.repeat(1025) } }), /relative to the Space folder/],
      [service({ cwd: { space: 'a', other: 1 } }), /relative to the Space folder/],
      [service({ ready: 'health' }), /ready is a path/],
      [service({ ready: '/' + 'x'.repeat(512) }), /ready is a path/],
    ];
    for (const [value, message] of rejected) {
      write(value);
      await assert.rejects(loadSelectedSpace(root, 'a'), message, value);
    }
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',cloudComputer:{access:'read'}};`);
    await assert.rejects(loadSelectedSpace(root, 'a'), /container/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('V4 view manifest: specVersion 2 declares path, described params, shows, memory, chrome and a Markdown module', async () => {
  const { generateSpaceManifest } = await import('../src/runtime/space-platform.js');
  const root = fixture();
  const write = body => writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'Tasks',entry:'./view.tsx',${body}};`);
  const resources = `resources:{tasks:{kind:'database',key:'tasks'},projects:{kind:'database',key:'projects'}}`;
  const memory = `memory:{markdown:true,attachments:false,screenshot:false,snapshots:['on_render',{scheduled:'0 7 * * 1'}]}`;
  const params = `params:{task:{type:'record',database:'tasks',main:true,description:'The open task.'},status:{type:'enum',values:['inbox','done'],default:'inbox',description:'Only tasks in this status.'}}`;
  const shows = `shows:{tasks:{database:'tasks',where:{field:{property:'Status'},op:'equals',value:'{status}'},open:'task'},drafts:{about:'Drafts kept by the website.',services:['website_db']}}`;
  try {
    writeFileSync(join(root, 'spaces/a/markdown.ts'), `export default function markdown() { return '# Tasks'; }`);
    write(`specVersion:2,path:'tasks',description:'Every task, filtered by status.',${resources},${params},${shows},${memory},chrome:'hidden',markdown:'./markdown.ts'`);
    const selection = await loadSelectedSpace(root, 'a');
    const manifest = generateSpaceManifest(selection);
    assert.equal(manifest.spec_version, 2);
    assert.equal(manifest.path, 'tasks');
    assert.equal(manifest.params.task.main, true);
    assert.deepEqual(manifest.shows.tasks.where, { field: { property: 'Status' }, op: 'equals', value: '{status}' });
    assert.deepEqual(manifest.memory.snapshots, ['on_render', { scheduled: '0 7 * * 1' }]);
    assert.equal(manifest.chrome, 'hidden');
    assert.deepEqual(manifest.markdown, { export_name: 'SpaceMarkdown' });
    assert.equal(selection.markdown, 'spaces/a/markdown.ts');
    assert.ok(collectSelectedSpaceSource(root, selection)['spaces/a/markdown.ts']);
    // Omitting the marker is allowed only with the same mandatory declarations.
    write(`${VIEW_DECLARATION},${resources}`);
    const unversioned = generateSpaceManifest(await loadSelectedSpace(root, 'a'));
    assert.equal(unversioned.schema, 'notis-space/v1');
    assert.equal(Object.hasOwn(unversioned, 'spec_version'), false);
    assert.equal(unversioned.path, 'contract');
    assert.deepEqual(unversioned.memory, {markdown:false,attachments:false,screenshot:false,snapshots:[]});
    write(resources);
    await assert.rejects(loadSelectedSpace(root, 'a'), /needs path, description, memory/);
    const failures = [
      [`specVersion:2,description:'x',${resources},${memory}`, /needs path/],
      [`specVersion:2,path:'tasks',${resources},${memory}`, /needs description/],
      [`specVersion:2,path:'tasks',description:'x',${resources}`, /needs memory/],
      [`${VIEW_DECLARATION},${resources},params:{task:{type:'record',database:'tasks'}}`, /Describe param "task"/],
      [`${VIEW_DECLARATION},${resources},params:{a:{type:'record',database:'tasks',main:true,description:'x'},b:{type:'record',database:'tasks',main:true,description:'y'}}`, /both claim main/],
      [`${VIEW_DECLARATION},${resources},shows:{rows:{database:'unlinked',where:{}}}`, /not a database this Space declares/],
      [`${VIEW_DECLARATION},${resources},shows:{rows:{database:'tasks',where:{field:{property:'Status'},op:'equals',value:'{nope}'}}}`, /names no declared param/],
      [`${VIEW_DECLARATION},${resources},path:'skills-0123456789abcdef0123456789abcdef'`, /without ids/],
      [`${VIEW_DECLARATION},${resources},memory:{markdown:true,attachments:false,screenshot:false,snapshots:[{scheduled:'*/5 * * * *'}]}`, /fixed minute/],
      [`${VIEW_DECLARATION},${resources},chrome:'full'`, /chrome/],
    ];
    for (const [body, pattern] of failures) {
      write(body);
      await assert.rejects(loadSelectedSpace(root, 'a'), pattern, body);
    }
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',specVersion:2,path:'a',description:'Root.',memory:{markdown:true,attachments:false,screenshot:false,snapshots:[]}};`);
    await assert.rejects(loadSelectedSpace(root, 'a'), /container has no page/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shows lists: an in lists 1 to 100 options, and costs the filter what the server query charges', async () => {
  const { viewManifestFields } = await import('../src/runtime/space-view-manifest.js');
  const resources = { tasks: { kind: 'database', key: 'tasks' } };
  const check = where => viewManifestFields({ name: 'Tasks', path: 'tasks', description: 'Every task.',
    memory: { markdown: false, attachments: false, screenshot: false, snapshots: [] },
    params: { status: { type: 'text', description: 'A status.' } }, shows: { tasks: { database: 'tasks', where } } },
  { entry: 'view.tsx', resources });
  const options = count => Array.from({ length: count }, (_, index) => `W${index}`);
  const stage = values => ({ field: { property: 'Stage' }, op: 'in', value: values });
  for (const where of [
    stage(['Lead', '{status}']),
    stage(options(100)),
    { field: { column: 'record_key' }, op: 'in', value: ['0f8fad5b-d9cb-469f-a165-70867728950e'] },
    // 1 group + (1 + 100) + (1 + 97) = 200 conditions, the most a filter holds.
    { and: [stage(options(100)), stage(options(97))] },
  ]) check(where);
  let nested = stage(['Lead']);
  for (let level = 0; level < 12; level += 1) nested = { and: [nested] };
  check(nested);
  let deeper = stage(['Lead', 'Won']);
  for (let level = 0; level < 12; level += 1) deeper = { and: [deeper] };
  for (const [where, pattern] of [
    [stage([]), /in takes a list of 1 to 100 options/],
    [stage(options(101)), /in takes a list of 1 to 100 options/],
    [stage(options(250)), /in takes a list of 1 to 100 options/],
    [stage('Lead'), /in takes a list of 1 to 100 options/],
    [{ field: { column: 'record_key' }, op: 'in', value: [] }, /in takes a list of 1 to 500 record ids/],
    [{ and: [stage(options(100)), stage(options(98))] }, /too complex/],
    [deeper, /too complex/],
  ]) assert.throws(() => check(where), pattern, JSON.stringify(where).slice(0, 120));
});

test('a record param page rule: one per view, exactly { where }, fixed values over the page subset, created schemas checked', async () => {
  const { viewManifestFields } = await import('../src/runtime/space-view-manifest.js');
  const { generateSpaceManifest } = await import('../src/runtime/space-platform.js');
  const resources = { notes: { kind: 'database', key: 'notes' } };
  const view = params => ({ name: 'Notes', path: 'notes', description: 'Notes and saved pages.',
    memory: { markdown: false, attachments: false, screenshot: false, snapshots: [] }, params });
  const note = page => ({ type: 'record', database: 'notes', main: true, description: 'The open note.', ...(page === undefined ? {} : { page }) });
  const check = (definition, options = { entry: 'view.tsx', resources }) => viewManifestFields(definition, options);
  const notesPage = { where: { or: [
    { field: { column: 'content_type' }, op: 'equals', value: 'view' },
    { and: [{ field: { column: 'content_type' }, op: 'not_equals', value: 'file' },
      { or: [{ field: { property: 'Type' }, op: 'equals', value: 'HTML page' }, { field: { property: 'Type' }, op: 'equals', value: 'Report' }] }] },
  ] } };
  assert.deepEqual(check(view({ note: note(notesPage) })).params.note.page, notesPage, 'The rule rides in the manifest for the server');
  for (const where of [
    { field: { column: 'record_key' }, op: 'in', value: ['0f8fad5b-d9cb-469f-a165-70867728950e'] },
    { field: { column: 'id' }, op: 'not_equals', value: 'a1' },
    { field: { column: 'title' }, op: 'is_not_empty' },
    { field: { column: 'file_type' }, op: 'is_empty' },
    { field: { property: 'Published' }, op: 'equals', value: true },
    { field: { property_id: 'prop_type' }, op: 'not_equals', value: 'Report' },
    { field: { property: 'Status' }, op: 'is_empty' },
    { field: { property: 'Type' }, op: 'in', value: ['HTML page', 'Report'] },
  ]) check(view({ note: note({ where }) }));
  const failures = [
    [{ note: note({ ...notesPage, open: 'note' }) }, /declare page as \{ where \}/],
    [{ note: note({}) }, /declare page as \{ where \}/],
    [{ note: note('notes') }, /declare page as \{ where \}/],
    [{ note: note({ where: {} }) }, /at least one condition/],
    [{ note: note(notesPage), other: { ...note(notesPage), main: false, description: 'Another note.' } }, /both declare page/],
    [{ note: note(), tab: { type: 'enum', values: ['all'], description: 'The tab.', page: notesPage } }, /page belong to record params/],
    [{ note: { ...note(notesPage), required: true } }, /page param is optional/],
    [{ note: note({ where: { field: { column: 'created_at' }, op: 'after', value: '2026-01-01' } }) }, /reads the columns record_key, id, content_type, file_type, title/],
    [{ note: note({ where: { field: { column: 'title' }, op: 'contains', value: 'Q3' } }) }, /contains does not apply to "title"/],
    [{ note: note({ where: { field: { column: 'content_type' }, op: 'in', value: ['view'] } }) }, /in does not apply to "content_type"/],
    [{ note: note({ where: { field: { property: 'Type' }, op: 'in', value: [] } }) }, /in takes a list of 1 to 100 options/],
    [{ note: note({ where: { field: { property: 'Type' }, op: 'in', value: Array(101).fill('Report') } }) }, /in takes a list of 1 to 100 options/],
    [{ note: note({ where: { field: { property: 'Type' }, op: 'in', value: ['Report', '{note.Type}'] } }) }, /fixed values, not \{param\} placeholders/],
    [{ note: note({ where: { field: { property: 'Type' }, op: 'equals', value: '{note.Type}' } }) }, /fixed values, not \{param\} placeholders/],
    [{ note: note({ where: { field: { column: 'record_key' }, op: 'in', value: ['{note}'] } }) }, /fixed values, not \{param\} placeholders/],
    // As on the server, {{param}} is refused too.
    [{ note: note({ where: { field: { property: 'Type' }, op: 'equals', value: '{{note}}' } }) }, /fixed values, not \{param\} placeholders/],
    [{ note: note({ where: { field: { column: 'id' }, op: 'in', value: ['a1', '{{note.Type}}'] } }) }, /fixed values, not \{param\} placeholders/],
    [{ note: note({ where: { field: { column: 'record_key' }, op: 'in', value: [] } }) }, /list of 1 to 500 record ids/],
    [{ note: note({ where: { field: { column: 'title' }, op: 'is_empty', value: '' } }) }, /is_empty takes no value/],
    [{ note: note({ where: { field: { column: 'title' }, op: 'equals' } }) }, /equals needs a value/],
    [{ note: note({ where: { field: { column: 'title' }, op: 'equals', value: 3 } }) }, /compare "title" with a text value/],
    [{ note: note({ where: { field: { property: 'Type' }, op: 'equals', value: 3 } }) }, /option name, or true or false for a checkbox/],
    [{ note: note({ where: { field: { property: 'Type' }, op: 'like', value: 'Report' } }) }, /native filter language/],
  ];
  for (const [params, pattern] of failures) assert.throws(() => check(view(params)), pattern, JSON.stringify(params));
  // A database created in the same release brings its schema, so its property kinds are checked before the server.
  const schema = { schema_version: 1, value_encoding_version: 1, coercion_version: 1, title_property_id: 'title',
    property_order: ['title', 'type', 'published', 'tags', 'stage', 'kind_a', 'kind_b'], properties: {
      title: { id: 'title', name: 'Name', kind: 'title', config: {} },
      type: { id: 'type', name: 'Type', kind: 'select', previous_names: ['Format'], config: {} },
      published: { id: 'published', name: 'Published', kind: 'checkbox', config: {} },
      tags: { id: 'tags', name: 'Tags', kind: 'multi_select', config: {} },
      stage: { id: 'stage', name: 'Stage', kind: 'status', config: {} },
      kind_a: { id: 'kind_a', name: 'Kind', kind: 'select', config: {} },
      kind_b: { id: 'kind_b', name: 'kind', kind: 'select', config: {} } } };
  const created = { entry: 'view.tsx', resources: { notes: { kind: 'database', create: { name: 'Notes', schema } } } };
  for (const where of [
    { field: { property: 'type' }, op: 'equals', value: 'Report' },
    { field: { property: 'Format' }, op: 'not_equals', value: 'Report' },
    { field: { property: 'Stage' }, op: 'is_not_empty' },
    { field: { property_id: 'published' }, op: 'equals', value: false },
    { field: { property: 'Stage' }, op: 'in', value: ['Draft', 'Live'] },
  ]) check(view({ note: note({ where }) }), created);
  for (const [where, pattern] of [
    [{ field: { property: 'Missing' }, op: 'equals', value: 'x' }, /"Missing" is not a property of that database/],
    [{ field: { property: 'Kind' }, op: 'equals', value: 'x' }, /"Kind" is not a property of that database/],
    [{ field: { property_id: 'prop_type' }, op: 'equals', value: 'x' }, /"prop_type" is not a property of that database/],
    [{ field: { property: 'Tags' }, op: 'is_empty' }, /"Tags" is not a select, status or checkbox property/],
    [{ field: { property: 'Name' }, op: 'equals', value: 'Q3' }, /"Name" is not a select, status or checkbox property/],
    [{ field: { property: 'Published' }, op: 'is_empty' }, /is_empty does not apply to "Published"/],
    [{ field: { property: 'Published' }, op: 'in', value: [true] }, /in does not apply to "Published"/],
    [{ field: { property: 'Type' }, op: 'in', value: ['Report', true] }, /compare "Type" with an option name or ID/],
    [{ field: { property: 'Published' }, op: 'equals', value: 'yes' }, /compare "Published" with true or false/],
    [{ field: { property: 'Type' }, op: 'equals', value: true }, /compare "Type" with an option name or ID/],
  ]) assert.throws(() => check(view({ note: note({ where }) }), created), pattern, JSON.stringify(where));
  // Through the source pipeline: the rule reaches the manifest unchanged, and a misplaced one stops the build.
  const root = fixture();
  const save = params => writeFileSync(join(root, 'spaces/a/space.config.ts'),
    `export default ${JSON.stringify({ ...view(params), entry: './view.tsx', resources })};`);
  try {
    save({ note: note(notesPage) });
    assert.deepEqual(generateSpaceManifest(await loadSelectedSpace(root, 'a')).params.note.page, notesPage);
    save({ note: note(), tab: { type: 'text', description: 'The tab.', page: notesPage } });
    await assert.rejects(loadSelectedSpace(root, 'a'), /page belong to record params/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('editorsOnly marks leave the copied items and write one sorted editors_only manifest key', async () => {
  const { generateSpaceManifest } = await import('../src/runtime/space-platform.js');
  const root = fixture();
  const write = body => writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'Tasks',entry:'./view.tsx',specVersion:2,path:'tasks',description:'Every task.',memory:{markdown:false,attachments:false,screenshot:false,snapshots:[]},${body}};`);
  const resources = `resources:{tasks:{kind:'database',key:'tasks',columns:{Cost:{editorsOnly:true},Budget:{editorsOnly:true}}}}`;
  const params = `params:{status:{type:'enum',values:['inbox','done'],default:'inbox',description:'Status.'},audit:{type:'boolean',default:false,description:'Audit mode.',editorsOnly:true}}`;
  const shows = `shows:{open:{database:'tasks',where:{}},costs:{database:'tasks',where:{},editorsOnly:true}}`;
  const action = marker => `{tool:'LOCAL_NOTIS_DATABASE_QUERY',inputs:{type:'object',properties:{},additionalProperties:false},arguments:{database_id:{$asset:'tasks'},request:{}}${marker}}`;
  const actions = `actions:{zap:${action(',editorsOnly:true')},read:${action('')},archive:${action(',editorsOnly:true')}}`;
  try {
    write(`editorsOnly:true,${resources},${params},${shows},${actions}`);
    const manifest = generateSpaceManifest(await loadSelectedSpace(root, 'a'));
    assert.deepEqual(manifest.editors_only, { view: true, shows: ['costs'], actions: ['archive', 'zap'], params: ['audit'],
      columns: { tasks: ['Budget', 'Cost'] } });
    assert.equal(JSON.stringify(manifest).includes('editorsOnly'), false, 'no copied item keeps its marker');
    assert.equal(Object.hasOwn(manifest.resources.tasks, 'columns'), false);
    write(`resources:{tasks:{kind:'database',key:'tasks'}},${shows.replace(',editorsOnly:true', '')}`);
    assert.equal(Object.hasOwn(generateSpaceManifest(await loadSelectedSpace(root, 'a')), 'editors_only'), false);
    for (const [body, message] of [
      [`editorsOnly:false,resources:{tasks:{kind:'database',key:'tasks'}}`, /editorsOnly/],
      [`resources:{tasks:{kind:'database',key:'tasks'}},shows:{open:{database:'tasks',where:{},editorsOnly:'yes'}}`, /editorsOnly/],
      [`resources:{tasks:{kind:'database',key:'tasks',columns:{Cost:{editorsOnly:false}}}}`, /editorsOnly: true/],
      [`resources:{tasks:{kind:'database',key:'tasks'}},params:{audit:{type:'boolean',required:true,description:'Audit.',editorsOnly:true}}`, /cannot be required/],
      // A record param chooses the record a record Site pins: hidden, the public's lists would widen to every record.
      [`resources:{tasks:{kind:'database',key:'tasks'}},params:{task:{type:'record',database:'tasks',description:'Task.',editorsOnly:true}}`, /record param chooses the record this view shows/],
    ]) {
      write(body);
      await assert.rejects(loadSelectedSpace(root, 'a').then(selection => generateSpaceManifest(selection)), message);
    }
    // The Portal's View as the public (?view_as=public) owns this param name.
    write(`resources:{tasks:{kind:'database',key:'tasks'}},params:{view_as:{type:'text',description:'Clashes.'}}`);
    await assert.rejects(loadSelectedSpace(root, 'a').then(selection => generateSpaceManifest(selection)), /"view_as" is not available/);
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',editorsOnly:true};`);
    await assert.rejects(loadSelectedSpace(root, 'a'), /container/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('threadItems declares live item kinds read through a declared action, copied into the manifest as-is', async () => {
  const { generateSpaceManifest } = await import('../src/runtime/space-platform.js');
  const root = fixture();
  const action = `actions:{read_pr:{tool:'GITHUB_RUN_GRAPH_QL_QUERY',inputs:{type:'object',additionalProperties:false,required:['owner'],properties:{owner:{type:'string'}}},arguments:{query:'query($owner:String!){repository(owner:$owner,name:"x"){name}}',variables:{owner:{$input:'owner'}}}}}`;
  const write = value => writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx',${action},threadItems:${value}};`);
  try {
    const declared = { pull_request: {
      label: { en: 'Pull request', fr: 'Pull request' },
      inputs: { type: 'object', additionalProperties: false, required: ['owner'], properties: { owner: { type: 'string' } } },
      read: { action: 'read_pr' }, title: '{data.repository.name}',
      states: [
        { id: 'merged', when: { path: 'data.repository.merged', equals: true }, icon: 'phosphor:git-merge', label: 'Merged', final: true },
        { id: 'open', icon: 'phosphor:git-pull-request', label: 'Open', needsYou: true },
      ],
      actions: { merge: { label: 'Merge', tool: 'GITHUB_MERGE_A_PULL_REQUEST', arguments: { owner: '{item.owner}' }, confirm: { title: 'Merge?' }, states: ['open'] } },
    } };
    write(JSON.stringify(declared));
    assert.deepEqual(generateSpaceManifest(await loadSelectedSpace(root, 'a')).thread_items, declared);
    writeFileSync(join(root, 'spaces/a/space.config.ts'), `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx'};`);
    assert.equal(Object.hasOwn(generateSpaceManifest(await loadSelectedSpace(root, 'a')), 'thread_items'), false);
    for (const [change, message] of [
      [{ read: { action: 'missing' } }, /reads through one of this Space's actions/],
      [{ states: [{ id: 'open', icon: 'git', label: 'Open' }] }, /Phosphor icon/],
      [{ states: [{ id: 'open', icon: 'phosphor:x', label: 'Open', when: { path: 'data.x', exists: true } }] }, /last state/],
      [{ actions: { run: { label: 'Run', tool: 'LOCAL_NOTIS_SHELL' } } }, /connected app tool/],
      [{ actions: { merge: { label: 'Merge', tool: 'GITHUB_MERGE_A_PULL_REQUEST', states: ['gone'] } } }, /lists states/],
      [{ extra: true }, /takes label/],
    ]) {
      write(JSON.stringify({ pull_request: { ...declared.pull_request, ...change } }));
      await assert.rejects(loadSelectedSpace(root, 'a'), message);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('agents wake on the Space comments (on: comments) or watch a database resource; columns are for database agents only', async () => {
  const { validateSpaceAgents } = await import('../src/runtime/space-source.js');
  const resources = { tasks: { kind: 'database' }, triage: { kind: 'skill' } };
  // A comment agent takes event, wake, thread, runtime and skill: it needs no comment database.
  validateSpaceAgents([{ id: 'reviewer', on: 'comments' }], {});
  validateSpaceAgents([{ id: 'reviewer', on: 'comments', event: 'changed', wake: 'sent', thread: 'space', runtime: 'cloud_computer', skill: 'triage' }], resources);
  // A database agent keeps its event inside on, and may rename columns.
  validateSpaceAgents([{ id: 'tasks', on: { database: 'tasks', event: 'created' }, columns: { thread: 'Conversation' } }], resources);
  validateSpaceAgents([{ id: 'reviewer', on: 'comments' }, { id: 'tasks', on: { database: 'tasks' } }], resources);
  // A database agent watches that database's rows only; comments wake on: 'comments' agents (SPC-671).
  const refused = [
    [[{ id: 'reviewer', on: 'comments', columns: { thread: 'Thread' } }], /comments and takes id, on, event, thread, runtime, skill, wake only/],
    [[{ id: 'reviewer', on: 'comment' }], /on: 'comments'/],
    [[{ id: 'reviewer', on: { comments: true } }], /on: 'comments'/],
    [[{ id: 'reviewer', on: { database: 'missing' } }], /on: 'comments'/],
    [[{ id: 'reviewer', on: 'comments', event: 'deleted' }], /'created' or 'changed'/],
    [[{ id: 'tasks', on: { database: 'tasks' }, event: 'created' }], /inside on: \{ database, event \}/],
    [[{ id: 'reviewer', on: 'comments', wake: 'mine' }], /'all' comments or only those 'sent'/],
    [[{ id: 'reviewer', on: 'comments', thread: 'record' }], /'best_match' or 'space'/],
    [[{ id: 'reviewer', on: 'comments', runtime: 'laptop' }], /'notis' or 'cloud_computer'/],
    [[{ id: 'reviewer', on: 'comments', skill: 'tasks' }], /names a Skill this Space links/],
    [[{ id: 'reviewer', on: 'comments' }, { id: 'reviewer', on: 'comments' }], /its own short id/],
    [[{ id: 'reviewer', on: 'comments', database: 'comments' }], /takes id, on, event/],
  ];
  for (const [agents, message] of refused) assert.throws(() => validateSpaceAgents(agents, resources), message, JSON.stringify(agents));
});

test('store.ships is the Store allowlist: checked, emitted sorted, absent when undeclared (SPC-150)', async () => {
  const { generateSpaceManifest } = await import('../src/runtime/space-platform.js');
  const root = fixture();
  const config = store => `export default {name:'A',${VIEW_DECLARATION},entry:'./view.tsx'${store ? `,store:${store}` : ''}};`;
  try {
    writeFileSync(join(root, 'spaces/a/space.config.ts'), config(`{ships:{b:['notes','board'],a:[]}}`));
    const manifest = generateSpaceManifest(await loadSelectedSpace(root, 'a'));
    assert.deepEqual(manifest.store, { ships: { a: [], b: ['board', 'notes'] } });
    assert.deepEqual(Object.keys(manifest.store.ships), ['a', 'b']);
    // Undeclared: no store key at all, so every existing manifest stays byte-identical.
    writeFileSync(join(root, 'spaces/a/space.config.ts'), config(null));
    assert.equal(Object.hasOwn(generateSpaceManifest(await loadSelectedSpace(root, 'a')), 'store'), false);
    for (const [store, words] of [[`{ships:{b:[]}}`, /must list this Space itself \(a\)/], [`{ships:{}}`, /1 to 200 Spaces/],
      [`{ships:{a:'tasks'}}`, /aliases of the linked items/], [`{ships:{a:['x','x']}}`, /alias twice/],
      [`{ships:{A:[]}}`, /store\.ships key/], [`{ships:{a:[]},extra:true}`, /Declare store/], [`['a']`, /Declare store/]]) {
      writeFileSync(join(root, 'spaces/a/space.config.ts'), config(store));
      await assert.rejects(loadSelectedSpace(root, 'a'), words, store);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a build refuses a shipped view that reads or writes a database that stays private (SPC-152)', async () => {
  const root = fixture();
  const container = (resources, ships) => `export default {name:'Board',resources:${resources},store:{ships:${ships}}};`;
  try {
    const resources = `{clients:{kind:'database',key:'clients'},diary:{kind:'database',key:'diary'}}`;
    writeFileSync(join(root, 'spaces/a/space.config.ts'), container(resources, `{a:['clients']}`));
    await assert.rejects(buildSpaceArtifact(root, 'a', { stdio: 'pipe', refreshSdk: false }),
      /View Board \(a\) reads or writes the database diary, which stays private\. Add 'diary' to store\.ships\.a: the root always ships\.$/);
    assert.equal(existsSync(join(root, '.notis/output/manifest.json')), false, 'Nothing is built');
    writeFileSync(join(root, 'spaces/a/space.config.ts'), container(`{helper:{kind:'skill',key:'helper'}}`, `{a:[]}`));
    await assert.rejects(buildSpaceArtifact(root, 'a', { stdio: 'pipe', refreshSdk: false }), /uses the skill helper, which stays private/);
    // A listed sibling this workspace defines is checked too; one it does not define is left to the server.
    writeFileSync(join(root, 'spaces/b/space.config.ts'), `export default {name:'Notes',resources:{log:{kind:'database',key:'log'}}};`);
    writeFileSync(join(root, 'spaces/a/space.config.ts'), container(`{}`, `{a:[],b:[]}`));
    await assert.rejects(buildSpaceArtifact(root, 'a', { stdio: 'pipe', refreshSdk: false }), /View Notes \(b\) reads or writes the database log/);
    writeFileSync(join(root, 'spaces/a/space.config.ts'), container(resources, `{a:['clients','diary'],b:['log'],elsewhere:[]}`));
    const built = await buildSpaceArtifact(root, 'a', { stdio: 'pipe', refreshSdk: false });
    assert.deepEqual(built.manifest.store, { ships: { a: ['clients', 'diary'], b: ['log'], elsewhere: [] } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('collection.where validates fixed native filters and emits them in manifest.json', async () => {
  const { generateSpaceManifest } = await import('../src/runtime/space-platform.js');
  const root = fixture();
  const config = where => `export default { name: 'Specs', resources: { roadmap: { kind: 'database', key: 'roadmap' } }, collection: { database: 'roadmap', titleProperty: 'Name'${where === undefined ? '' : `, where: ${where}`} } };`;
  try {
    writeFileSync(join(root, 'spaces/a/space.config.ts'), config(`{ field: { property: 'Status' }, op: 'in', value: ['Building', 'On Nightly'] }`));
    const selection = await loadSelectedSpace(root, 'a');
    const manifest = generateSpaceManifest(selection);
    const where = { field: { property: 'Status' }, op: 'in', value: ['Building', 'On Nightly'] };
    assert.deepEqual(manifest.collection_where, where);
    assert.deepEqual(selection.definition.collection.where, where, 'the authored definition stays intact');
    assert.deepEqual(manifest.collection, { database: 'roadmap', titleProperty: 'Name' });
    writeFileSync(join(root, 'spaces/a/space.config.ts'), config());
    const ordinary = generateSpaceManifest(await loadSelectedSpace(root, 'a'));
    assert.equal('collection_where' in ordinary, false);
    assert.deepEqual(manifest, { ...ordinary, collection_where: where }, 'the SQL Site pin sees the same collection');
    for (const [bad, pattern] of [
      [`{}`, /non-empty native filter/],
      [`{ field: { property: 'Status' }, op: 'equals', value: '{status}' }`, /fixed values/],
      [`{ field: { property: 'Status' }, op: 'equals', value: 'Building', when: 'active' }`, /do not use when/],
      [`{ field: { property: 'Status' }, op: 'is_empty', value: true }`, /takes no value/],
      [`{ field: { property: 'Status' }, op: 'equals' }`, /needs a value/],
      [`{ field: { property: 'Status' }, op: 'equals', value: undefined }`, /needs a value/],
      [`{ field: { property: 'Status' }, op: 'in', value: [] }`, /in takes a list/],
      [`{ field: { property: 'Status' }, op: 'in', value: ['Building', undefined] }`, /needs defined values/],
      [`{ field: { property: 'Status' }, op: 'in', value: ['Building', null] }`, /fixed values/],
      [`{ field: { property: 'Status' }, op: 'equals', value: { $param: 'status' } }`, /fixed values/],
      [`{ field: { property: 'Count' }, op: 'equals', value: Infinity }`, /fixed values/],
    ]) {
      writeFileSync(join(root, 'spaces/a/space.config.ts'), config(bad));
      await assert.rejects(loadSelectedSpace(root, 'a'), pattern, bad);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('collection.groupBy and openChildSpace emit manifest.collection_sidebar without changing manifest.collection', async () => {
  const { generateSpaceManifest } = await import('../src/runtime/space-platform.js');
  const root = fixture();
  const config = (extra = '', params = `stage: { type: 'enum', description: 'Stage filter', values: ['specing', 'building', 'later', 'shipped'] }`) =>
    `export default {
      name: 'Specs',
      description: 'Specs board',
      path: 'specs',
      entry: 'view.tsx',
      memory: { markdown: false, attachments: false, screenshot: false, snapshots: [] },
      params: { ${params} },
      resources: { roadmap: { kind: 'database', key: 'roadmap' } },
      collection: { database: 'roadmap', titleProperty: 'Name'${extra ? `, ${extra}` : ''} },
    };`;
  try {
    writeFileSync(join(root, 'spaces/a/view.tsx'), 'export default function View() { return null; }\n');
    writeFileSync(join(root, 'spaces/a/space.config.ts'), config());
    const ordinary = generateSpaceManifest(await loadSelectedSpace(root, 'a'));
    assert.equal('collection_sidebar' in ordinary, false);

    // String shorthand for groupBy
    writeFileSync(join(root, 'spaces/a/space.config.ts'), config(`groupBy: 'Status', openChildSpace: true`));
    const shorthand = generateSpaceManifest(await loadSelectedSpace(root, 'a'));
    assert.deepEqual(shorthand.collection, { database: 'roadmap', titleProperty: 'Name' });
    assert.deepEqual(shorthand.collection_sidebar, { group_by: { property: 'Status' }, open_child_space: true });
    assert.deepEqual(shorthand, { ...ordinary, collection_sidebar: shorthand.collection_sidebar }, 'Site pin stays identical');

    // Explicit groups with param, icon, values, ungroupedLabel
    writeFileSync(join(root, 'spaces/a/space.config.ts'), config(`
      openChildSpace: true,
      groupBy: {
        property: 'Status',
        param: 'stage',
        ungroupedLabel: 'Other',
        groups: [
          { key: 'specing', label: "Spec'ing", icon: 'phosphor:pencil-ruler', values: ["Spec'ing", 'Ready'] },
          { key: 'building', label: 'Building', icon: 'phosphor:hammer', values: ['Building', 'On Nightly'], params: { stage: 'building' } },
        ],
      }
    `));
    const explicit = generateSpaceManifest(await loadSelectedSpace(root, 'a'));
    assert.deepEqual(explicit.collection, { database: 'roadmap', titleProperty: 'Name' });
    assert.deepEqual(explicit.collection_sidebar, {
      group_by: {
        property: 'Status',
        param: 'stage',
        ungrouped_label: 'Other',
        groups: [
          { key: 'specing', label: "Spec'ing", icon: 'phosphor:pencil-ruler', values: ["Spec'ing", 'Ready'] },
          { key: 'building', label: 'Building', icon: 'phosphor:hammer', values: ['Building', 'On Nightly'], params: { stage: 'building' } },
        ],
      },
      open_child_space: true,
    });

    for (const [bad, pattern] of [
      [`openChildSpace: 'yes'`, /openChildSpace must be true or false/],
      [`groupBy: ''`, /select or status property/],
      [`groupBy: { property: 'Status', extra: 1 }`, /unsupported fields/],
      [`groupBy: { property: 'Status', param: 'missing' }`, /must name a param declared/],
      [`groupBy: { property: 'Status', groups: [] }`, /list 1 to 50/],
      [`groupBy: { property: 'Status', groups: [{ key: 'BadKey' }] }`, /lowercase key/],
      [`groupBy: { property: 'Status', groups: [{ key: '__ungrouped__' }] }`, /lowercase key/],
      [`groupBy: { property: 'Status', groups: [{ key: 'a' }, { key: 'a' }] }`, /duplicate group key/],
      [`groupBy: { property: 'Status', groups: [{ key: 'a', icon: 'not-phosphor' }] }`, /Phosphor icon/],
      [`groupBy: { property: 'Status', groups: [{ key: 'a', values: ['Building', 'building'] }] }`, /distinct option names/],
      [`groupBy: { property: 'Status', param: 'stage', groups: [{ key: 'unknown_stage' }] }`, /not a valid value for param/],
      [`groupBy: { property: 'Status', groups: [{ key: 'a', params: { stage: 'bad' } }] }`, /invalid value for param/],
      [`groupBy: { property: 'Status', groups: [{ key: 'a', params: { missing: 'x' } }] }`, /not a declared param/],
    ]) {
      writeFileSync(join(root, 'spaces/a/space.config.ts'), config(bad));
      await assert.rejects(loadSelectedSpace(root, 'a'), pattern, bad);
    }

    // Folder links must supply every required view param without a default (Finding #5).
    const reqParams = `stage: { type: 'enum', description: 'Stage', values: ['specing', 'building'] }, tenant: { type: 'text', description: 'Tenant', required: true }`;
    for (const [bad, pattern] of [
      [`groupBy: { property: 'Status', param: 'stage' }`, /missing required view param|must also supply required view param/],
      [`groupBy: { property: 'Status', param: 'stage', groups: [{ key: 'specing' }] }`, /missing required view param/],
      [`groupBy: { property: 'Status', groups: [{ key: 'specing', params: { stage: 'specing' } }] }`, /missing required view param/],
    ]) {
      writeFileSync(join(root, 'spaces/a/space.config.ts'), config(bad, reqParams));
      await assert.rejects(loadSelectedSpace(root, 'a'), pattern, bad);
    }
    writeFileSync(join(root, 'spaces/a/space.config.ts'), config(
      `groupBy: { property: 'Status', groups: [{ key: 'specing', params: { stage: 'specing', tenant: 'acme' } }] }`,
      reqParams,
    ));
    const complete = generateSpaceManifest(await loadSelectedSpace(root, 'a'));
    assert.deepEqual(complete.collection_sidebar.group_by.groups[0].params, { stage: 'specing', tenant: 'acme' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
