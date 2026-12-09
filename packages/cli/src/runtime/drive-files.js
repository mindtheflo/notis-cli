import { open, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { httpRequest } from './transport.js';
import { usageError } from './errors.js';
import { isEnvFileName, ENV_FILE_MESSAGE } from './native-record-files.js';

// Unlimited storage (NOT-708): a big file goes to the person's drive in 8 MB parts, straight to the store.
// The server hands out a short link per part; a cut upload resumes from the parts the store already has,
// because the session id is remembered per file (path, size and modification time) under ~/.notis/uploads.
const MAX_BYTES = 50 * 1024 ** 3;
const LINKS_PER_REQUEST = 50;
const PARALLEL_PARTS = 4;

function isGone(error) {
  const status = error?.status ?? error?.statusCode ?? error?.httpStatus ?? error?.details?.status;
  return status === 404 || error?.code === 'upload_not_found' || error?.details?.error === 'upload_not_found';
}

function stateDir() { return join(process.env.NOTIS_HOME || join(homedir(), '.notis'), 'uploads'); }

function stateFile(path, stat) {
  const id = createHash('sha256').update(`${resolve(path)}\n${stat.size}\n${stat.mtimeMs}`).digest('hex').slice(0, 32);
  return join(stateDir(), `${id}.json`);
}

async function putPart(url, body, { signal, fetchImpl }) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetchImpl(url, { method: 'PUT', body, signal, headers: { 'content-length': String(body.length) } });
      if (response.ok) return;
      if (response.status < 500 || attempt >= 3) throw new Error(`The store refused a part (HTTP ${response.status}).`);
    } catch (error) {
      if (signal?.aborted || attempt >= 3) throw error;
    }
    await new Promise((done) => setTimeout(done, 1000 * 2 ** attempt));
  }
}

/** Upload one local file to the signed-in person's drive. Resumes a cut upload of the same file. */
export async function uploadDriveFileWithCliRuntime({ runtime, filePath, name, folder, contentType, signal, onProgress,
  request = httpRequest, fetchImpl = globalThis.fetch }) {
  if (!filePath) throw usageError('Choose a local file.');
  const fileName = name || basename(filePath);
  if (isEnvFileName(filePath) || isEnvFileName(fileName)) throw usageError(ENV_FILE_MESSAGE);
  const handle = await open(filePath, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1) throw usageError('Choose a regular, non-empty file.');
    if (stat.size > MAX_BYTES) throw usageError('One file can be up to 50 GB.');
    const remembered = stateFile(filePath, stat);
    let uploadId = null;
    try { uploadId = JSON.parse(await readFile(remembered, 'utf8')).upload_id; } catch { /* new upload */ }
    let plan = null;
    if (uploadId) {
      try {
        plan = (await request({ runtime, method: 'POST', path: `/files/uploads/${uploadId}/parts`, body: { parts: [] }, signal })).payload;
      } catch (error) {
        // Only an upload the server no longer knows starts over; any other failure keeps the progress for the next run.
        if (!isGone(error)) throw error;
        uploadId = null;
      }
    }
    if (!uploadId) {
      const started = (await request({ runtime, method: 'POST', path: '/files/uploads', signal,
        body: { name: fileName, size: stat.size, ...(folder ? { folder } : {}), ...(contentType ? { content_type: contentType } : {}) } })).payload;
      uploadId = started?.upload?.id;
      if (!uploadId) throw usageError('The upload could not start. Try again.');
      await mkdir(stateDir(), { recursive: true });
      await writeFile(remembered, JSON.stringify({ upload_id: uploadId, path: resolve(filePath) }), { mode: 0o600 });
      plan = (await request({ runtime, method: 'POST', path: `/files/uploads/${uploadId}/parts`, body: { parts: [] }, signal })).payload;
    }
    const partSize = plan.part_size;
    const count = plan.part_count;
    const done = new Set((plan.uploaded || []).filter((p) => p.size === Math.min(partSize, stat.size - (p.part - 1) * partSize)).map((p) => p.part));
    const missing = [];
    for (let n = 1; n <= count; n += 1) if (!done.has(n)) missing.push(n);
    let sent = done.size;
    onProgress?.({ sent, count });
    for (let i = 0; i < missing.length; i += LINKS_PER_REQUEST) {
      const batch = missing.slice(i, i + LINKS_PER_REQUEST);
      const { links } = (await request({ runtime, method: 'POST', path: `/files/uploads/${uploadId}/parts`, body: { parts: batch }, signal })).payload;
      const queue = [...batch];
      await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, queue.length) }, async () => {
        while (queue.length) {
          const n = queue.shift();
          const length = Math.min(partSize, stat.size - (n - 1) * partSize);
          const buffer = Buffer.alloc(length);
          let read = 0;
          while (read < length) {
            const { bytesRead } = await handle.read(buffer, read, length - read, (n - 1) * partSize + read);
            if (!bytesRead) throw usageError('The file changed while it was being sent. Start again.');
            read += bytesRead;
          }
          await putPart(links[String(n)], buffer, { signal, fetchImpl });
          sent += 1;
          onProgress?.({ sent, count });
        }
      }));
    }
    const result = (await request({ runtime, method: 'POST', path: `/files/uploads/${uploadId}/complete`, body: {}, signal })).payload;
    await rm(remembered, { force: true });
    if (!result?.file?.link) throw usageError('The upload is not confirmed. Run the same command again to resume it.');
    return result.file;
  } finally {
    await handle.close();
  }
}

/** The signed-in person's files, newest first, and the storage they use. */
export async function listDriveFilesWithCliRuntime({ runtime, signal, request = httpRequest }) {
  return (await request({ runtime, method: 'GET', path: '/files', signal })).payload;
}
