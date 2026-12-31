/**
 * Where comment threads go (SPC-113, SPC-114, SPC-117): the manager threads each comment thread is linked to, the
 * best-match thread a new comment goes to, and the host @ thread picker. Everything comes from the host Comments
 * transport (`runtime.spaceComments`); a host without `links` shows no Goes to line, one without `bestMatch` no To chip.
 *
 * Links are read once per root and kept, at most `LINK_BATCH` roots per request: a root counts as read only once its
 * answer came back, an answer that arrives after the screen moved on is still kept, and a failed read is tried again. A
 * new transport object from the host (its viewer resolving) reads nothing again. A root is read again after a reply is
 * sent and while its first link is a pending new thread (5 s, 15 s and 45 s later), until it names a real thread.
 *
 * A pick (Change, or the To chip of a new comment) shows at once, marked saving, and goes back with the error notice
 * when the link fails.
 *
 * Until a root's links came back (and, with none, the page's best match), its Goes to line names nothing: `known` is
 * false, never a guess that turns into another thread a moment later. When those reads fail and nothing is kept,
 * `lost` is true and the line shows nothing, never "a new thread"; a failed best match keeps the last one known.
 *
 * The server may name an agent's thread ahead of the links (`via`, SPC-458, SPC-459): it is where a reply goes, so
 * `goesTo` names it, but it is no link (`linksOf` leaves it out). The last links of each root and the best match
 * of each page are kept for the session, per viewer and Space, so a page shown again names its threads at once while
 * they are read again.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNotisRuntime } from '../../provider';
import type { SpaceCommentThreadPick, SpaceCommentThreadRef } from '../../space';
import { commentDraftKey, hasDraftContent, readCommentDraft, writeCommentDraft } from './commentDrafts';
import { inheritedCommentState, useCommentHandover } from './handover';

/** Who a new comment goes to: the thread picked, or the @ of an agent outside Notis or a person. */
export interface CommentNewTo { pick: SpaceCommentThreadDestination | null; mention: string | null }

export interface CommentRouting {
  /** True when the host links comment threads to threads: each card shows its Goes to line. */
  links: boolean;
  /** The threads a comment thread is linked to; the first is where a reply goes unless an agent's thread takes it. */
  linksOf(rootKey: string): readonly SpaceCommentThreadRef[];
  /**
   * The viewer's own conversation this comment thread already works with: its first link that names a started one, or
   * the one their agent wrote it from. Null when there is none, and never the page's best match, which is only a guess.
   */
  ownThread?(rootKey: string): SpaceCommentThreadRef | null;
  /**
   * Where a reply on this thread goes: the agent's thread the server names ahead of the links (`via`), else its first
   * link, else the best match (no link yet), else null (a new thread).
   */
  goesTo(rootKey: string): SpaceCommentThreadRef | null;
  /** The best-match thread for a new comment on this page (THR-024); null: none, or the host has no best match. */
  bestMatch: SpaceCommentThreadRef | null;
  /** True when this page's best match could not be read and none is kept: the To chip names no thread. */
  bestMatchLost?: boolean;
  /**
   * True when where this thread goes could not be read (its links, or with none the best match) and nothing is kept:
   * the Goes to line shows nothing rather than a destination it does not know (never "a new thread").
   */
  lost?(rootKey: string): boolean;
  /** True when the host answers best matches: the new comment box shows its To chip. */
  hasBestMatch: boolean;
  /** The thread the next new comment goes to, when picked with the chip or @; null: the best match. */
  newPick: SpaceCommentThreadDestination | null;
  /** True when the host has the @ thread picker. */
  canPick: boolean;
  /**
   * The agent outside Notis (its @, "@fred-and-the-machine ") or the person picked as who a comment goes to, for the
   * next new comment (`rootKey` null) or a thread's replies (Flo, 2026-12-06): it takes the To pill's place instead of
   * being written into the words, and its @ goes in front of the words when they are sent (SPC-1540 reaches it).
   */
  pendingMention?(rootKey: string | null): string | null;
  /** Forgets a pending @ once the comment that carries it was sent. */
  clearMention?(rootKey: string | null): void;
  /** The next new comment goes to no thread (its To pill removed with Backspace): no agent wakes for it. */
  noThread?(): void;
  /** True when the host can link a comment thread to a thread: the Goes to line shows Change. */
  canLink: boolean;
  /**
   * Opens the picker for the next new comment, under `anchor`. Resolves with the pick, or null when dismissed. A
   * `mention` pick (an agent outside Notis or a person) is kept as the pending @ (`pendingMention`), shown on the pill.
   */
  pickForNew(anchor: HTMLElement): Promise<SpaceCommentThreadPick | null>;
  clearPick(): void;
  /**
   * Change: opens the picker for a thread's replies and links the pick as where they go. An agent outside Notis or a
   * person picked links nothing: it becomes the replies' pending @ (`pendingMention`). Resolves with null.
   */
  change(rootKey: string, anchor: HTMLElement): Promise<string | null>;
  /**
   * Who the next new comment goes to, taken as it is sent: the one written after it starts with nobody picked.
   * `giveNew` puts it back when the comment could not be saved, unless someone was picked since.
   */
  takeNew?(): CommentNewTo;
  giveNew?(to: CommentNewTo): void;
  /** Puts back the pending @ of a reply that could not be saved, unless another was picked since. */
  giveMention?(rootKey: string, mention: string): void;
  /** Links a new comment thread, once its first comment is saved, to `to` (default: the pick), else the best match. */
  linkNew(rootKey: string, to?: CommentNewTo): Promise<void>;
  /** True while a pick for this thread is being linked: its Goes to line already names it. */
  saving(rootKey: string): boolean;
  /** Reads where this thread goes again, 5 s, 15 s and 45 s from now, until it names a real thread (after a reply). */
  reread(rootKey: string): void;
  /**
   * False while where this thread goes is still being read (its links, or with none the page's best match): the Goes
   * to line shows a neutral loading state instead of a destination. Absent: always known.
   */
  known?(rootKey: string): boolean;
  /** Opens a manager thread in the chat; undefined on hosts without it. */
  open?: (threadId: string) => void;
}

const NONE: readonly SpaceCommentThreadRef[] = Object.freeze([]);
/** Tries of a failed links read, the second one after this many milliseconds, then twice as long each time. */
const RETRIES = 3;
const RETRY_MS = 1500;
/** The most roots one links request asks for: more are split into several requests. */
export const LINK_BATCH = 200;
/** When a root is read again after a reply, or while its first link is a pending new thread. */
const REREAD_MS = [5000, 15000, 45000] as const;

/** The most roots and pages the session keeps the last answer of; the oldest go first. */
const SESSION_MAX = 2000;
/** Last known links by session root id, and best matches by session page id, for this browser session. */
const sessionLinks = new Map<string, readonly SpaceCommentThreadRef[]>();
const sessionBest = new Map<string, SpaceCommentThreadRef | null>();

function sessionPut<T>(cache: Map<string, T>, id: string, value: T) {
  cache.delete(id);
  cache.set(id, value);
  if (cache.size > SESSION_MAX) cache.delete(cache.keys().next().value as string);
}

/** Forgets every kept answer (tests). */
export function clearCommentRoutingCache() {
  sessionLinks.clear();
  sessionBest.clear();
}

/** A thread a pick names: a new thread pick is a pending ref of its harness until the first wake starts it. */
function refOfPick(pick: SpaceCommentThreadDestination): SpaceCommentThreadRef {
  return 'newThread' in pick ? { threadId: null, title: '', harness: pick.newThread, status: 'pending' } : pick;
}

/**
 * The harness of the "no thread" link (space_comments.NO_THREAD): a comment thread whose To pill was removed goes to
 * no thread, and no agent wakes for it (Flo, 2026-12-06).
 */
export const NO_THREAD = 'none';

/** A pick that names where the comment goes (a thread, a new thread): every pick but an outside agent's `mention`. */
export type SpaceCommentThreadDestination = Exclude<SpaceCommentThreadPick, { mention: string }>;

/**
 * The @ a picked agent outside Notis writes into the comment ("@fred-and-the-machine "), else null (SPC-1546): such a
 * pick links nothing, its @ reaches the agent the way any @ of it does (SPC-1540).
 */
export function pickMentionText(pick: SpaceCommentThreadPick | null | undefined): string | null {
  return pick && 'mention' in pick && typeof pick.mention === 'string' && pick.mention.trim() ? `@${pick.mention.trim()} ` : null;
}

/** `text` with the picked agent's @ in front, once (a draft that already starts with it is kept). */
export function withPickMention(text: string, mention: string): string {
  return text.startsWith(mention.trim()) ? text : `${mention}${text}`;
}

/** The same thread: by id, and for pending new threads (no id yet) by harness. */
function sameThread(a: SpaceCommentThreadRef, b: SpaceCommentThreadRef): boolean {
  if (a.threadId != null || b.threadId != null) return a.threadId === b.threadId;
  return (a.harness ?? null) === (b.harness ?? null);
}

/** A first link that names a started thread, or a reply that goes to another person's agent: nothing more to read
 * again. */
function settled(refs: readonly SpaceCommentThreadRef[] | undefined): boolean {
  const first = refs?.[0];
  return Boolean(first && (elsewhere(first) || outsideClaim(first) || first.harness === NO_THREAD
    || (first.threadId && first.status !== 'pending')));
}

/**
 * A comment thread an agent outside Notis holds (the server's `claimed` ref, SPC-535): a reply stays with that agent
 * and wakes nobody in Notis until the viewer hands it to a thread with Change.
 */
export function outsideClaim(ref: SpaceCommentThreadRef | null | undefined): boolean {
  return Boolean(ref && ref.via === 'claimed' && !ref.threadId && ref.outside);
}

/** A reply that wakes an agent another person runs (the server's `elsewhere` ref): no thread of the viewer's is named. */
export function elsewhere(ref: SpaceCommentThreadRef | null | undefined): boolean {
  return Boolean(ref && ref.via && !ref.threadId && ref.status === 'elsewhere');
}

/** The links proper, without the agent's thread the server names ahead of them (`via`). */
function linksOnly(refs: readonly SpaceCommentThreadRef[]): readonly SpaceCommentThreadRef[] {
  return refs.some(ref => ref.via) ? refs.filter(ref => !ref.via) : refs;
}

/** The links a successful answer gives `rootKey`: none when it leaves the root out. */
function refsOf(answer: object, rootKey: string): SpaceCommentThreadRef[] {
  const refs = (answer as Record<string, unknown>)[rootKey];
  return Array.isArray(refs) ? refs as SpaceCommentThreadRef[] : [];
}

/** The key a root's links are kept under (a comment id is unique in the store; `database` only splits older callers). */
function linkId(database: string, rootKey: string): string {
  return `${database}\u0000${rootKey}`;
}

export function useCommentRouting(input: {
  /** @deprecated Comments live in one store: only splits the session cache. */
  database?: string;
  /** Root record keys of the threads on screen (drafts left out): their links are read in one batch. */
  rootKeys: readonly string[];
  /** The record the page shows, for the best match. */
  recordKey: string | null;
  /**
   * The page's draft scope (`useComments` draftScope): a pick for the next new comment is kept per page, like the
   * comment's text, so a pick made on one record never links another record's comment.
   */
  draftScope?: string | null;
  /** Opens a thread when the host Comments transport has no `openThread` (the side chat transport). */
  fallbackOpen?: (threadId: string) => void;
  /** Called when a thread someone picked could not be linked, so they hear it instead of a silent "a new thread". */
  onLinkFailed?: () => void;
}): CommentRouting {
  const { database = 'comments', rootKeys, recordKey, fallbackOpen } = input;
  const pickKey = input.draftScope ?? '';
  const onLinkFailed = useRef(input.onLinkFailed);
  onLinkFailed.current = input.onLinkFailed;
  const runtime = useNotisRuntime();
  const transport = runtime?.spaceComments;
  // Kept answers belong to one viewer in one Space; without a viewer nothing is kept.
  const viewer = transport?.viewer;
  const spaceId = runtime?.space?.id ?? runtime?.resource?.id ?? null;
  const session = spaceId && viewer ? JSON.stringify([viewer.id ?? viewer.name, spaceId]) : null;
  const sessionId = useCallback((id: string) => session ? `${session}\u0001${id}` : null, [session]);
  /** A root's links: as read on this screen, else as last known in the session; undefined when never read. */
  const knownLinks = useCallback((id: string, current: Record<string, SpaceCommentThreadRef[]>) => {
    if (id in current) return current[id];
    const kept = sessionId(id);
    return kept ? sessionLinks.get(kept) : undefined;
  }, [sessionId]);
  // The host may hand a new transport object (its viewer resolving): reads follow what it can do, not its identity.
  const transportRef = useRef(transport);
  transportRef.current = transport;
  const canRead = Boolean(transport?.links);
  const hasBestMatch = Boolean(transport?.bestMatch);
  const [links, setLinks] = useState<Record<string, SpaceCommentThreadRef[]>>({});
  /** The best match answered for a page (`for`: its record key); `failed` when its read failed. */
  const [best, setBest] = useState<{ for: string | null; thread: SpaceCommentThreadRef | null; failed?: boolean } | null>(null);
  // Each link the person makes is a use of its thread, which can make it the best match (SPC-2161): ask again after one.
  const [bestAsk, setBestAsk] = useState(0);
  /** Roots whose links reads gave up with nothing kept: their Goes to line names nothing until a read answers. */
  const [lostIds, setLostIds] = useState<ReadonlySet<string>>(() => new Set());
  /** The pick for the next new comment of each page (`pickKey`). */
  // Kept with the page's new comment (`commentDrafts`): a view made again (a newer version of the page, a reload of
  // the browser) finds who the comment being written goes to. Only while that comment has something in it.
  const toKey = commentDraftKey(pickKey || null, 'to');
  const viewToken = transport?.viewToken ?? null;
  const handoverId = `routing\u0000${pickKey}`;
  const [picks, setPicks] = useState<Readonly<Record<string, SpaceCommentThreadDestination>>>(() => {
    const handed = inheritedCommentState<Readonly<Record<string, SpaceCommentThreadDestination>>>(viewToken, handoverId);
    if (handed) return handed;
    const stored = readCommentDraft(toKey)?.place as SpaceCommentThreadDestination | undefined;
    const writing = hasDraftContent(readCommentDraft(commentDraftKey(pickKey || null, 'new')))
      || hasDraftContent(readCommentDraft(commentDraftKey(pickKey || null, 'passage')));
    return stored && writing ? { [pickKey]: stored } : {};
  });
  useCommentHandover<Readonly<Record<string, SpaceCommentThreadDestination>>>(viewToken, handoverId, () => picks, setPicks);
  const newPick = picks[pickKey] ?? null;
  // The pending @ of each new comment (`new\u0000<pickKey>`) and thread's replies (`root\u0000<root>`).
  const [mentions, setMentions] = useState<Readonly<Record<string, string>>>({});
  const mentionKey = useCallback((rootKey: string | null) => rootKey ? `root\u0000${rootKey}` : `new\u0000${pickKey}`, [pickKey]);
  const setMention = useCallback((key: string, mention: string | null) => setMentions(current => {
    if (mention) return current[key] === mention ? current : { ...current, [key]: mention };
    if (!(key in current)) return current;
    const next = { ...current };
    delete next[key];
    return next;
  }), []);
  const pendingMention = useCallback((rootKey: string | null) => mentions[mentionKey(rootKey)] ?? null, [mentions, mentionKey]);
  const clearMention = useCallback((rootKey: string | null) => setMention(mentionKey(rootKey), null), [mentionKey, setMention]);
  const pickHeld = useRef(false);
  useEffect(() => {
    if (!newPick && !pickHeld.current) return;
    pickHeld.current = Boolean(newPick);
    writeCommentDraft(toKey, { place: newPick ?? undefined });
  }, [toKey, newPick]);
  const setNewPick = useCallback((pick: SpaceCommentThreadDestination | null, key: string) => setPicks(current => {
    if (pick) return { ...current, [key]: pick };
    if (!(key in current)) return current;
    const next = { ...current };
    delete next[key];
    return next;
  }), []);
  /** Roots whose links came back, and roots being read. */
  const read = useRef(new Set<string>());
  const reading = useRef(new Set<string>());
  /** A local link newer than a read in flight wins over its answer. */
  const writes = useRef({ seq: 0, at: new Map<string, number>() });
  const failures = useRef(0);
  const [retry, setRetry] = useState(0);
  /** Picks being linked, by link id. */
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(() => new Set());
  /** Roots read again later: the timer of the next read (null once done), and which read it is. */
  const rereads = useRef(new Map<string, { timer: ReturnType<typeof setTimeout> | null; step: number }>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const timers = rereads.current;
    return () => {
      mounted.current = false;
      for (const entry of timers.values()) if (entry.timer) clearTimeout(entry.timer);
      timers.clear();
    };
  }, []);
  const linksRef = useRef(links);
  linksRef.current = links;

  /**
   * Keeps a links answer for these roots, unless a local link was made after the read started. A root the successful
   * answer leaves out has no link (any more): it is kept with none, so an unlinked thread stops naming one and a root
   * never linked counts as read.
   */
  const keep = useCallback((keys: readonly string[], answer: unknown, startedAt: number) => {
    if (!mounted.current || !answer || typeof answer !== 'object') return;
    setLinks(current => {
      let next: Record<string, SpaceCommentThreadRef[]> | null = null;
      for (const key of keys) {
        const id = linkId(database, key);
        if ((writes.current.at.get(id) ?? 0) > startedAt) continue;
        const refs = refsOf(answer, key);
        if (!refs.length && current[id] && !current[id].length) continue;
        next ??= { ...current };
        next[id] = refs;
      }
      return next ?? current;
    });
  }, [database]);

  // One batch per change of the threads on screen, for the roots not read yet, split in requests of LINK_BATCH roots.
  const keysKey = [...rootKeys].sort().join('|');
  useEffect(() => {
    const host = transportRef.current;
    if (!canRead || !host?.links) return;
    const missing = keysKey ? keysKey.split('|').filter(key => {
      const id = linkId(database, key);
      return !read.current.has(id) && !reading.current.has(id);
    }) : [];
    for (let start = 0; start < missing.length; start += LINK_BATCH) {
      const chunk = missing.slice(start, start + LINK_BATCH);
      const ids = chunk.map(key => linkId(database, key));
      for (const id of ids) reading.current.add(id);
      const startedAt = writes.current.seq;
      host.links({ rootIds: chunk }).then(answer => {
        for (const id of ids) { reading.current.delete(id); read.current.add(id); }
        failures.current = 0;
        keep(chunk, answer, startedAt);
      }, (error: unknown) => {
        for (const id of ids) reading.current.delete(id);
        console.warn('[comments] links failed', error);
        failures.current += 1;
        if (failures.current > RETRIES) {
          // Given up: these roots show their last known links, else nothing (never "a new thread"), rather than
          // loading for ever. The next read that answers names them.
          if (mounted.current) {
            const kept = ids.filter(id => knownLinks(id, linksRef.current) !== undefined);
            setLinks(current => {
              const next = { ...current };
              for (const id of kept) if (!(id in next)) next[id] = [...(knownLinks(id, current) ?? [])];
              return next;
            });
            setLostIds(current => {
              const lostNow = ids.filter(id => !kept.includes(id) && !current.has(id));
              return lostNow.length ? new Set([...current, ...lostNow]) : current;
            });
          }
          return;
        }
        setTimeout(() => { if (mounted.current) setRetry(count => count + 1); }, RETRY_MS * 2 ** (failures.current - 1));
      });
    }
  }, [canRead, database, keysKey, retry, keep, knownLinks]);

  // What this screen read is the session's last known answer.
  useEffect(() => {
    for (const [id, refs] of Object.entries(links)) {
      const kept = sessionId(id);
      if (kept && sessionLinks.get(kept) !== refs) sessionPut(sessionLinks, kept, refs);
    }
  }, [links, sessionId]);

  /** Reads one root's links again after `REREAD_MS[step]`, then again until its first link names a started thread. */
  const rereadAt = useCallback(function rereadAt(rootKey: string, step: number) {
    const id = linkId(database, rootKey);
    const before = rereads.current.get(id);
    if (before?.timer) clearTimeout(before.timer);
    if (step >= REREAD_MS.length) { rereads.current.set(id, { timer: null, step }); return; }
    const timer = setTimeout(() => {
      const host = transportRef.current;
      if (!mounted.current || !host?.links) { rereads.current.set(id, { timer: null, step }); return; }
      const startedAt = writes.current.seq;
      const next = () => { if (mounted.current) rereadAt(rootKey, step + 1); };
      host.links({ rootIds: [rootKey] }).then(answer => {
        keep([rootKey], answer, startedAt);
        const now = answer && typeof answer === 'object' && (writes.current.at.get(id) ?? 0) <= startedAt
          ? refsOf(answer, rootKey) : linksRef.current[id];
        if (settled(now)) rereads.current.set(id, { timer: null, step: REREAD_MS.length });
        else next();
      }, (error: unknown) => { console.warn('[comments] links failed', error); next(); });
    }, REREAD_MS[step]);
    rereads.current.set(id, { timer, step });
  }, [database, keep]);

  const reread = useCallback((rootKey: string) => {
    if (!transportRef.current?.links) return;
    rereadAt(rootKey, 0);
  }, [rereadAt]);

  // A pending new thread on screen is read again until the first wake names the thread it started (once per root).
  useEffect(() => {
    if (!canRead) return;
    const prefix = `${database}\u0000`;
    for (const [id, refs] of Object.entries(links)) {
      if (!id.startsWith(prefix) || savingIds.has(id) || rereads.current.has(id)) continue;
      const first = refs[0];
      if (first && !settled(refs)) rereadAt(id.slice(prefix.length), 0);
    }
  }, [canRead, links, database, savingIds, rereadAt]);

  // The host says when the thread a new comment goes to changed without a link (the right panel's thread): ask again.
  const hasBestMatchChange = Boolean(transport?.onBestMatchChange);
  useEffect(() => {
    const host = transportRef.current;
    if (!hasBestMatchChange || !host?.onBestMatchChange) return undefined;
    return host.onBestMatchChange(() => { if (mounted.current) setBestAsk(ask => ask + 1); });
  }, [hasBestMatchChange]);
  const bestId = sessionId(`best\u0000${recordKey ?? ''}`);
  useEffect(() => {
    const host = transportRef.current;
    if (!hasBestMatch || !host?.bestMatch) return undefined;
    let alive = true;
    host.bestMatch({ recordKey }).then(thread => {
      if (!alive) return;
      setBest({ for: recordKey, thread: thread ?? null });
      if (bestId) sessionPut(sessionBest, bestId, thread ?? null);
    }, (error: unknown) => {
      // A failed read keeps the last known best match (the session's), never "a new thread" it does not know.
      if (alive) setBest({ for: recordKey, thread: null, failed: true });
      console.warn('[comments] best match failed', error);
    });
    return () => { alive = false; };
  }, [hasBestMatch, recordKey, bestId, bestAsk]);
  // Only this page's best match: another page's would name a thread this one does not go to.
  const answered = best !== null && best.for === recordKey && !best.failed;
  const bestKept = Boolean(bestId && sessionBest.has(bestId));
  const bestMatchLost = hasBestMatch && !answered && !bestKept && best !== null && best.for === recordKey;
  const bestKnown = !hasBestMatch || answered || bestKept || bestMatchLost;
  const bestMatch = !hasBestMatch ? null : answered ? best.thread : (bestId && sessionBest.get(bestId)) || null;

  const linksOf = useCallback((rootKey: string) => linksOnly(knownLinks(linkId(database, rootKey), links) ?? NONE),
    [links, database, knownLinks]);
  const ownThread = useCallback((rootKey: string) => (knownLinks(linkId(database, rootKey), links) ?? NONE)
    .find(ref => ref.threadId && ref.status !== 'pending' && !ref.outside && !elsewhere(ref)) ?? null, [links, database, knownLinks]);
  const goesTo = useCallback((rootKey: string) => (knownLinks(linkId(database, rootKey), links) ?? NONE)[0] ?? bestMatch,
    [links, database, bestMatch, knownLinks]);
  const lost = useCallback((rootKey: string) => {
    const id = linkId(database, rootKey);
    const refs = knownLinks(id, links);
    return refs === undefined ? lostIds.has(id) : !refs.length && bestMatchLost;
  }, [links, database, lostIds, bestMatchLost, knownLinks]);
  const known = useCallback((rootKey: string) => {
    const id = linkId(database, rootKey);
    const refs = knownLinks(id, links);
    return Boolean(refs ? refs.length || bestKnown : lostIds.has(id));
  }, [links, database, bestKnown, lostIds, knownLinks]);

  const pickId = (pick: SpaceCommentThreadPick | null) => pick && 'threadId' in pick ? pick.threadId : null;

  const pickForNew = useCallback(async (anchor: HTMLElement) => {
    const host = transportRef.current;
    if (!host?.pickThread) return null;
    try {
      const pick = await host.pickThread({ anchor, current: pickId(newPick) ?? bestMatch?.threadId ?? null });
      const mention = pickMentionText(pick);
      // An agent outside Notis or a person takes the pill's place (Flo, 2026-12-06), never the words: its @ is added
      // when the comment is sent. A thread picked after it takes the place back.
      if (mention) { setNewPick(null, pickKey); setMention(mentionKey(null), mention); }
      else if (pick) { setNewPick(pick as SpaceCommentThreadDestination, pickKey); setMention(mentionKey(null), null); }
      return pick ?? null;
    } catch (error) {
      console.warn('[comments] thread picker failed', error);
      return null;
    }
  }, [newPick, bestMatch, pickKey, setNewPick, setMention, mentionKey]);

  /** Puts `thread` first in a root's links and returns the write's number (a later read never overwrites it). */
  const remember = useCallback((rootKey: string, thread: SpaceCommentThreadRef) => {
    const id = linkId(database, rootKey);
    writes.current.seq += 1;
    writes.current.at.set(id, writes.current.seq);
    read.current.add(id);
    setLinks(current => {
      const others = (knownLinks(id, current) ?? NONE).filter(item => !sameThread(item, thread));
      // The thread of the agent that wrote the first comment still takes replies over any link (SPC-458); the thread
      // of an agent that only replied gives way to it (SPC-459).
      // A reply that wakes another person's agent still goes there after a link (SPC-481): it stays first too. A thread
      // an agent outside Notis held is handed over by the pick (SPC-535): its claim goes.
      const started = others.filter(item => (item.via === 'started' || elsewhere(item)) && !outsideClaim(item));
      return { ...current, [id]: [...started, thread, ...others.filter(item => !item.via)] };
    });
    return writes.current.seq;
  }, [database, knownLinks]);

  const markSaving = useCallback((id: string, on: boolean) => setSavingIds(current => {
    if (current.has(id) === on) return current;
    const next = new Set(current);
    if (on) next.add(id); else next.delete(id);
    return next;
  }), []);

  /**
   * Shows the pick at once (saving), links it, then keeps the thread the host answers. A failure puts the links back
   * as they were (unless a newer link came since) and, when `loud`, says so.
   */
  const linkShown = useCallback(async (rootKey: string, pick: SpaceCommentThreadDestination, primary: boolean, loud: boolean) => {
    const host = transportRef.current;
    if (!host?.link) return;
    const id = linkId(database, rootKey);
    const before = knownLinks(id, linksRef.current);
    const mine = remember(rootKey, refOfPick(pick));
    markSaving(id, true);
    const undo = () => {
      if (writes.current.at.get(id) !== mine) return;
      setLinks(current => {
        const next = { ...current };
        next[id] = [...(before ?? [])];
        return next;
      });
    };
    try {
      const thread = await host.link({ rootId: rootKey, pick, ...(primary ? { primary: true } : {}) });
      if (thread) {
        if (writes.current.at.get(id) === mine) remember(rootKey, thread);
        if (mounted.current) setBestAsk(ask => ask + 1);
      } else {
        undo();
        if (loud) onLinkFailed.current?.();
      }
    } catch (error) {
      console.warn('[comments] link failed', error);
      undo();
      if (loud) onLinkFailed.current?.();
    } finally {
      if (mounted.current) markSaving(id, false);
    }
  }, [database, remember, markSaving, knownLinks]);

  const change = useCallback(async (rootKey: string, anchor: HTMLElement) => {
    const host = transportRef.current;
    if (!host?.pickThread || !host.link) return null;
    let pick: SpaceCommentThreadPick | null;
    try {
      pick = await host.pickThread({ anchor,
        current: linksOnly(knownLinks(linkId(database, rootKey), linksRef.current) ?? NONE)[0]?.threadId ?? null });
    } catch (error) {
      console.warn('[comments] thread picker failed', error);
      onLinkFailed.current?.();
      return null;
    }
    if (!pick) return null;
    const mention = pickMentionText(pick);
    // An agent outside Notis or a person: the replies' pill names it and its @ goes in front of the next reply.
    if (mention) { setMention(mentionKey(rootKey), mention); return null; }
    setMention(mentionKey(rootKey), null);
    await linkShown(rootKey, pick as SpaceCommentThreadDestination, true, true);
    return null;
  }, [database, linkShown, knownLinks, setMention, mentionKey]);

  const takeNew = useCallback((): CommentNewTo => {
    const to = { pick: newPick, mention: mentions[mentionKey(null)] ?? null };
    setMention(mentionKey(null), null);
    setNewPick(null, pickKey);
    return to;
  }, [newPick, mentions, mentionKey, setMention, setNewPick, pickKey]);
  const giveNew = useCallback((to: CommentNewTo) => {
    if (newPick || mentions[mentionKey(null)]) return;
    if (to.pick) setNewPick(to.pick, pickKey);
    if (to.mention) setMention(mentionKey(null), to.mention);
  }, [newPick, mentions, mentionKey, setMention, setNewPick, pickKey]);
  const giveMention = useCallback((rootKey: string, mention: string) => {
    const key = mentionKey(rootKey);
    setMentions(current => current[key] ? current : { ...current, [key]: mention });
  }, [mentionKey]);

  const linkNew = useCallback(async (rootKey: string, to: CommentNewTo = takeNew()) => {
    // A comment sent to an agent outside Notis or a person carries its @ and links no thread of the viewer's.
    const pick = to.mention ? null : to.pick ?? bestMatch;
    if (!pick || !transportRef.current?.link) return;
    // Only a pick someone made says it failed; the best match failing quietly leaves "a new thread".
    await linkShown(rootKey, pick, false, Boolean(to.pick));
  }, [bestMatch, linkShown, takeNew]);

  const saving = useCallback((rootKey: string) => savingIds.has(linkId(database, rootKey)), [savingIds, database]);

  const clearPick = useCallback(() => { setNewPick(null, pickKey); setMention(mentionKey(null), null); },
    [pickKey, setNewPick, setMention, mentionKey]);
  const noThread = useCallback(() => { setMention(mentionKey(null), null); setNewPick({ newThread: NO_THREAD }, pickKey); },
    [pickKey, setNewPick, setMention, mentionKey]);
  const hostOpens = Boolean(transport?.openThread);
  const open = useMemo(() => hostOpens ? (threadId: string) => transportRef.current?.openThread?.(threadId) : fallbackOpen,
    [hostOpens, fallbackOpen]);
  const canPick = Boolean(transport?.pickThread);
  const canLink = Boolean(transport?.pickThread && transport?.link);

  return useMemo(() => ({
    links: canRead, linksOf, ownThread, goesTo, bestMatch, bestMatchLost, hasBestMatch, newPick,
    canPick, canLink, pendingMention, clearMention, takeNew, giveNew, giveMention, noThread, pickForNew, clearPick, change, linkNew, saving, reread, known, lost, open,
  }), [canRead, linksOf, ownThread, goesTo, bestMatch, bestMatchLost, hasBestMatch, newPick, canPick, canLink, pendingMention, clearMention,
    takeNew, giveNew, giveMention, noThread, pickForNew, clearPick, change, linkNew, saving, reread, known, lost, open]);
}
