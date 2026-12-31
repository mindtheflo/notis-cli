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

const FINGERPRINT_SLICE_BYTES = 64 * 1024;

async function readChunk(handle, offset, length) {
  const buf = Buffer.alloc(length);
  let total = 0;
  while (total < length) {
    const { bytesRead } = await handle.read(buf, total, length - total, offset + total);
    if (!bytesRead) break;
    total += bytesRead;
  }
  return total === length ? buf : buf.subarray(0, total);
}

async function fileFingerprint(handle, size) {
  const hash = createHash('sha256');
  const headLen = Math.min(size, FINGERPRINT_SLICE_BYTES);
  hash.update(await readChunk(handle, 0, headLen));
  const midStart = Math.max(headLen, Math.floor((size - FINGERPRINT_SLICE_BYTES) / 2));
  const midEnd = Math.min(size, midStart + FINGERPRINT_SLICE_BYTES);
  if (midEnd > midStart) {
    hash.update(await readChunk(handle, midStart, midEnd - midStart));
  }
  const tailStart = Math.max(midEnd, size - FINGERPRINT_SLICE_BYTES);
  if (tailStart < size) {
    hash.update(await readChunk(handle, tailStart, size - tailStart));
  }
  return hash.digest('hex').slice(0, 24);
}

function stateFile(path, stat, { spaceId = '', folder = '', fileName = '', fingerprint = '' } = {}) {
  const key = [resolve(path), stat.size, stat.mtimeMs, fingerprint, spaceId || '', folder || '', fileName || ''].join('\n');
  const id = createHash('sha256').update(key).digest('hex').slice(0, 32);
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

/** Upload one local file to the signed-in person's drive (or a Space drive). Resumes a cut upload of the same file. */
export async function uploadDriveFileWithCliRuntime({ runtime, filePath, name, folder, spaceId, contentType, signal, onProgress,
  request = httpRequest, fetchImpl = globalThis.fetch }) {
  if (!filePath) throw usageError('Choose a local file.');
  const fileName = name || basename(filePath);
  if (isEnvFileName(filePath) || isEnvFileName(fileName)) throw usageError(ENV_FILE_MESSAGE);
  const handle = await open(filePath, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1) throw usageError('Choose a regular, non-empty file.');
    if (stat.size > MAX_BYTES) throw usageError('One file can be up to 50 GB.');
    const fingerprint = await fileFingerprint(handle, stat.size);
    const remembered = stateFile(filePath, stat, { spaceId, folder, fileName, fingerprint });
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
        body: {
          name: fileName,
          size: stat.size,
          ...(folder ? { folder } : {}),
          ...(spaceId ? { space_id: spaceId } : {}),
          ...(contentType ? { content_type: contentType } : {}),
        } })).payload;
      uploadId = started?.upload?.id;
      if (!uploadId) throw usageError('The upload could not start. Try again.');
      await mkdir(stateDir(), { recursive: true });
      await writeFile(remembered, JSON.stringify({
        upload_id: uploadId,
        path: resolve(filePath),
        ...(spaceId ? { space_id: spaceId } : {}),
        ...(folder ? { folder } : {}),
        name: fileName,
      }), { mode: 0o600 });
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

/** Pull a public http(s) URL directly into the person's drive (or a Space drive) on the server. */
export async function fetchUrlToDriveWithCliRuntime({ runtime, url, name, folder, spaceId, signal, request = httpRequest }) {
  if (!url) throw usageError('Pass a URL to fetch.');
  const payload = (await request({
    runtime, method: 'POST', path: '/files/fetch', signal,
    body: {
      url,
      ...(name ? { name } : {}),
      ...(folder ? { folder } : {}),
      ...(spaceId ? { space_id: spaceId } : {}),
    },
  })).payload;
  return payload?.file || payload;
}

/** The signed-in person's files (or a Space's files), newest first, and storage used. */
export async function listDriveFilesWithCliRuntime({ runtime, spaceId, folder, query, limit, includeInternal = false, signal, request = httpRequest }) {
  const params = new URLSearchParams();
  if (spaceId) params.set('space_id', spaceId);
  if (folder) params.set('folder', folder);
  if (query) params.set('q', query);
  if (limit !== undefined && limit !== null) params.set('limit', String(limit));
  if (includeInternal) params.set('include_internal', '1');
  const qs = params.toString();
  return (await request({ runtime, method: 'GET', path: qs ? `/files?${qs}` : '/files', signal })).payload;
}

/** Download one file from the drive using a 5-minute authenticated open URL. */
export async function downloadDriveFileWithCliRuntime({ runtime, fileId, outputPath, signal,
  request = httpRequest, fetchImpl = globalThis.fetch }) {
  if (!fileId) throw usageError('Pass a file id.');
  const opened = (await request({ runtime, method: 'POST', path: `/files/${encodeURIComponent(fileId)}/open`, body: {}, signal })).payload;
  const url = opened?.url;
  if (!url) throw usageError('Could not open that file.');
  const response = await fetchImpl(url, { method: 'GET', signal });
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const dest = resolve(outputPath || opened?.file?.name || `${fileId}.bin`);
  await writeFile(dest, bytes);
  return { file: opened.file, path: dest, size_bytes: bytes.length };
}

/** Move a drive file to the 30-day bin. */
export async function deleteDriveFileWithCliRuntime({ runtime, fileId, signal, request = httpRequest }) {
  if (!fileId) throw usageError('Pass a file id.');
  return (await request({ runtime, method: 'DELETE', path: `/files/${encodeURIComponent(fileId)}`, signal })).payload;
}

/** Restore a file from the 30-day bin. */
export async function restoreDriveFileWithCliRuntime({ runtime, fileId, signal, request = httpRequest }) {
  if (!fileId) throw usageError('Pass a file id.');
  return (await request({ runtime, method: 'POST', path: `/files/${encodeURIComponent(fileId)}/restore`, body: {}, signal })).payload;
}

/** Create a revocable share link (default 7 days) for a drive file. */
export async function shareDriveFileWithCliRuntime({ runtime, fileId, expiryDays, signal, request = httpRequest }) {
  if (!fileId) throw usageError('Pass a file id.');
  return (await request({
    runtime, method: 'POST', path: `/files/${encodeURIComponent(fileId)}/share`, signal,
    body: expiryDays !== undefined ? { expiry_days: Number(expiryDays) } : {},
  })).payload;
}

/** List active share links (metadata only, never raw tokens). */
export async function listShareLinksWithCliRuntime({ runtime, fileId, spaceId, signal, request = httpRequest }) {
  const params = new URLSearchParams();
  if (fileId) params.set('file_id', fileId);
  if (spaceId) params.set('space_id', spaceId);
  const qs = params.toString();
  return (await request({ runtime, method: 'GET', path: qs ? `/files/links?${qs}` : '/files/links', signal })).payload;
}

/** Revoke one share link by link id, or all links for a file id. */
export async function revokeShareLinkWithCliRuntime({ runtime, linkId, fileId, signal, request = httpRequest }) {
  if (linkId) {
    return (await request({ runtime, method: 'POST', path: `/files/links/${encodeURIComponent(linkId)}/revoke`, body: {}, signal })).payload;
  }
  if (fileId) {
    return (await request({ runtime, method: 'POST', path: `/files/${encodeURIComponent(fileId)}/revoke`, body: {}, signal })).payload;
  }
  throw usageError('Pass --link <link-id> or <file-id>.');
}

/** Show storage usage breakdown, plan allowance, Space breakdown, and estimated overage. */
export async function getStorageUsageWithCliRuntime({ runtime, signal, request = httpRequest }) {
  return (await request({ runtime, method: 'GET', path: '/files/usage', signal })).payload;
}

/** List files currently in the 30-day bin. */
export async function listBinWithCliRuntime({ runtime, spaceId, signal, request = httpRequest }) {
  const qs = spaceId ? `?space_id=${encodeURIComponent(spaceId)}` : '';
  return (await request({ runtime, method: 'GET', path: `/files/bin${qs}`, signal })).payload;
}

/** Create a 24-hour public upload link targeting a folder or Space. */
export async function createUploadLinkWithCliRuntime({ runtime, folder, spaceId, expiresHours, maxBytes, signal, request = httpRequest }) {
  return (await request({
    runtime, method: 'POST', path: '/files/upload-links', signal,
    body: {
      ...(folder ? { folder } : {}),
      ...(spaceId ? { space_id: spaceId } : {}),
      ...(expiresHours !== undefined ? { expires_hours: Number(expiresHours) } : {}),
      ...(maxBytes !== undefined ? { max_bytes: Number(maxBytes) } : {}),
    },
  })).payload;
}
