/**
 * Unlimited Storage (NOT-708) browser & Space drive client.
 *
 * Supports resumable 8 MB multipart uploads up to 50 GB directly to Cloudflare R2
 * for personal drives, Space drives, and 24-hour public upload links. Session ids
 * persist in storage across page reloads so interrupted uploads resume from the
 * parts R2 already holds.
 */

export const DRIVE_MAX_BYTES = 50 * 1024 ** 3;
const LINKS_PER_REQUEST = 50;
const PARALLEL_PARTS = 4;
const SESSION_PREFIX = 'notis:drive-upload:v1:';

export interface DriveFileRecord {
  id: string;
  name: string;
  folder?: string | null;
  space_id?: string | null;
  size_bytes: number;
  content_type?: string | null;
  status?: string;
  source?: string;
  sha256?: string | null;
  link?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  trash_expires_at?: string | null;
}

export interface DriveUploadProgress {
  phase: 'starting' | 'uploading' | 'completing' | 'done';
  sentParts: number;
  totalParts: number;
  sentBytes: number;
  totalBytes: number;
}

export interface DriveStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DriveUploadOptions {
  apiBase: string;
  file: Blob;
  name?: string;
  folder?: string;
  spaceId?: string;
  source?: string;
  contentType?: string;
  /** When set, uploads via the public 24-hour upload-link endpoints without auth. */
  uploadLinkToken?: string;
  authHeaders?: Record<string, string>;
  onProgress?: (progress: DriveUploadProgress) => void;
  signal?: AbortSignal;
  storage?: DriveStorageLike | null;
  fetchImpl?: typeof fetch;
  /** Sends the bytes of each part to storage. Notis itself is still called through `fetchImpl`. */
  partFetchImpl?: typeof fetch;
}

export class DriveError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status = 0,
  ) {
    super(message);
    this.name = 'DriveError';
  }
}

export function isDriveEnvFileName(name: string): boolean {
  const leaf = name.split(/[\\/]/).pop()?.trim().toLowerCase() ?? '';
  if (!leaf) return false;
  return (
    leaf === '.env' ||
    leaf === '.envrc' ||
    leaf.startsWith('.env.') ||
    leaf.startsWith('.env-') ||
    leaf.startsWith('.env_') ||
    leaf.endsWith('.env')
  );
}

function defaultStorage(): DriveStorageLike | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

const FINGERPRINT_SLICE_BYTES = 64 * 1024;

async function blobFingerprint(file: Blob): Promise<string> {
  const head = new Uint8Array(await file.slice(0, Math.min(file.size, FINGERPRINT_SLICE_BYTES)).arrayBuffer());
  const midStart = Math.max(head.length, Math.floor((file.size - FINGERPRINT_SLICE_BYTES) / 2));
  const midEnd = Math.min(file.size, midStart + FINGERPRINT_SLICE_BYTES);
  const middle = midEnd > midStart
    ? new Uint8Array(await file.slice(midStart, midEnd).arrayBuffer())
    : new Uint8Array(0);
  const tailStart = Math.max(midEnd, file.size - FINGERPRINT_SLICE_BYTES);
  const tail = tailStart < file.size
    ? new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer())
    : new Uint8Array(0);
  const combined = new Uint8Array(head.length + middle.length + tail.length);
  combined.set(head, 0);
  combined.set(middle, head.length);
  combined.set(tail, head.length + middle.length);
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', combined);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
  }
  // Deterministic FNV-1a fallback if WebCrypto is unavailable in a restricted runtime.
  let h1 = 0x811c9dc5;
  for (let i = 0; i < combined.length; i += 1) {
    h1 ^= combined[i];
    h1 = Math.imul(h1, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0');
}

async function sessionStorageKey(scope: string, fileName: string, file: Blob): Promise<string> {
  const lastModified = 'lastModified' in file && typeof (file as File).lastModified === 'number'
    ? (file as File).lastModified
    : 0;
  const fp = await blobFingerprint(file);
  return `${SESSION_PREFIX}${scope}:${fileName}:${file.size}:${lastModified}:${fp}`;
}

async function apiJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<T> {
  const res = await fetchImpl(url, init);
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  if (!res.ok) {
    const code = typeof body.error === 'string' ? body.error : `http_${res.status}`;
    const message = typeof body.message === 'string' ? body.message : `Request failed (HTTP ${res.status}).`;
    throw new DriveError(message, code, res.status);
  }
  return body as T;
}

async function putPartWithRetry(
  fetchImpl: typeof fetch,
  firstUrl: string,
  chunk: Blob,
  renewUrl: () => Promise<string>,
  /** The upload ended with another part: this one is not tried again. */
  ended: () => boolean,
  signal?: AbortSignal,
): Promise<void> {
  let url = firstUrl;
  let renewed = false;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetchImpl(url, { method: 'PUT', body: chunk, signal });
      if (response.ok) return;
      // A link lasts an hour: on a slow or interrupted connection it can end before its part goes.
      if (response.status === 403 && !renewed && !ended()) {
        url = await renewUrl();
        renewed = true;
        continue;
      }
      if (response.status < 500 || attempt >= 3) {
        throw new DriveError(`Storage refused an upload part (HTTP ${response.status}).`, 'part_upload_failed', response.status);
      }
    } catch (error) {
      // Asking again cannot change these answers, except for "too slow" and "too many at once".
      const settled = error instanceof DriveError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);
      if (signal?.aborted || settled || ended() || attempt >= 3) throw error;
    }
    await new Promise((done) => setTimeout(done, 1000 * 2 ** attempt));
    if (ended()) throw new DriveError('The upload ended.', 'upload_ended');
  }
}

/**
 * Upload a file (up to 50 GB) directly to Notis R2 in 8 MB parts.
 * Automatically resumes from already-uploaded parts across retries or page reloads.
 */
export async function uploadDriveFile(options: DriveUploadOptions): Promise<DriveFileRecord> {
  const {
    apiBase,
    file,
    folder,
    spaceId,
    source,
    contentType,
    uploadLinkToken,
    authHeaders = {},
    onProgress,
    signal,
    fetchImpl = globalThis.fetch,
    partFetchImpl = fetchImpl,
  } = options;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const fileName = (options.name || ('name' in file && typeof (file as File).name === 'string' ? (file as File).name : 'file')).trim();
  if (!fileName) throw new DriveError('Choose a file name.', 'invalid_name', 400);
  if (isDriveEnvFileName(fileName)) {
    throw new DriveError('Env files hold secrets and are never stored in Notis.', 'env_file_refused', 400);
  }
  if (!file || file.size < 1) {
    throw new DriveError('Choose a non-empty file.', 'empty_file', 400);
  }
  if (file.size > DRIVE_MAX_BYTES) {
    throw new DriveError('One file can be up to 50 GB.', 'file_too_large', 413);
  }

  const base = apiBase.replace(/\/+$/, '');
  const uploadsBase = uploadLinkToken
    ? `${base}/files/upload-links/${encodeURIComponent(uploadLinkToken)}/uploads`
    : `${base}/files/uploads`;
  const scope = uploadLinkToken
    ? `link:${uploadLinkToken}`
    : `space:${spaceId || 'personal'}:${folder || ''}${source ? `:${source}` : ''}`;
  const key = await sessionStorageKey(scope, fileName, file);
  const legacyScope = !uploadLinkToken && source === 'chat'
    ? (!spaceId && !folder
      ? 'space:personal:chat'
      : spaceId && folder === 'chat'
        ? `space:${spaceId}:chat`
        : null)
    : null;
  const legacyKey = legacyScope ? await sessionStorageKey(legacyScope, fileName, file) : null;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...authHeaders };

  onProgress?.({ phase: 'starting', sentParts: 0, totalParts: 0, sentBytes: 0, totalBytes: file.size });

  let uploadId: string | null = null;
  let matchedStorageKey: string | null = null;
  try {
    const raw = storage?.getItem(key);
    if (raw) {
      uploadId = (JSON.parse(raw) as { upload_id?: string }).upload_id ?? null;
      if (uploadId) matchedStorageKey = key;
    } else if (legacyKey) {
      const legacyRaw = storage?.getItem(legacyKey);
      if (legacyRaw) {
        uploadId = (JSON.parse(legacyRaw) as { upload_id?: string }).upload_id ?? null;
        if (uploadId) matchedStorageKey = legacyKey;
      }
    }
  } catch {
    uploadId = null;
    matchedStorageKey = null;
  }

  interface PartsPlan {
    part_size: number;
    part_count: number;
    uploaded?: Array<{ part: number; size: number }>;
    links?: Record<string, string>;
  }

  let plan: PartsPlan | null = null;
  if (uploadId) {
    try {
      plan = await apiJson<PartsPlan>(fetchImpl, `${uploadsBase}/${encodeURIComponent(uploadId)}/parts`, {
        method: 'POST', headers, body: JSON.stringify({ parts: [] }), signal,
      });
    } catch (error) {
      if (error instanceof DriveError && (error.status === 404 || error.code === 'upload_not_found')) {
        try {
          if (matchedStorageKey) storage?.removeItem(matchedStorageKey);
        } catch {
          // ignore
        }
        uploadId = null;
      } else {
        throw error;
      }
    }
  }

  if (!uploadId) {
    const started = await apiJson<{ upload?: { id?: string } }>(fetchImpl, uploadsBase, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: fileName,
        size: file.size,
        ...(folder ? { folder } : {}),
        ...(spaceId && !uploadLinkToken ? { space_id: spaceId } : {}),
        ...(source && !uploadLinkToken ? { source } : {}),
        ...(contentType || file.type ? { content_type: contentType || file.type } : {}),
      }),
      signal,
    });
    uploadId = started.upload?.id ?? null;
    if (!uploadId) throw new DriveError('Could not start the upload.', 'upload_start_failed', 500);
    try {
      storage?.setItem(key, JSON.stringify({ upload_id: uploadId }));
    } catch {
      // Private browsing / quota full: proceed without persistence.
    }
    plan = await apiJson<PartsPlan>(fetchImpl, `${uploadsBase}/${encodeURIComponent(uploadId)}/parts`, {
      method: 'POST', headers, body: JSON.stringify({ parts: [] }), signal,
    });
  }

  const partSize = plan!.part_size;
  const totalParts = plan!.part_count;
  const done = new Set<number>(
    (plan!.uploaded || [])
      .filter((p) => p.size === Math.min(partSize, file.size - (p.part - 1) * partSize))
      .map((p) => p.part),
  );
  const missing: number[] = [];
  for (let n = 1; n <= totalParts; n += 1) {
    if (!done.has(n)) missing.push(n);
  }

  let sentParts = done.size;
  let sentBytes = 0;
  for (const n of done) sentBytes += Math.min(partSize, file.size - (n - 1) * partSize);
  onProgress?.({ phase: 'uploading', sentParts, totalParts, sentBytes, totalBytes: file.size });

  const partsUrl = `${uploadsBase}/${encodeURIComponent(uploadId)}/parts`;
  const linksFor = async (parts: number[]) => (await apiJson<PartsPlan>(fetchImpl, partsUrl, {
    method: 'POST', headers, body: JSON.stringify({ parts }), signal,
  })).links ?? {};
  const linkOf = (links: Record<string, string>, part: number) => {
    const url = links[String(part)];
    if (!url) throw new DriveError(`Missing upload URL for part ${part}.`, 'missing_part_url', 500);
    return url;
  };

  for (let i = 0; i < missing.length; i += LINKS_PER_REQUEST) {
    const batch = missing.slice(i, i + LINKS_PER_REQUEST);
    const links = await linksFor(batch);
    const queue = [...batch];
    // One part that cannot go ends the upload: the others stop after the part they are on, and report nothing more.
    let ended = false;
    await Promise.all(
      Array.from({ length: Math.min(PARALLEL_PARTS, queue.length) }, async () => {
        while (!ended && queue.length > 0) {
          const n = queue.shift()!;
          const start = (n - 1) * partSize;
          const end = Math.min(file.size, start + partSize);
          const chunk = file.slice(start, end);
          try {
            await putPartWithRetry(partFetchImpl, linkOf(links, n), chunk, async () => linkOf(await linksFor([n]), n), () => ended, signal);
          } catch (error) {
            ended = true;
            throw error;
          }
          if (ended) return;
          sentParts += 1;
          sentBytes += end - start;
          onProgress?.({ phase: 'uploading', sentParts, totalParts, sentBytes, totalBytes: file.size });
        }
      }),
    );
  }

  onProgress?.({ phase: 'completing', sentParts, totalParts, sentBytes, totalBytes: file.size });
  const completed = await apiJson<{ file?: DriveFileRecord }>(fetchImpl, `${uploadsBase}/${encodeURIComponent(uploadId)}/complete`, {
    method: 'POST', headers, body: JSON.stringify({}), signal,
  });
  try {
    storage?.removeItem(key);
    if (legacyKey) storage?.removeItem(legacyKey);
  } catch {
    // ignore
  }
  if (!completed.file) {
    throw new DriveError('Upload was not confirmed. Retry to resume.', 'upload_unconfirmed', 500);
  }
  onProgress?.({ phase: 'done', sentParts: totalParts, totalParts, sentBytes: file.size, totalBytes: file.size });
  return completed.file;
}

/** Mint a 5-minute authenticated open URL for a drive file (used by Portal and Space players). */
export async function openDriveFile(
  apiBase: string,
  fileId: string,
  options: { authHeaders?: Record<string, string>; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<{ url: string; expires_in_seconds: number; file: DriveFileRecord }> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const base = apiBase.replace(/\/+$/, '');
  const raw = await apiJson<{ url: string; expires_in_seconds?: number; expires_in?: number; file: DriveFileRecord }>(
    fetchImpl,
    `${base}/files/${encodeURIComponent(fileId)}/open`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(options.authHeaders ?? {}) },
      body: JSON.stringify({}),
      signal: options.signal,
    },
  );
  return {
    url: raw.url,
    expires_in_seconds: raw.expires_in_seconds ?? raw.expires_in ?? 300,
    file: raw.file,
  };
}
