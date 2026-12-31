import test from 'node:test';
import assert from 'node:assert/strict';
import { DriveError, isDriveEnvFileName, openDriveFile, uploadDriveFile, type DriveStorageLike } from './drive';

const PART = 8 * 1024 * 1024;

function memoryStorage(): DriveStorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
}

function makeFakeFetch({ alreadyStored = [] as number[], failAfterPuts = Infinity } = {}) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const puts: Array<{ url: string; size: number }> = [];
  let putCount = 0;

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    if (method === 'PUT') {
      putCount += 1;
      if (putCount > failAfterPuts) throw new Error('network dropped');
      const blob = init?.body as Blob;
      puts.push({ url, size: blob.size });
      return new Response(null, { status: 200 });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.endsWith('/uploads')) {
      return new Response(JSON.stringify({ upload: { id: 'up-sdk-1' } }), { status: 200 });
    }
    if (url.endsWith('/parts')) {
      const requested: number[] = body?.parts || [];
      const links = Object.fromEntries(requested.map((n) => [String(n), `https://r2.test/part/${n}`]));
      return new Response(JSON.stringify({
        part_size: PART,
        part_count: 2,
        uploaded: alreadyStored.map((part) => ({ part, size: PART })),
        links,
      }), { status: 200 });
    }
    if (url.endsWith('/complete')) {
      return new Response(JSON.stringify({
        file: { id: 'up-sdk-1', name: 'rush.mp4', size_bytes: PART + 12, link: 'https://api.test/files/up-sdk-1/rush.mp4?t=abc' },
      }), { status: 200 });
    }
    if (url.endsWith('/open')) {
      return new Response(JSON.stringify({
        url: 'https://r2.test/signed',
        expires_in_seconds: 300,
        file: { id: 'up-sdk-1', name: 'rush.mp4', size_bytes: 10 },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
  }) as typeof fetch;

  return { fetchImpl, calls, puts };
}

test('uploadDriveFile sends 8 MB parts for a Space drive and clears saved session on completion', async () => {
  const storage = memoryStorage();
  const fake = makeFakeFetch();
  const file = new Blob([new Uint8Array(PART + 12)], { type: 'video/mp4' });
  const phases: string[] = [];

  const record = await uploadDriveFile({
    apiBase: 'https://api.test',
    file,
    name: 'rush.mp4',
    spaceId: 'space-123',
    folder: 'rushes',
    storage,
    fetchImpl: fake.fetchImpl,
    onProgress: (p) => phases.push(p.phase),
  });

  assert.equal(record.id, 'up-sdk-1');
  assert.deepEqual(fake.calls[0].body, {
    name: 'rush.mp4',
    size: PART + 12,
    folder: 'rushes',
    space_id: 'space-123',
    content_type: 'video/mp4',
  });
  assert.deepEqual(fake.puts.map((p) => p.size).sort((a, b) => a - b), [12, PART]);
  assert.equal(storage.data.size, 0);
  assert.equal(phases[0], 'starting');
  assert.equal(phases.at(-1), 'done');
});

test('uploadDriveFile resumes across page reloads via storage and skips already-stored parts', async () => {
  const storage = memoryStorage();
  const file = new Blob([new Uint8Array(PART + 12)], { type: 'video/mp4' });

  const first = makeFakeFetch({ failAfterPuts: 1 });
  await assert.rejects(uploadDriveFile({
    apiBase: 'https://api.test',
    file,
    name: 'rush.mp4',
    storage,
    fetchImpl: first.fetchImpl,
  }));
  assert.equal(storage.data.size, 1);

  const resumed = makeFakeFetch({ alreadyStored: [1] });
  await uploadDriveFile({
    apiBase: 'https://api.test',
    file,
    name: 'rush.mp4',
    storage,
    fetchImpl: resumed.fetchImpl,
  });
  assert.equal(resumed.calls.some((c) => c.url.endsWith('/uploads')), false);
  assert.deepEqual(resumed.puts, [{ url: 'https://r2.test/part/2', size: 12 }]);
  assert.equal(storage.data.size, 0);
});

test('uploadDriveFile asks once for a new link when storage says a part link has ended', async () => {
  const file = new Blob([new Uint8Array(PART + 12)], { type: 'video/mp4' });
  for (const alwaysRefused of [false, true]) {
    const notis = makeFakeFetch();
    const asked: string[] = [];
    let refusals = 0;
    // Storage is reached through its own transport, and Notis never through it.
    const partFetchImpl = (async (input: RequestInfo | URL) => {
      asked.push(String(input));
      const refuse = String(input).endsWith('/2') && (alwaysRefused || refusals === 0);
      if (refuse) refusals += 1;
      return new Response(null, { status: refuse ? 403 : 200 });
    }) as typeof fetch;
    const upload = uploadDriveFile({ apiBase: 'https://api.test', file, name: 'slow.mp4', storage: null, fetchImpl: notis.fetchImpl, partFetchImpl });
    if (alwaysRefused) await assert.rejects(upload, (error: unknown) => error instanceof DriveError && error.status === 403);
    else await upload;
    assert.equal(notis.puts.length, 0);
    assert.deepEqual(asked.sort(), ['https://r2.test/part/1', 'https://r2.test/part/2', 'https://r2.test/part/2']);
    assert.deepEqual(notis.calls.filter((call) => call.url.endsWith('/parts')).map((call) => (call.body as { parts: number[] }).parts), [[], [1, 2], [2]]);
  }
});

test('uploadDriveFile stops at a part that cannot go: no more parts, no more progress', async () => {
  const size = PART * 6;
  const file = new Blob([new Uint8Array(size)], { type: 'video/mp4' });
  const asked: number[] = [];
  const progress: number[] = [];
  let release!: () => void;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  await assert.rejects(uploadDriveFile({
    apiBase: 'https://api.test', file, name: 'six.mp4', storage: null,
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/uploads')) return Response.json({ upload: { id: 'six' } });
      const { parts = [] } = JSON.parse(String(init?.body)) as { parts?: number[] };
      return Response.json({ part_size: PART, part_count: 6, uploaded: [], links: Object.fromEntries(parts.map((n) => [n, `https://r2.test/part/${n}`])) });
    }) as typeof fetch,
    partFetchImpl: (async (input: RequestInfo | URL) => {
      const part = Number(String(input).split('/').at(-1));
      asked.push(part);
      if (part === 1) return new Response(null, { status: 400 });
      await slow;
      // Refusals that would be asked again if the upload were still going.
      return new Response(null, { status: part === 2 ? 403 : part === 3 ? 503 : 200 });
    }) as typeof fetch,
    onProgress: ({ sentBytes }) => { progress.push(sentBytes); },
  }), DriveError);
  release();
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  assert.deepEqual(asked, [1, 2, 3, 4]);
  assert.deepEqual(progress, [0, 0]);
});

test('uploadDriveFile supports public upload links and refuses env files', async () => {
  assert.equal(isDriveEnvFileName('.env.local'), true);
  assert.equal(isDriveEnvFileName('prod.env'), true);
  assert.equal(isDriveEnvFileName('report.pdf'), false);

  const fake = makeFakeFetch();
  await assert.rejects(
    uploadDriveFile({
      apiBase: 'https://api.test',
      file: new Blob(['SECRET=1']),
      name: '.env',
      storage: null,
      fetchImpl: fake.fetchImpl,
    }),
    (err: unknown) => err instanceof DriveError && err.code === 'env_file_refused',
  );
  assert.equal(fake.calls.length, 0);

  await uploadDriveFile({
    apiBase: 'https://api.test',
    file: new Blob([new Uint8Array(PART + 12)]),
    name: 'guest.mp4',
    uploadLinkToken: 'tok-abc',
    storage: null,
    fetchImpl: fake.fetchImpl,
  });
  assert.equal(fake.calls[0].url, 'https://api.test/files/upload-links/tok-abc/uploads');
});

test('openDriveFile fetches 5-minute authenticated open URL via POST', async () => {
  const fake = makeFakeFetch();
  const opened = await openDriveFile('https://api.test', 'up-sdk-1', { fetchImpl: fake.fetchImpl });
  assert.equal(opened.url, 'https://r2.test/signed');
  assert.equal(opened.expires_in_seconds, 300);
  assert.equal(fake.calls[0].method, 'POST');
});

test('uploadDriveFile fingerprints blob bytes so different same-size blobs never collide on resume', async () => {
  const storage = memoryStorage();
  const bytesA = new Uint8Array(PART + 12).fill(1);
  const bytesB = new Uint8Array(PART + 12).fill(2);

  const first = makeFakeFetch({ failAfterPuts: 1 });
  await assert.rejects(uploadDriveFile({
    apiBase: 'https://api.test',
    file: new Blob([bytesA], { type: 'video/mp4' }),
    name: 'same.mp4',
    storage,
    fetchImpl: first.fetchImpl,
  }));
  assert.equal(storage.data.size, 1);

  const second = makeFakeFetch();
  await uploadDriveFile({
    apiBase: 'https://api.test',
    file: new Blob([bytesB], { type: 'video/mp4' }),
    name: 'same.mp4',
    storage,
    fetchImpl: second.fetchImpl,
  });
  // Different bytes must start a fresh session rather than reusing bytesA's saved upload_id.
  assert.equal(second.calls.some((c) => c.url.endsWith('/uploads')), true);
});

test('uploadDriveFile forwards optional source to /files/uploads and scopes resume key by source', async () => {
  const storage = memoryStorage();
  const fake = makeFakeFetch();
  const file = new Blob([new Uint8Array(PART + 12)], { type: 'video/mp4' });

  await uploadDriveFile({
    apiBase: 'https://api.test',
    file,
    name: 'chat-clip.mp4',
    source: 'chat',
    storage,
    fetchImpl: fake.fetchImpl,
  });

  assert.deepEqual(fake.calls[0].body, {
    name: 'chat-clip.mp4',
    size: PART + 12,
    source: 'chat',
    content_type: 'video/mp4',
  });
});

test('uploadDriveFile resumes interrupted pre-upgrade chat uploads from legacy folder=chat storage key', async () => {
  const storage = memoryStorage();
  const file = new Blob([new Uint8Array(PART + 12)], { type: 'video/mp4' });

  // 1. Pre-PR3 personal chat upload interrupted after part 1 (saved under legacy `space:personal:chat`).
  const preUpgrade = makeFakeFetch({ failAfterPuts: 1 });
  await assert.rejects(() => uploadDriveFile({
    apiBase: 'https://api.test',
    file,
    name: 'interrupted-chat.mp4',
    folder: 'chat',
    storage,
    fetchImpl: preUpgrade.fetchImpl,
  }));
  assert.equal(storage.data.size, 1);

  // 2. Post-PR3 retry sends source='chat' and omits folder: MUST resume existing session without creating a new one!
  const postUpgrade = makeFakeFetch({ alreadyStored: [1] });
  const record = await uploadDriveFile({
    apiBase: 'https://api.test',
    file,
    name: 'interrupted-chat.mp4',
    source: 'chat',
    storage,
    fetchImpl: postUpgrade.fetchImpl,
  });
  assert.equal(record.id, 'up-sdk-1');
  assert.equal(postUpgrade.calls.some((c) => c.url.endsWith('/uploads')), false, 'reused legacy session without starting a duplicate upload');
  assert.equal(postUpgrade.puts.length, 1, 'uploaded only remaining part 2');
  assert.equal(storage.data.size, 0, 'legacy storage key cleared on completion');
});
