/**
 * Comment drafts kept for the session: the text of a new comment, a reply or an answer, its
 * attached files (the pane's own chips, or the files the host's composer holds) and where a new comment goes. A comment box unmounts whenever the page's comments leave the host panel
 * (another Space opens, a record page covers the view, a brief replaces the deck); what was typed comes back when the
 * box shows again. Keys name the Space, the comments table and page (`draftScope`) and the box (a thread's reply, the
 * new comment, an ask's answer). A send that saves, Cancel, and Escape on an empty box forget their draft.
 *
 * Send empties the box at once, so what was sent is kept here (`sending`) until the server has it (SPC-1551). A reply
 * that fails comes back in front of what was typed since, with every later one of its thread (none of them overtakes
 * it); a new comment that fails comes back with its place once no other new comment is being written. Its request id is
 * kept with it (`retry`), so sending the same words again never writes them twice. One the server may hold already (no
 * answer came, or the page loaded again before it) goes again by itself under that id, and what was typed after it
 * follows as a comment of its own (`returnedParts`).
 *
 * The store sits on `globalThis`, so two copies of the SDK in one page (two Space bundles) share it.
 *
 * In memory unless the host gives a place to keep them (`keepCommentDraftsIn`, the Portal's per-person draft storage):
 * then the text, where a new comment goes and who it goes to also survive a reload of the browser, as a chat draft
 * does. Files are never stored: a file's bytes stay in the page that picked it. The place is shared by every tab of
 * the person: a tab writes only the drafts it changed, so a draft being written in another tab stays.
 */

import { useCallback, useEffect, useState } from 'react';

/** A file attached to a draft: kept whole, so a picture's preview and an upload cut short can start again. */
export interface StoredCommentFile {
  name: string;
  file: File;
  state: 'uploading' | 'ready' | 'failed';
  uploaded: unknown;
  error: string | null;
  retryable: boolean;
}

/** A comment on its way, kept until it is saved. */
export interface StoredCommentSend {
  /** Its request id: the server writes it once, however often it is sent. */
  id: string;
  /** What was sent, to know the same comment sent again (`retry`). */
  signature: string;
  text: string;
  files?: readonly StoredCommentFile[];
  hostFiles?: readonly File[];
  /** Where a new comment goes; none for a reply. */
  place?: unknown;
  /** Who a new comment goes to, as it was picked. */
  to?: unknown;
  /** The controller that sent it: while it is mounted, only that one brings the comment back. */
  owner?: object;
  /** A new comment that could not be saved, waiting for the box to be free. */
  failed?: boolean;
  /** The question a reply was sent as the answer to: the server takes its request id again for that one only. */
  answerTo?: string | null;
  /** No answer said whether it was saved: the server may hold it. */
  unsure?: boolean;
  /** What went out under `id` when `text` holds more (the rest follows as a reply once this is saved). */
  own?: Pick<StoredCommentSend, 'text' | 'files' | 'hostFiles'>;
}

/** A send that came back to its box: what went out, to find it again in what the box holds. */
export type ReturnedPiece = Pick<StoredCommentSend, 'id' | 'signature' | 'text' | 'files' | 'hostFiles' | 'answerTo' | 'unsure'>;

export interface StoredCommentDraft {
  text?: string;
  files?: readonly StoredCommentFile[];
  /** The files the host's own composer holds for this box (`useHostComposer`): not uploaded yet, they go up on Send. */
  hostFiles?: readonly File[];
  /** Where a new comment goes (its pin, a passage): kept only while the draft has text or files. */
  place?: unknown;
  /** What was sent from this box and is not saved yet, oldest first. */
  sending?: readonly StoredCommentSend[];
  /** The sends that failed and came back, in the order the box holds them: each keeps its request id while it is the same. */
  retry?: readonly ReturnedPiece[];
}

/** Drafts kept at most; the oldest goes first. */
const LIMIT = 200;
const STORE_KEY = Symbol.for('notis.sdk.commentDrafts');

function store(): Map<string, StoredCommentDraft> {
  const holder = globalThis as unknown as Record<symbol, Map<string, StoredCommentDraft> | undefined>;
  return holder[STORE_KEY] ??= new Map();
}

/** Where the host keeps the drafts between page loads: one string under one key (`Storage`'s shape). */
export interface CommentDraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const KEPT_KEY = 'notis:comment-drafts:v1';
const SAVE_DELAY_MS = 250;
let kept: CommentDraftStorage | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * The drafts this page changed since it last wrote: only those are written, the others stay as the place has them.
 * Shared like the store itself, so a draft changed by another copy of the SDK in the page is written too.
 */
const CHANGED_KEY = Symbol.for('notis.sdk.commentDrafts.changed');
const changed: Set<string> = ((globalThis as unknown as Record<symbol, Set<string> | undefined>)[CHANGED_KEY] ??= new Set());

type KeptSend = Omit<StoredCommentSend, 'files' | 'hostFiles' | 'owner' | 'failed'>;
type KeptRow = { text?: string; place?: unknown; sending?: KeptSend[]; retry?: KeptSend[] };

const isKeptSend = (value: unknown): value is KeptSend => {
  const send = value as Partial<KeptSend> | null;
  return typeof send?.id === 'string' && typeof send.signature === 'string' && typeof send.text === 'string'
    && (send.own === undefined || typeof send.own?.text === 'string');
};
/** A send without what never leaves the page: its files and who sent it. */
const keptSend = ({ id, signature, text, place, to, answerTo, unsure, own }: StoredCommentSend): KeptSend => ({ id, signature, text,
  ...(place != null ? { place } : {}), ...(to != null ? { to } : {}), ...(answerTo ? { answerTo } : {}),
  ...(unsure ? { unsure } : {}), ...(own ? { own: { text: own.text } } : {}) });

/** What the host's place holds now, oldest first. */
function keptRows(storage: CommentDraftStorage): Map<string, KeptRow> {
  const rows = new Map<string, KeptRow>();
  let raw: unknown = null;
  try { raw = JSON.parse(storage.getItem(KEPT_KEY) || '[]'); } catch { raw = null; }
  if (!Array.isArray(raw)) return rows;
  for (const row of raw) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[1] || typeof row[1] !== 'object') continue;
    const value = row[1] as { text?: unknown; place?: unknown; sending?: unknown; retry?: unknown };
    const sending = Array.isArray(value.sending) ? value.sending.filter(isKeptSend) : [];
    const retry = Array.isArray(value.retry) ? value.retry.filter(isKeptSend) : [];
    rows.set(row[0], { ...(typeof value.text === 'string' ? { text: value.text } : {}),
      ...(value.place != null ? { place: value.place } : {}), ...(sending.length ? { sending } : {}),
      ...(retry.length ? { retry } : {}) });
  }
  return rows;
}

/** What of a draft is stored: its text, its place and what is not saved yet, never its files. */
function storable(draft: StoredCommentDraft): KeptRow | null {
  const text = draft.text ?? '';
  const sending = (draft.sending ?? []).filter(send => send.text.trim()).map(keptSend);
  if (!text.trim() && draft.place == null && !sending.length) return null;
  return { ...(text ? { text } : {}), ...(draft.place != null ? { place: draft.place } : {}),
    ...(sending.length ? { sending } : {}), ...(text && draft.retry ? { retry: draft.retry.map(keptSend) } : {}) };
}

/** `draft` with these sends in front of what it holds, in the order they were sent. */
function withSends(draft: StoredCommentDraft, back: readonly StoredCommentSend[]): StoredCommentDraft {
  if (!back.length) return draft;
  const files = [...back.flatMap(send => send.files ?? []), ...(draft.files ?? [])];
  const hostFiles = [...back.flatMap(send => send.hostFiles ?? []), ...(draft.hostFiles ?? [])];
  return { ...draft, text: [...back.map(send => send.text), draft.text ?? ''].filter(text => text.trim()).join('\n'),
    files: files.length ? files : undefined, hostFiles: hostFiles.length ? hostFiles : undefined,
    retry: [...back.map(({ id, signature, text, files: sent, hostFiles: hosted, answerTo, unsure, own }) =>
      ({ id, signature, answerTo, unsure, ...(own ?? { text, files: sent, hostFiles: hosted }) })), ...(draft.retry ?? [])] };
}

/**
 * A draft as a page load finds it: nobody waits for what was on its way any more, so it is there to send again. Its
 * request may have outlived the page (the host sends it with `keepalive`), so the server may hold it.
 */
function reloaded({ sending: left = [], ...draft }: KeptRow): StoredCommentDraft {
  const sending = left.map(send => ({ ...send, unsure: true }));
  const placed = sending.filter(send => send.place != null).map(send => ({ ...send, failed: true }));
  return { ...withSends(draft, sending.filter(send => send.place == null)), ...(placed.length ? { sending: placed } : {}) };
}

/** Writes the drafts to the host's storage now (the page is going away). */
export function flushCommentDrafts(): void {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!kept || !changed.size) return;
  // Another tab of the same person writes to the same place: its drafts are read again and kept, and only what this
  // page changed (written, sent or cancelled) is set or removed.
  const rows = keptRows(kept);
  const drafts = store();
  for (const key of changed) {
    const draft = drafts.get(key);
    const row = draft ? storable(draft) : null;
    rows.delete(key);
    if (row) rows.set(key, row);
  }
  changed.clear();
  while (rows.size > LIMIT) rows.delete(rows.keys().next().value as string);
  try {
    if (rows.size) kept.setItem(KEPT_KEY, JSON.stringify([...rows]));
    else kept.removeItem(KEPT_KEY);
  } catch { /* Storage full or refused: the drafts stay for this page. */ }
}

function save(): void {
  if (!kept || saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flushCommentDrafts(); }, SAVE_DELAY_MS);
}

/**
 * The host gives the drafts a place between page loads (null: in memory only, and the drafts of the person before
 * are forgotten). What the storage holds comes back at once; a draft this page already holds wins over a stored one.
 */
export function keepCommentDraftsIn(storage: CommentDraftStorage | null): void {
  if (kept === storage) return;
  if (kept) flushCommentDrafts();
  const before = kept;
  kept = storage;
  changed.clear();
  const drafts = store();
  // Another person's drafts never show for this one.
  if (before) drafts.clear();
  if (!storage) return;
  const here = [...drafts];
  drafts.clear();
  for (const [key, row] of keptRows(storage)) drafts.set(key, reloaded(row));
  // What this page held before it was given the place is written there with the next change.
  for (const [key, draft] of here) { drafts.delete(key); drafts.set(key, draft); changed.add(key); }
  while (drafts.size > LIMIT) drafts.delete(drafts.keys().next().value as string);
}

/** True when a draft holds something worth bringing back. */
export function hasDraftContent(draft: StoredCommentDraft | undefined): boolean {
  return Boolean(draft && ((draft.text ?? '').trim() || draft.files?.length || draft.hostFiles?.length));
}

export function readCommentDraft(key: string | null | undefined): StoredCommentDraft | undefined {
  return key ? store().get(key) : undefined;
}

/** Merges `change` into the draft at `key`; a draft left with nothing in it is forgotten. */
export function writeCommentDraft(key: string | null | undefined, change: Partial<StoredCommentDraft>): void {
  if (!key) return;
  const drafts = store();
  const next = { ...drafts.get(key), ...change };
  // An emptied box holds nothing that came back any more: the same words typed there later are a new comment.
  if (!hasDraftContent(next)) delete next.retry;
  drafts.delete(key);
  changed.add(key);
  save();
  if (!hasDraftContent(next) && next.place == null && !next.sending?.length) return;
  drafts.set(key, next);
  while (drafts.size > LIMIT) drafts.delete(drafts.keys().next().value as string);
}

/** Forgets what the box at `key` holds; what was already sent from it stays until it is saved. */
export function forgetCommentDraft(key: string | null | undefined): void {
  const sending = readCommentDraft(key)?.sending;
  if (key && store().delete(key)) {
    if (sending?.length) store().set(key, { sending });
    changed.add(key);
    save();
  }
}

/** What came back to a box after a send that failed: the host's composer puts it in front of what it holds. */
export interface CommentReturn { token: number; text: string; files: readonly File[] }

/** Told when a draft changes other than by its own box: emptied by Send, or given back what could not be saved. */
type DraftListener = (back: CommentReturn | null) => void;
const LISTENERS_KEY = Symbol.for('notis.sdk.commentDrafts.listeners');
const listeners: Map<string, Set<DraftListener>> =
  ((globalThis as unknown as Record<symbol, Map<string, Set<DraftListener>> | undefined>)[LISTENERS_KEY] ??= new Map());
/** The controllers mounted now (`StoredCommentSend.owner`). */
const OWNERS_KEY = Symbol.for('notis.sdk.commentDrafts.owners');
const owners: Set<object> = ((globalThis as unknown as Record<symbol, Set<object> | undefined>)[OWNERS_KEY] ??= new Set());
let returns = 0;

function tell(key: string, back: CommentReturn | null = null): void {
  for (const listener of [...listeners.get(key) ?? []]) listener(back);
}

/** Calls `listener` when Send empties the draft at `key` or a failed send comes back to it. */
export function listenCommentDraft(key: string | null | undefined, listener: DraftListener): () => void {
  if (!key) return () => undefined;
  const set = listeners.get(key) ?? new Set<DraftListener>();
  listeners.set(key, set.add(listener));
  return () => { set.delete(listener); if (!set.size && listeners.get(key) === set) listeners.delete(key); };
}

const orNone = (sending: readonly StoredCommentSend[]) => (sending.length ? sending : undefined);

/**
 * Empties the box at `key` and keeps what it sent until the server has it (`files`: all the box's own, unless given).
 * Returns the request id to send it with: the one of the failed try when the same comment is sent again, else
 * `send.id`. `beside`: what is sent never was in this box, which keeps what it holds.
 */
export function holdCommentSend(key: string, send: Omit<StoredCommentSend, 'failed'>, beside = false): string {
  const draft = readCommentDraft(key);
  const id = (!beside && !send.unsure && draft?.retry?.find(piece => piece.signature === send.signature)?.id) || send.id;
  const sending = [...(draft?.sending ?? []), { ...send, id, files: 'files' in send ? send.files : draft?.files }];
  if (beside) { writeCommentDraft(key, { sending }); return id; }
  writeCommentDraft(key, { text: undefined, files: undefined, hostFiles: undefined, retry: undefined,
    ...(send.place != null ? { place: undefined } : {}), sending });
  tell(key);
  return id;
}

/** One comment to send of what a box holds. */
export interface CommentPart<F> {
  /** The send it was before, to go again as it was; null for what was written since. */
  again: ReturnedPiece | null;
  text: string;
  /** Its uploaded files, and those still to upload. */
  files: readonly F[];
  uploads: readonly File[];
  /** The box's own chips of `files`, kept with it until it is saved. */
  chips: readonly StoredCommentFile[];
}

const sameFile = (left: File, right: File) => left === right
  || left.name === right.name && left.size === right.size && left.lastModified === right.lastModified;
/** `from` without `taken`, or null when one of `taken` is not there. */
function without<T>(from: readonly T[], taken: readonly T[], same: (left: T, right: T) => boolean): T[] | null {
  const left = [...from];
  for (const item of taken) {
    const at = left.findIndex(other => same(other, item));
    if (at < 0) return null;
    left.splice(at, 1);
  }
  return left;
}

/**
 * The comments to send for a box whose text starts with one the server may already hold: that one as it was, with its
 * own request id, then what follows it. Null when there is none (or it was changed): the box is one comment.
 */
export function returnedParts<F extends { path?: string | null; url?: string | null }>(key: string, text: string, files: readonly F[],
  uploads: readonly File[]): CommentPart<F>[] | null {
  const draft = readCommentDraft(key);
  const pathOf = (file: F) => file.path ?? file.url;
  const same = (left: F, right: F) => pathOf(left) === pathOf(right);
  const chipsOf = (list: readonly F[]) => (draft?.files ?? []).filter(chip => {
    const uploaded = chip.uploaded as F | null;
    return uploaded && list.some(file => same(file, uploaded));
  });
  const parts: CommentPart<F>[] = [];
  let rest = { text, files, uploads };
  let sure = 0;
  let after = rest;
  for (const piece of draft?.retry ?? []) {
    const sent = piece.text.trim();
    if (sent && rest.text !== sent && !rest.text.startsWith(`${sent}\n`)) break;
    const own = (piece.files ?? []).flatMap(chip => chip.uploaded ? [chip.uploaded as F] : []);
    const left = without(rest.files, own, same);
    const waiting = without(rest.uploads, piece.hostFiles ?? [], sameFile);
    if (!left || !waiting) break;
    parts.push({ again: piece, text: sent, files: own, uploads: piece.hostFiles ?? [], chips: chipsOf(own) });
    rest = { text: rest.text.slice(sent.length).trim(), files: left, uploads: waiting };
    if (piece.unsure) { sure = parts.length; after = rest; }
  }
  if (!sure) return null;
  return [...parts.slice(0, sure), ...(after.text || after.files.length || after.uploads.length
    ? [{ again: null, ...after, chips: chipsOf(after.files) }] : [])];
}

/** The comment sent as `id` from the box at `key` is saved: nothing of it is kept. */
export function savedCommentSend(key: string, id: string): void {
  writeCommentDraft(key, { sending: orNone((readCommentDraft(key)?.sending ?? []).filter(send => send.id !== id)) });
}

/**
 * The comment sent as `id` could not be saved. A reply comes back to its box at once, with the later ones of that box
 * (they wait for it, so they were not sent); a new comment waits for `takeReturnedSend`. `unsure`: no answer said
 * whether it was saved.
 */
export function returnCommentSend(key: string, id: string, unsure = false): void {
  const draft = readCommentDraft(key);
  const sending = (draft?.sending ?? []).map(send => (unsure && send.id === id ? { ...send, unsure } : send));
  const at = sending.findIndex(send => send.id === id);
  if (!draft || at < 0) return;
  if (sending[at]!.place != null) {
    writeCommentDraft(key, { sending: sending.map(send => send.id === id ? { ...send, failed: true } : send) });
    tell(key);
    return;
  }
  const back = sending.slice(at);
  writeCommentDraft(key, { ...withSends(draft, back), sending: orNone(sending.slice(0, at)) });
  tell(key, returned(back));
}

const returned = (back: readonly StoredCommentSend[]): CommentReturn => ({ token: returns += 1,
  text: back.map(send => send.text).filter(text => text.trim()).join('\n'), files: back.flatMap(send => send.hostFiles ?? []) });

/** The oldest new comment that failed and is `owner`'s to bring back, put in the box's draft with its place; or null. */
export function takeReturnedSend(key: string | null, owner: object): StoredCommentSend | null {
  const draft = readCommentDraft(key);
  const back = draft?.sending?.find(send => send.failed && (!send.owner || send.owner === owner || !owners.has(send.owner)));
  if (!key || !draft || !back) return null;
  writeCommentDraft(key, { ...withSends(draft, [back]), place: back.place,
    sending: orNone(draft.sending!.filter(send => send !== back)) });
  tell(key, returned([back]));
  return back;
}

/** Counts `owner` as mounted until the returned call-back runs; what it still waits for is then anyone's to bring back. */
export function registerCommentOwner(owner: object, key: string | null): () => void {
  owners.add(owner);
  return () => { owners.delete(owner); if (key) tell(key); };
}

/** What came back to the box at `key` while it is mounted, oldest first (`HostComposerProps.returned`). */
export function useCommentReturns(key: string | null): readonly CommentReturn[] {
  const [list, setList] = useState<readonly CommentReturn[]>(NO_RETURNS);
  useEffect(() => listenCommentDraft(key, back => { if (back) setList(current => [...current, back]); }), [key]);
  return list;
}
const NO_RETURNS: readonly CommentReturn[] = Object.freeze([]);

/** Forgets every draft (tests). */
export function clearCommentDrafts(): void {
  for (const key of store().keys()) changed.add(key);
  store().clear();
  save();
}

/** The files the host's composer held in the box at `key` when it went away, to attach again. */
export function readHostDraftFiles(key: string | null | undefined): readonly File[] {
  return readCommentDraft(key)?.hostFiles ?? NO_HOST_FILES;
}
const NO_HOST_FILES: readonly File[] = Object.freeze([]);

/** Keeps the files the host's composer holds in the box at `key`; none forgets them (sent, removed, dropped). */
export function writeHostDraftFiles(key: string | null | undefined, files: readonly File[]): void {
  writeCommentDraft(key, { hostFiles: files.length ? [...files] : undefined });
}

/** The draft key of one box under a controller's `draftScope`, or null when the controller keeps no drafts. */
export function commentDraftKey(scope: string | null | undefined, box: string): string | null {
  return scope ? `${scope}\u0000${box}` : null;
}

/**
 * The text of a comment box, kept in the session store under `key` (null: kept in the box only). It comes back when
 * the box mounts again, and follows `key` when the box moves to another draft.
 */
export function useCommentDraftText(key: string | null): [string, (value: string) => void] {
  const [state, setState] = useState(() => ({ key, text: readCommentDraft(key)?.text ?? '' }));
  let current = state;
  if (state.key !== key) {
    current = { key, text: readCommentDraft(key)?.text ?? '' };
    setState(current);
  }
  useEffect(() => listenCommentDraft(key, () => setState({ key, text: readCommentDraft(key)?.text ?? '' })), [key]);
  const set = useCallback((text: string) => {
    setState(before => ({ key: before.key, text }));
    writeCommentDraft(key, { text });
  }, [key]);
  return [current.text, set];
}
