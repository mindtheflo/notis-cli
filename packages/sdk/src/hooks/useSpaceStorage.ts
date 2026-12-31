'use client';

import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { useNotisRuntime } from '../provider';
import type { SpaceJson } from '../space';
import { withSpaceStorageEntry } from '../spaceStorage';

export interface UseSpaceStorageResult<T extends SpaceJson> {
  /** The stored value, or `initial` while nothing is stored. */
  value: T;
  /** Shows at once and resolves once stored. Rejects with a `SpaceStorageError` when a limit refuses it. */
  set: (value: T | ((current: T) => T)) => Promise<void>;
  /** Forgets the value: `initial` shows again. */
  remove: () => Promise<void>;
  /** False where nothing is kept (a Site, a link, an older host): the value then lives until the view closes. */
  available: boolean;
}

const NOTHING = () => () => {};

/**
 * One small interface preference of this person in this Space, kept by the host between visits on this device.
 *
 * ```tsx
 * const width = useSpaceStorage('list-width', 320);
 * <Pane width={width.value} onResize={(next) => void width.set(next)} />
 * ```
 *
 * Use it instead of `localStorage`, which a Space cannot reach in the sandboxed runtime. A stored value may come from
 * an older version of the Space: check it before relying on its shape. Never store secrets, or rows a database holds.
 */
// A plain default means "any number", not that very number. For a fixed set of values, name it: `useSpaceStorage<'list' | 'board'>`.
export function useSpaceStorage(key: string, initial: number): UseSpaceStorageResult<number>;
export function useSpaceStorage(key: string, initial: string): UseSpaceStorageResult<string>;
export function useSpaceStorage(key: string, initial: boolean): UseSpaceStorageResult<boolean>;
export function useSpaceStorage<T extends SpaceJson>(key: string, initial: T): UseSpaceStorageResult<T>;
export function useSpaceStorage<T extends SpaceJson>(key: string, initial: T): UseSpaceStorageResult<T> {
  const storage = useNotisRuntime()?.spaceStorage;
  // The default this key was first asked with: another key brings its own.
  const first = useRef({ key, value: initial });
  if (first.current.key !== key) first.current = { key, value: initial };
  const read = useCallback(() => {
    const entries = storage?.snapshot();
    return entries && Object.hasOwn(entries, key) ? entries[key] as T : undefined;
  }, [storage, key]);
  const stored = useSyncExternalStore(storage?.subscribe ?? NOTHING, read, () => undefined);
  const [local, setLocal] = useState<{ key: string; value: T } | null>(null);
  const kept = storage ? stored : local?.key === key ? local.value : undefined;
  const value = kept === undefined ? first.current.value : kept;
  const latest = useRef(value);
  latest.current = value;

  const set = useCallback(async (next: T | ((current: T) => T)) => {
    // The host's own copy, which every use of this key writes to: two of them counting up at once both count.
    const now = storage ? read() : latest.current;
    const resolved = typeof next === 'function' ? next(now === undefined ? first.current.value : now) : next;
    // The same limits with or without a host, so a view built on a Site does not first fail in the Portal.
    if (!storage) withSpaceStorageEntry({}, key, resolved);
    if (storage) { await storage.set(key, resolved); return; }
    latest.current = resolved;
    setLocal({ key, value: resolved });
  }, [storage, key, read]);
  const remove = useCallback(async () => {
    if (storage) { await storage.remove(key); return; }
    latest.current = first.current.value;
    setLocal(null);
  }, [storage, key]);
  return { value, set, remove, available: Boolean(storage) };
}
