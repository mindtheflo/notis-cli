import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uploadDriveFileWithCliRuntime } from '../src/runtime/drive-files.js';

const PART = 8 * 1024 * 1024;

async function fixture(t, size) {
  const dir = await mkdtemp(join(tmpdir(), 'drive-file-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.NOTIS_HOME = join(dir, 'home');
  const filePath = join(dir, 'clip.mp4');
  await writeFile(filePath, Buffer.alloc(size, 7));
  return { dir, filePath };
}

function fakeServer({ alreadyStored = [] } = {}) {
  const calls = [], puts = [];
  let started = 0;
  const request = async ({ method, path, body }) => {
    calls.push({ method, path, body });
    if (path === '/files/uploads') { started += 1; return { payload: { upload: { id: 'up-1' } } }; }
    if (path.endsWith('/parts')) {
      return { payload: { part_size: PART, part_count: 3, uploaded: alreadyStored.map((part) => ({ part, size: PART })),
        links: Object.fromEntries((body.parts || []).map((n) => [String(n), `https://store.test/${n}`])) } };
    }
    if (path.endsWith('/complete')) return { payload: { file: { id: 'up-1', name: 'clip.mp4', link: 'https://api.test/files/up-1/clip.mp4?t=x' } } };
    throw new Error(`unexpected ${path}`);
  };
  const fetchImpl = async (url, { body }) => { puts.push([url, body.length]); return { ok: true, status: 200 }; };
  return { request, fetchImpl, calls, puts, started: () => started };
}

test('a big file goes up in 8 MB parts straight to the store and is then finished', async (t) => {
  const { filePath } = await fixture(t, 2 * PART + 5);
  const server = fakeServer();
  const file = await uploadDriveFileWithCliRuntime({ runtime: {}, filePath, folder: 'videos', ...server });
  assert.equal(file.link, 'https://api.test/files/up-1/clip.mp4?t=x');
  assert.deepEqual(server.puts.map(([, size]) => size).sort((a, b) => a - b), [5, PART, PART]);
  assert.deepEqual(server.calls[0].body, { name: 'clip.mp4', size: 2 * PART + 5, folder: 'videos' });
  assert.equal(server.calls.at(-1).path, '/files/uploads/up-1/complete');
});

test('a cut upload resumes the same session and sends only the missing parts', async (t) => {
  const { filePath } = await fixture(t, 2 * PART + 5);
  const failing = fakeServer();
  let left = 1;
  const cut = async (url, init) => { if (left-- <= 0) throw new Error('network gone'); return failing.fetchImpl(url, init); };
  await assert.rejects(uploadDriveFileWithCliRuntime({ runtime: {}, filePath, request: failing.request, fetchImpl: cut }));
  assert.equal((await readdir(join(process.env.NOTIS_HOME, 'uploads'))).length, 1);
  const resumed = fakeServer({ alreadyStored: [1] });
  await uploadDriveFileWithCliRuntime({ runtime: {}, filePath, ...resumed });
  assert.equal(resumed.started(), 0);
  assert.deepEqual(resumed.puts.map(([url]) => url).sort(), ['https://store.test/2', 'https://store.test/3']);
  assert.equal((await readdir(join(process.env.NOTIS_HOME, 'uploads'))).length, 0);
});

test('env files are refused before anything is sent', async (t) => {
  const { dir } = await fixture(t, 1);
  const filePath = join(dir, '.env');
  await writeFile(filePath, 'SECRET=1');
  const server = fakeServer();
  await assert.rejects(uploadDriveFileWithCliRuntime({ runtime: {}, filePath, ...server }), /Env files/);
  assert.equal(server.calls.length, 0);
});

test('Space uploads pass space_id and all new drive operations hit the right endpoints', async (t) => {
  const { dir, filePath } = await fixture(t, 16);
  const {
    createUploadLinkWithCliRuntime,
    deleteDriveFileWithCliRuntime,
    downloadDriveFileWithCliRuntime,
    fetchUrlToDriveWithCliRuntime,
    getStorageUsageWithCliRuntime,
    listBinWithCliRuntime,
    listDriveFilesWithCliRuntime,
    listShareLinksWithCliRuntime,
    restoreDriveFileWithCliRuntime,
    revokeShareLinkWithCliRuntime,
    shareDriveFileWithCliRuntime,
  } = await import('../src/runtime/drive-files.js');

  const calls = [];
  const request = async ({ method, path, body }) => {
    calls.push({ method, path, body });
    if (path === '/files/uploads') return { payload: { upload: { id: 'up-sp' } } };
    if (path.endsWith('/parts')) return { payload: { part_size: PART, part_count: 1, uploaded: [], links: { '1': 'https://store.test/1' } } };
    if (path.endsWith('/complete')) return { payload: { file: { id: 'up-sp', name: 'clip.mp4', link: 'https://api.test/files/up-sp/clip.mp4?t=x' } } };
    if (path.endsWith('/open')) return { payload: { url: 'https://store.test/dl', file: { id: 'f1', name: 'dl.bin' } } };
    return { payload: { ok: true, file: { id: 'f1', name: 'x', link: 'https://api.test/files/f1/x?t=y' }, links: [], files: [], total_bytes: 0 } };
  };
  const fetchImpl = async (url, init) => {
    if (init?.method === 'PUT') return { ok: true, status: 200 };
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('hello-bytes') };
  };

  await uploadDriveFileWithCliRuntime({ runtime: {}, filePath, spaceId: 'sp-1', folder: 'rushes', request, fetchImpl });
  assert.deepEqual(calls[0].body, { name: 'clip.mp4', size: 16, folder: 'rushes', space_id: 'sp-1' });

  await fetchUrlToDriveWithCliRuntime({ runtime: {}, url: 'https://example.com/a.pdf', spaceId: 'sp-1', folder: 'docs', request });
  await listDriveFilesWithCliRuntime({ runtime: {}, spaceId: 'sp-1', folder: 'docs', query: 'a', limit: 10, request });
  const dl = await downloadDriveFileWithCliRuntime({ runtime: {}, fileId: 'f1', outputPath: join(dir, 'out.bin'), request, fetchImpl });
  assert.equal(dl.size_bytes, 11);
  await deleteDriveFileWithCliRuntime({ runtime: {}, fileId: 'f1', request });
  await restoreDriveFileWithCliRuntime({ runtime: {}, fileId: 'f1', request });
  await shareDriveFileWithCliRuntime({ runtime: {}, fileId: 'f1', expiryDays: 7, request });
  await listShareLinksWithCliRuntime({ runtime: {}, fileId: 'f1', request });
  await revokeShareLinkWithCliRuntime({ runtime: {}, linkId: 'lnk-1', request });
  await revokeShareLinkWithCliRuntime({ runtime: {}, fileId: 'f1', request });
  await getStorageUsageWithCliRuntime({ runtime: {}, request });
  await listBinWithCliRuntime({ runtime: {}, spaceId: 'sp-1', request });
  await createUploadLinkWithCliRuntime({ runtime: {}, folder: 'inbox', spaceId: 'sp-1', expiresHours: 24, request });

  const paths = calls.map((c) => `${c.method} ${c.path}`);
  assert.ok(paths.includes('POST /files/fetch'));
  assert.ok(paths.includes('GET /files?space_id=sp-1&folder=docs&q=a&limit=10'));
  assert.ok(paths.includes('POST /files/f1/open'));
  assert.ok(paths.includes('DELETE /files/f1'));
  assert.ok(paths.includes('POST /files/f1/restore'));
  assert.ok(paths.includes('POST /files/f1/share'));
  assert.ok(paths.includes('GET /files/links?file_id=f1'));
  assert.ok(paths.includes('POST /files/links/lnk-1/revoke'));
  assert.ok(paths.includes('POST /files/f1/revoke'));
  assert.ok(paths.includes('GET /files/usage'));
  assert.ok(paths.includes('GET /files/bin?space_id=sp-1'));
  assert.ok(paths.includes('POST /files/upload-links'));
});

test('cut uploads of the same local file to different folders or remote names use separate resume sessions', async (t) => {
  const { filePath } = await fixture(t, 2 * PART + 5);
  const failing = fakeServer();
  let left = 1;
  const cut = async (url, init) => { if (left-- <= 0) throw new Error('network gone'); return failing.fetchImpl(url, init); };
  await assert.rejects(uploadDriveFileWithCliRuntime({ runtime: {}, filePath, folder: 'folder-a', name: 'a.mp4', request: failing.request, fetchImpl: cut }));
  const other = fakeServer();
  await uploadDriveFileWithCliRuntime({ runtime: {}, filePath, folder: 'folder-b', name: 'b.mp4', ...other });
  assert.equal(other.started(), 1);
  assert.deepEqual(other.calls[0].body, { name: 'b.mp4', size: 2 * PART + 5, folder: 'folder-b' });
});

test('files list omits include_internal by default and sends include_internal=1 when requested', async () => {
  const { listDriveFilesWithCliRuntime } = await import('../src/runtime/drive-files.js');
  const { filesCommandSpecs } = await import('../src/command-specs/files.js');
  const listSpec = filesCommandSpecs.find((spec) => spec.command_path.join(' ') === 'files list');
  assert.ok(listSpec?.args_schema?.options?.some((opt) => opt.flags === '--include-internal'));

  const paths = [];
  const request = async ({ method, path }) => {
    paths.push(`${method} ${path}`);
    return { payload: { files: [], used_bytes: 0 } };
  };
  await listDriveFilesWithCliRuntime({ runtime: {}, folder: 'docs', request });
  await listDriveFilesWithCliRuntime({ runtime: {}, folder: 'docs', includeInternal: true, request });
  assert.deepEqual(paths, [
    'GET /files?folder=docs',
    'GET /files?folder=docs&include_internal=1',
  ]);
});
