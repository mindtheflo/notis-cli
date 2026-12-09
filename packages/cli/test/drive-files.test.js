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
