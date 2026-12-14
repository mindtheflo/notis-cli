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
