/**
 * Where each comment sat on its page the last time this browser drew that page beside its comments. A list drawn away
 * from the page (a conversation's comments) has no page to read the order from: it follows these places, so it reads in
 * the order the page shows (SPC-4840). Only comment ids and numbers are kept, for this browser.
 */

import { commentTimeOf, compareThreadPagePlace, isWholePageComment, type CommentThread } from './commentModel';

const KEY = 'notis.commentPlaces';
/** The comments remembered at most; the ones seen longest ago go first. */
const MAX_PLACES = 2000;

let places: Map<string, number> | null = null;

function load(): Map<string, number> {
  if (places) return places;
  places = new Map();
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    if (Array.isArray(kept)) {
      for (const entry of kept) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && Number.isFinite(entry[1])) places.set(entry[0], entry[1]);
      }
    }
  } catch { /* No storage: the places live as long as this page. */ }
  return places;
}

/**
 * Remembers the order one page shows these comments in. They may be a part of the page's comments (a filter is on):
 * the ones already known trade the places they hold, so they keep theirs among the comments not listed now, and a new
 * one goes right after the comment before it.
 */
export function rememberPagePlaces(ids: readonly string[]): void {
  if (!ids.length) return;
  const known = load();
  const slots = ids.flatMap(id => known.get(id) ?? []).sort((a, b) => a - b);
  const next = new Map<string, number>();
  let used = 0;
  let last: number | null = null;
  for (const id of ids) {
    const free = slots[used];
    let place: number;
    if (known.has(id)) { place = free!; used += 1; }
    else if (last === null) place = free === undefined ? 0 : free - 1;
    // Close to the one before it: a comment not listed now may sit further on, before the next one listed.
    else place = free === undefined ? last + 1 : last + (free - last) / 64;
    // Two comments never share a place, or their order would be lost.
    if (last !== null && place <= last) place = last + 1e-6;
    next.set(id, place);
    last = place;
  }
  if ([...next].every(([id, place]) => known.get(id) === place)) return;
  for (const [id, place] of next) { known.delete(id); known.set(id, place); }
  for (const id of known.keys()) { if (known.size <= MAX_PLACES) break; known.delete(id); }
  try { window.localStorage.setItem(KEY, JSON.stringify([...known])); } catch { /* No storage, or it is full. */ }
}

/**
 * The page's order for two comments of one page, read away from it: whole-page comments first, then the ones whose
 * place is remembered, then the others by what they say of their place. Text comments never seen on their page say
 * nothing of it: the oldest reads first, as a page is usually commented from its top.
 */
export function compareRememberedPlace(a: CommentThread, b: CommentThread): number {
  const known = load();
  const place = (thread: CommentThread) => (isWholePageComment(thread) ? -Infinity : known.get(thread.root.recordKey) ?? Infinity);
  const from = place(a);
  const to = place(b);
  if (from !== to) return from < to ? -1 : 1;
  const textOnly = ({ root }: CommentThread) => Boolean(root.passage) && !root.anchorIds.length && root.y == null && root.time == null;
  if (textOnly(a) && textOnly(b)) return (commentTimeOf(a.root.createdAt) || 0) - (commentTimeOf(b.root.createdAt) || 0);
  return compareThreadPagePlace(a, b);
}

/** Tests only: forgets every place, or only the copy in memory (as a reload does). */
export function resetPagePlacesForTests({ stored = true }: { stored?: boolean } = {}): void {
  places = null;
  if (stored) try { window.localStorage.removeItem(KEY); } catch { /* No storage. */ }
}
