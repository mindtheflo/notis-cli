import type { SpaceJson } from './space';

/**
 * Small interface preferences of one person in one Space (`useSpaceStorage`): a collapsed column, the last tab. The
 * host keeps them, keyed by (user, Space), and hands a view only its own. Not for data: rows belong in a database.
 */
export const SPACE_STORAGE_LIMITS = Object.freeze({
  /** Characters of one value as JSON. */
  valueChars: 8_192,
  keys: 64,
  /** Characters of everything one person keeps in one Space, keys included. */
  totalChars: 65_536,
});

/** Letters, digits and `. _ : -`, starting with a letter or digit, 1 to 64 characters. */
export const SPACE_STORAGE_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export type SpaceStorageEntries = Readonly<Record<string, SpaceJson>>;
export type SpaceStorageErrorCode = 'space_storage_key_invalid' | 'space_storage_value_invalid' | 'space_storage_value_too_large'
  | 'space_storage_full' | 'space_storage_unavailable';

/** `code` is stable; the message is for the person building the Space. */
export class SpaceStorageError extends Error {
  constructor(public readonly code: SpaceStorageErrorCode) {
    super(MESSAGES[code]); this.name = 'SpaceStorageError';
  }
}
const MESSAGES: Record<SpaceStorageErrorCode, string> = {
  space_storage_key_invalid: 'Space storage keys use 1 to 64 letters, digits, dots, dashes, colons or underscores.',
  space_storage_value_invalid: 'Space storage keeps JSON values only.',
  space_storage_value_too_large: `A Space storage value holds at most ${SPACE_STORAGE_LIMITS.valueChars} characters of JSON.`,
  space_storage_full: `Space storage holds at most ${SPACE_STORAGE_LIMITS.keys} keys and ${SPACE_STORAGE_LIMITS.totalChars} characters per person and Space.`,
  space_storage_unavailable: 'Space storage is not available here.',
};

/** The host's store for this viewer and this Space. Absent for visitors of a Site or a link, and on older hosts. */
export interface SpaceStorageTransport {
  /** What is stored now: the same object until something changes. */
  snapshot(): SpaceStorageEntries;
  subscribe(listener: () => void): () => void;
  set(key: string, value: SpaceJson): Promise<void>;
  remove(key: string): Promise<void>;
}

/** The entries with `key` set to `value`, or the limit it breaks thrown. Both the frame and the host check with it. */
export function withSpaceStorageEntry(entries: SpaceStorageEntries, key: unknown, value: unknown): SpaceStorageEntries {
  if (typeof key !== 'string' || !SPACE_STORAGE_KEY.test(key)) throw new SpaceStorageError('space_storage_key_invalid');
  let text: string | undefined;
  try { text = JSON.stringify(value); } catch { /* a cycle or a BigInt */ }
  if (text === undefined) throw new SpaceStorageError('space_storage_value_invalid');
  if (text.length > SPACE_STORAGE_LIMITS.valueChars) throw new SpaceStorageError('space_storage_value_too_large');
  const next: SpaceStorageEntries = { ...entries, [key]: JSON.parse(text) as SpaceJson };
  if (Object.keys(next).length > SPACE_STORAGE_LIMITS.keys || JSON.stringify(next).length > SPACE_STORAGE_LIMITS.totalChars) {
    throw new SpaceStorageError('space_storage_full');
  }
  return next;
}

export function withoutSpaceStorageEntry(entries: SpaceStorageEntries, key: unknown): SpaceStorageEntries {
  if (typeof key !== 'string' || !SPACE_STORAGE_KEY.test(key)) throw new SpaceStorageError('space_storage_key_invalid');
  if (!Object.hasOwn(entries, key)) return entries;
  const { [key]: _gone, ...rest } = entries;
  return rest;
}

/** Entries read back from the device: whatever breaks a rule is left out, never repaired. */
export function readSpaceStorageEntries(text: string | null): SpaceStorageEntries {
  let parsed: unknown;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  let entries: SpaceStorageEntries = {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return entries;
  for (const [key, value] of Object.entries(parsed)) {
    try { entries = withSpaceStorageEntry(entries, key, value); } catch { /* over a limit or not a key */ }
  }
  return entries;
}
