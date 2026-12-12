import assert from 'node:assert/strict';
import test from 'node:test';

import { createQueryClient } from './queryCache';

function gate<T>() {
  let open!: (value: T) => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => { open = resolve; fail = reject; });
  return { promise, open, fail };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a read of every page shows its first page while the rest loads', async () => {
  const client = createQueryClient();
  const rest = gate<string[]>();
  const done = client.fetch<string[]>('k', async (publish) => {
    publish?.(['a']);
    return rest.promise;
  });
  await tick();
  const first = client.getSnapshot<string[]>('k');
  assert.deepEqual(first.data, ['a']);
  assert.equal(first.hasData, true);
  assert.equal(first.isFetching, true, 'still loading the other pages');
  rest.open(['a', 'b']);
  await done;
  const all = client.getSnapshot<string[]>('k');
  assert.deepEqual(all.data, ['a', 'b']);
  assert.equal(all.isFetching, false);
});

test('a reread never shrinks the rows already shown to its first page', async () => {
  const client = createQueryClient();
  await client.fetch<string[]>('k', async () => ['a', 'b', 'c']);
  client.invalidate('k');
  const rest = gate<string[]>();
  const done = client.fetch<string[]>('k', async (publish) => { publish?.(['a']); return rest.promise; });
  await tick();
  assert.deepEqual(client.getSnapshot<string[]>('k').data, ['a', 'b', 'c']);
  rest.open(['a', 'b', 'c', 'd']);
  await done;
  assert.deepEqual(client.getSnapshot<string[]>('k').data, ['a', 'b', 'c', 'd']);
});

test('a read that fails after its first page shows only the error, never a partial answer', async () => {
  const client = createQueryClient();
  const rest = gate<string[]>();
  const done = client.fetch<string[]>('k', async (publish) => { publish?.(['a']); return rest.promise; });
  await tick();
  rest.fail(new Error('down'));
  await assert.rejects(done);
  const failed = client.getSnapshot<string[]>('k');
  assert.equal(failed.hasData, false);
  assert.equal(failed.data, undefined);
  assert.equal(failed.error?.message, 'down');
});

test('a part published after the read answered is ignored', async () => {
  const client = createQueryClient();
  let late: ((rows: string[]) => void) | undefined;
  await client.fetch<string[]>('k', async (publish) => { late = publish; return ['a', 'b']; });
  late?.(['x']);
  assert.deepEqual(client.getSnapshot<string[]>('k').data, ['a', 'b']);
});

test('a fresh hydrated answer renders immediately without an automatic background refetch until stale or forced', async () => {
  let clock = 100_000;
  const answers: Array<[string, unknown]> = [];
  const client = createQueryClient({
    now: () => clock,
    seed: new Map([['k', { data: ['kept'], updatedAt: 95_000 }]]),
    onAnswer: (key, data) => { answers.push([key, data]); },
  });
  const kept = client.getSnapshot<string[]>('k');
  assert.deepEqual(kept.data, ['kept']);
  assert.equal(kept.hasData, true);
  assert.equal(kept.updatedAt, 95_000);

  // Within staleTimeMs (5s old < 60s): zero network calls.
  let reads = 0;
  const immediate = await client.fetch<string[]>('k', async () => { reads += 1; return ['unexpected']; }, { staleTimeMs: 60_000 });
  assert.deepEqual(immediate, ['kept']);
  assert.equal(reads, 0, 'fresh hydrated entry must not trigger a background refetch');
  assert.deepEqual(answers, []);

  // Once staleTimeMs elapses (65s old >= 60s): revalidates while keeping cached data visible.
  clock += 60_000;
  const fresh = gate<string[]>();
  const done = client.fetch<string[]>('k', () => { reads += 1; return fresh.promise; }, { staleTimeMs: 60_000 });
  assert.deepEqual(client.getSnapshot<string[]>('k').data, ['kept'], 'shown while it revalidates');
  fresh.open(['new']);
  await done;
  assert.equal(reads, 1);
  assert.deepEqual(client.getSnapshot<string[]>('k').data, ['new']);
  assert.deepEqual(answers, [['k', ['new']]], 'the new answer is handed to the host to keep');
});

test('a hydrated answer with a mismatched Space revision is ignored and fetched fresh', async () => {
  const now = 100_000;
  const client = createQueryClient({
    now: () => now,
    revision: 4,
    seed: new Map([
      ['stale-rev', { data: ['old-rev'], updatedAt: now - 5_000, revision: 3 }],
      ['same-rev', { data: ['current-rev'], updatedAt: now - 5_000, revision: 4 }],
    ]),
  });
  assert.equal(client.getSnapshot('stale-rev').hasData, false, 'stale Space revision seed is ignored');
  assert.deepEqual(client.getSnapshot('same-rev').data, ['current-rev'], 'matching Space revision seed is kept');
  let reads = 0;
  assert.deepEqual(await client.fetch('same-rev', async () => { reads += 1; return ['refetched']; }, { staleTimeMs: 60_000 }), ['current-rev']);
  assert.equal(reads, 0);
  assert.deepEqual(await client.fetch('stale-rev', async () => { reads += 1; return ['fresh-rev']; }, { staleTimeMs: 60_000 }), ['fresh-rev']);
  assert.equal(reads, 1);
});

test('an answer kept from an earlier visit shows at once and is read again on first use', async () => {
  const now = 10_000_000_000;
  const sevenDaysMs = 7 * 24 * 60 * 60_000;
  const client = createQueryClient({
    now: () => now,
    seed: new Map([
      ['no-ts', { data: ['kept-no-ts'] }],
      ['week-old', { data: ['kept-old'], updatedAt: now - sevenDaysMs }],
    ]),
  });
  assert.equal(client.getSnapshot('no-ts').updatedAt, 0, 'missing updatedAt defaults to 0, never now()');
  let reads = 0;
  assert.deepEqual(await client.fetch('no-ts', async () => { reads += 1; return ['fresh-1']; }, { staleTimeMs: 30_000 }), ['fresh-1']);
  assert.deepEqual(await client.fetch('week-old', async () => { reads += 1; return ['fresh-2']; }, { staleTimeMs: 30_000 }), ['fresh-2']);
  assert.equal(reads, 2, 'both missing-timestamp and 7-day-old seeds revalidate');
});

test('a kept answer whose read is refused is taken away, never shown with the error', async () => {
  const failures: string[] = [];
  const client = createQueryClient({ seed: new Map([['k', { data: ['kept'] }]]), onFailure: (key) => { failures.push(key); } });
  await assert.rejects(client.fetch('k', async () => { throw new Error('refused'); }));
  const after = client.getSnapshot<string[]>('k');
  assert.equal(after.hasData, false);
  assert.equal(after.data, undefined);
  assert.equal(after.error?.message, 'refused');
  assert.deepEqual(failures, ['k']);
});

test('invalidateMatching invalidates only targeted entries and preserves unrelated cached queries', async () => {
  const client = createQueryClient();
  await client.fetch('["space","sp-a",1,"s","shown","tasks"]', async () => ['t1'], { rows: { binding: 'tasks', at: 'items', shape: 'native' } });
  await client.fetch('["space","sp-a",1,"s","shown","notes"]', async () => ['n1'], { rows: { binding: 'notes', at: 'items', shape: 'native' } });
  await client.fetch('["space","sp-b",1,"s","shown","tasks"]', async () => ['b1'], { rows: { binding: 'tasks', at: 'items', shape: 'native' } });

  const matched = client.invalidateMatching!(({ rows }) => rows?.binding === 'tasks');
  assert.equal(matched, 2);
  assert.equal(client.getSnapshot('["space","sp-a",1,"s","shown","tasks"]').updatedAt, 0);
  assert.equal(client.getSnapshot('["space","sp-b",1,"s","shown","tasks"]').updatedAt, 0);
  assert.ok(client.getSnapshot('["space","sp-a",1,"s","shown","notes"]').updatedAt > 0, 'unrelated table stays fresh');
  assert.equal(client.listEntries!().length, 3);
});

test('a host failing one key takes its answer away and shows the error without reading it again', async () => {
  const failures: string[] = [];
  const client = createQueryClient({ onFailure: (key) => { failures.push(key); } });
  await client.fetch('shown', async () => ['earlier']);
  await client.fetch('other', async () => ['kept']);
  const before = client.getSnapshot('shown').invalidation;
  let reads = 0;
  const running = client.fetch('shown', async () => { reads += 1; return ['late']; }, { force: true });
  client.fail!('shown', new Error('provider refused'));
  await running;
  const after = client.getSnapshot<string[]>('shown');
  assert.equal(after.hasData, false, 'the earlier answer is never shown with the error');
  assert.equal(after.data, undefined);
  assert.equal(after.error?.message, 'provider refused');
  assert.equal(after.invalidation, before, 'not asked again on its own');
  assert.deepEqual(client.getSnapshot<string[]>('other').data, ['kept']);
  assert.deepEqual(failures, ['shown']);
  assert.equal(reads, 1, 'a read already running never lands over the error');
  client.fail!('unknown', new Error('nothing'));
  assert.equal(client.getSnapshot('unknown').hasData, false);
});
