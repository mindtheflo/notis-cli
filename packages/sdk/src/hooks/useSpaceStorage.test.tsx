import '../ui/testDom';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NotisProvider } from '../provider';
import type { NotisRuntime } from '../runtime';
import { readSpaceStorageEntries, SPACE_STORAGE_LIMITS, withoutSpaceStorageEntry, withSpaceStorageEntry, type SpaceStorageEntries, type SpaceStorageTransport } from '../spaceStorage';
import { useSpaceStorage, type UseSpaceStorageResult } from './useSpaceStorage';

function store(entries: SpaceStorageEntries = {}) {
  const listeners = new Set<() => void>();
  const change = (next: SpaceStorageEntries) => { entries = next; for (const listener of [...listeners]) listener(); };
  const transport: SpaceStorageTransport = { snapshot: () => entries, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set: async (key, value) => change(withSpaceStorageEntry(entries, key, value)), remove: async key => change(withoutSpaceStorageEntry(entries, key)) };
  return { transport, change, entries: () => entries };
}

async function mount(spaceStorage: SpaceStorageTransport | undefined, key = 'width') {
  document.body.innerHTML = '<div id="app"></div>';
  const root = createRoot(document.getElementById('app')!);
  const seen: { current: UseSpaceStorageResult<number> | null } = { current: null };
  const Probe = () => { seen.current = useSpaceStorage(key, 320); return null; };
  await act(async () => { root.render(<NotisProvider runtime={{ ...(spaceStorage ? { spaceStorage } : {}) } as NotisRuntime}><Probe /></NotisProvider>); });
  return { seen: () => seen.current!, unmount: () => act(async () => root.unmount()) };
}

test('useSpaceStorage starts at the first value, keeps a new one with the host and hears it change elsewhere', async () => {
  const host = store();
  const view = await mount(host.transport);
  assert.deepEqual([view.seen().value, view.seen().available], [320, true]);
  await act(async () => { await view.seen().set(value => value + 1); await view.seen().set(value => value + 1); });
  assert.equal(view.seen().value, 322, 'two updates in one press both count');
  assert.deepEqual(host.entries(), { width: 322 });
  await act(async () => { host.change({ width: 5 }); });
  assert.equal(view.seen().value, 5);
  await act(async () => { await view.seen().remove(); });
  assert.deepEqual([view.seen().value, host.entries()], [320, {}]);
  await view.unmount();
});

test('a refused value is forgotten: the next update starts from what is stored, or from a newer write', async () => {
  const host = store({ width: 1 });
  const view = await mount(host.transport);
  const big = 'x'.repeat(SPACE_STORAGE_LIMITS.valueChars) as unknown as number;
  await act(async () => { await assert.rejects(view.seen().set(big), { code: 'space_storage_value_too_large' }); });
  await act(async () => { await view.seen().set(value => value + 1); });
  assert.deepEqual([view.seen().value, host.entries()], [2, { width: 2 }]);
  await act(async () => {
    const refused = view.seen().set(big);
    const kept = view.seen().set(7);
    await assert.rejects(refused); await kept;
    await view.seen().set(value => value + 1);
  });
  assert.equal(view.seen().value, 8);
  await view.unmount();
});

test('two uses of one key both count, and a stored null is a value', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const root = createRoot(document.getElementById('app')!), host = store();
  const seen: Array<UseSpaceStorageResult<number | null>> = [];
  const Probe = ({ at }: { at: number }) => { seen[at] = useSpaceStorage<number | null>('width', 320); return null; };
  await act(async () => { root.render(<NotisProvider runtime={{ spaceStorage: host.transport } as NotisRuntime}><Probe at={0} /><Probe at={1} /></NotisProvider>); });
  await act(async () => { await Promise.all(seen.map(use => use.set(value => (value ?? 0) + 1))); });
  assert.deepEqual(host.entries(), { width: 322 });
  await act(async () => { await seen[0]!.set(null); });
  await act(async () => { await assert.rejects(seen[0]!.set('x'.repeat(SPACE_STORAGE_LIMITS.valueChars) as unknown as number)); });
  await act(async () => { await seen[0]!.set(value => (value === null ? 7 : 0)); });
  assert.deepEqual([seen[1]!.value, host.entries()], [7, { width: 7 }]);
  await act(async () => root.unmount());
});

test('another key brings its own default', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const root = createRoot(document.getElementById('app')!), host = store();
  let seen: UseSpaceStorageResult<number>;
  const Probe = ({ name, initial }: { name: string; initial: number }) => { seen = useSpaceStorage(name, initial); return null; };
  const show = (name: string, initial: number) => act(async () => { root.render(<NotisProvider runtime={{ spaceStorage: host.transport } as NotisRuntime}><Probe name={name} initial={initial} /></NotisProvider>); });
  await show('width', 320); await show('width', 1);
  assert.equal(seen!.value, 320, 'the default of a key does not follow later renders');
  await show('height', 90);
  assert.equal(seen!.value, 90);
  await act(async () => { await seen!.set(value => value + 1); await seen!.remove(); });
  assert.equal(seen!.value, 90);
  await act(async () => root.unmount());
});

test('without a host store the view still works for this visit, under the same limits', async () => {
  const view = await mount(undefined);
  assert.equal(view.seen().available, false);
  await act(async () => { await view.seen().set(4); });
  assert.equal(view.seen().value, 4);
  await assert.rejects(view.seen().set('x'.repeat(SPACE_STORAGE_LIMITS.valueChars) as unknown as number), { code: 'space_storage_value_too_large' });
  await view.unmount();
});

test('keys, values and totals are bounded, and stored text that breaks a rule is dropped', () => {
  for (const key of ['', ' a', '../b', '__proto__', 'a'.repeat(65), 5]) assert.throws(() => withSpaceStorageEntry({}, key, 1), { code: 'space_storage_key_invalid' });
  assert.throws(() => withSpaceStorageEntry({}, 'a', undefined), { code: 'space_storage_value_invalid' });
  let entries: SpaceStorageEntries = {};
  for (let index = 0; index < SPACE_STORAGE_LIMITS.keys; index++) entries = withSpaceStorageEntry(entries, `k${index}`, index);
  assert.throws(() => withSpaceStorageEntry(entries, 'one-more', 1), { code: 'space_storage_full' });
  assert.deepEqual(readSpaceStorageEntries('{"ok":1,"__proto__":{"admin":true},"bad key":2}'), { ok: 1 });
  for (const text of [null, 'junk', '[]', '5']) assert.deepEqual(readSpaceStorageEntries(text), {});
});

test('a plain default takes any value of its kind, and a named set keeps its values', () => {
  // Checked by the compiler (npm run type-check): never run.
  const typed = () => {
    void useSpaceStorage('width', 320).set(400);
    void useSpaceStorage('open', false).set(open => !open);
    void useSpaceStorage<'list' | 'board'>('mode', 'list').set('board');
    // @ts-expect-error -- not one of the named values
    void useSpaceStorage<'list' | 'board'>('mode', 'list').set('grid');
  };
  assert.equal(typeof typed, 'function');
});
