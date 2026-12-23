/**
 * The review run: one comment after the other. With "Waiting for you" on, the pane lists the comment threads that wait
 * for the viewer; an answer, Done or a sent reply takes the next step, and J and K move between cards. The host (the
 * Portal) knows what the pane cannot: whether a run is going, how many wait in its scope, whether another page follows
 * this one and what the person's setting says. They share this module (`@notis/sdk/ui` is one instance for both).
 *
 * - The host tells the pane (`setReviewRunHost`): a run is going, the count in its scope, whether another page with
 *   waiting comments follows, and the setting "Move to the next one after sending".
 * - The pane tells the host what it shows (`publishReviewRunPane`): the cards listed in order, the one selected; and
 *   what happened (`emitReviewRunEvent`): a card was selected, answered, the page's last card was passed, the run left
 *   (Escape, or "Waiting for you" turned off). The host also ends the run when its panel is closed.
 * - The host moves the pane (`reviewRunCommands`): next and previous, the last card, the filter.
 * - On a phone the host shows comments as a sheet over the page and says its height (`sheet`): the pane then draws the
 *   selected card alone (half), the list (full) or nothing (low). This holds with or without a run going.
 *
 * One step. Done always moves on. An option picked and a sent reply move on when the setting is on: the card leaves the
 * list and the next one is selected. With the setting off the answer stays in view on its card, which stays listed
 * (it no longer counts as waiting), and next (the bar, J) goes on.
 *
 * Keys, the same as in a conversation: J and K next and previous, Enter the recommended option, 1 to 9 an option by
 * its position, R reply, E Done, Z undo, Escape leaves the run (the panel stays as it is). They are read on the window
 * while a run is going, so they still work once the focus fell back to the page's body (a card that just left the list
 * no longer holds it). They are the run's only with the focus in the Comments panel or on the body: a page that holds
 * the focus keeps its own keys, and a panel that is closed or shows Chat takes none. Out of a run, only with the focus
 * in the pane.
 */

import { answerHeld, holdCommentAnswer } from './heldAnswers';
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { CommentRecord, CommentThread } from './commentModel';
import type { CommentController } from './useComments';
import { hostUndoToast, useWaitingCommentThreads } from './hostPanel';
import { subscribePageDomOrderChange } from './pageOrder';

// ---------- What the host tells the pane ----------

export interface ReviewRunHost {
  /** A run is going: the pane keeps "Waiting for you" on, selects a card and takes the keys from the page's body too. */
  active: boolean;
  /** Goes up by one each time a run starts or crosses to this page: the pane selects its first waiting card again. */
  startToken: number;
  /** The card a crossing asked for (the next page's first waiting one), else the list's first. */
  startKey: string | null;
  /** When true, wait for `startKey` to confirm the target page loaded, then select `keys[0]` (page-place first) instead of `startKey`. */
  startAtFirst?: boolean;
  /** What waits in the run's scope (this Space, or everywhere from the Spaces root); null: not read yet. */
  scopeCount: number | null;
  /** Another page with waiting comments follows this one. */
  hasNext: boolean;
  /** The person's setting "Move to the next one after sending": an answer or a sent reply moves on. */
  advance: boolean;
  /**
   * On a phone the host shows comments as a sheet over the page, and says the height it rests at: at 'half' the pane
   * shows the selected card alone, at 'low' nothing (the host draws its one line), at 'full' the list. Null: no sheet.
   */
  sheet: ReviewRunSheet | null;
}

/** The three heights a phone's comments sheet rests at. */
export type ReviewRunSheet = 'low' | 'half' | 'full';

const HOST_DEFAULT: ReviewRunHost = { active: false, startToken: 0, startKey: null, scopeCount: null, hasNext: false, advance: false, sheet: null };
let host: ReviewRunHost = HOST_DEFAULT;
const hostListeners = new Set<() => void>();

export function reviewRunHost(): ReviewRunHost { return host; }
export function setReviewRunHost(next: Partial<ReviewRunHost>): void {
  const merged: ReviewRunHost = { ...host, ...next };
  if ('startAtFirst' in next && !next.startAtFirst) delete merged.startAtFirst;
  const keys = new Set([...Object.keys(host), ...Object.keys(merged)]) as Set<keyof ReviewRunHost>;
  let changed = false;
  for (const key of keys) if (host[key] !== merged[key]) changed = true;
  if (!changed) return;
  host = merged;
  for (const listener of [...hostListeners]) listener();
}
export function subscribeReviewRunHost(listener: () => void): () => void {
  hostListeners.add(listener);
  return () => { hostListeners.delete(listener); };
}
export function useReviewRunHost(): ReviewRunHost {
  const [value, setValue] = useState(host);
  useEffect(() => {
    const listener = () => setValue(host);
    listener();
    return subscribeReviewRunHost(listener);
  }, []);
  return value;
}

// ---------- What the pane shows ----------

export interface ReviewRunPaneState {
  /** "Waiting for you" is on. */
  waiting: boolean;
  /** The cards listed, in the list's order (their threads' first comments). */
  keys: readonly string[];
  /** The listed cards that still wait (an answered card that stays listed is not one of them). */
  waitingKeys: readonly string[];
  selected: string | null;
  /** A new comment is being written. */
  drafting: boolean;
  /** What the selected card is about, in a few words: the words it quotes, else its place, else how it starts. */
  words?: string | null;
  /** Incremented each time a thread is explicitly revealed (link, pin, card tap), even when already selected. */
  revealRequest?: number;
}

let pane: ReviewRunPaneState | null = null;
const paneListeners = new Set<() => void>();
const sameList = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((key, index) => key === right[index]);
export function reviewRunPane(): ReviewRunPaneState | null { return pane; }
export function publishReviewRunPane(next: ReviewRunPaneState | null): void {
  if (!next && !pane) return;
  if (next && pane && next.waiting === pane.waiting && next.selected === pane.selected && next.drafting === pane.drafting
    && (next.words ?? null) === (pane.words ?? null) && (next.revealRequest ?? 0) === (pane.revealRequest ?? 0)
    && sameList(next.keys, pane.keys) && sameList(next.waitingKeys, pane.waitingKeys)) return;
  pane = next;
  for (const listener of [...paneListeners]) listener();
}
export function subscribeReviewRunPane(listener: () => void): () => void {
  paneListeners.add(listener);
  return () => { paneListeners.delete(listener); };
}

// ---------- What happened in the pane ----------

export type ReviewRunEvent =
  /** A card was selected by the run (a key, the bar, an answer that moved on): the page shows where it sits. */
  | { type: 'selected'; key: string; direction: 'next' | 'previous'; by: 'start' | 'step' | 'answer' }
  /** A card no longer waits: answered, marked done, or replied to. */
  | { type: 'answered'; key: string }
  /** A card waits again: Undo brought it back, or the server refused its answer. */
  | { type: 'restored'; key: string }
  /** The list's last card was passed. `advance`: an answer did it (the setting is on), not next or J. `start`: the run
   * began on a page whose list has no card at all, so nothing was passed: the host offers the next page, never opens it. */
  | { type: 'end'; advance: boolean; start?: true }
  /** The run is left: Escape (the panel stays as it is), or "Waiting for you" turned off (its chip, another filter). */
  | { type: 'leave' };

const eventListeners = new Set<(event: ReviewRunEvent) => void>();
export function emitReviewRunEvent(event: ReviewRunEvent): void {
  for (const listener of [...eventListeners]) listener(event);
}
export function subscribeReviewRunEvents(listener: (event: ReviewRunEvent) => void): () => void {
  eventListeners.add(listener);
  return () => { eventListeners.delete(listener); };
}

// ---------- What the host asks of the pane ----------

export interface ReviewRunCommands {
  /** Selects the next (1) or previous (-1) card. False at the list's end. Previous asks the host's way back first
   * (`registerReviewRunBack`). */
  step(delta: 1 | -1): boolean;
  /** Selects this card, as Previous does: a card the run shows again (`markReviewRunRevisit`) is listed a frame later.
   * False when the page has no such thread. */
  select(key: string): boolean;
  /** Selects the list's last card. */
  last(): boolean;
  /** Turns "Waiting for you" on or off. */
  setWaiting(on: boolean): void;
}

let commands: ReviewRunCommands | null = null;
export function registerReviewRunCommands(next: ReviewRunCommands): () => void {
  commands = next;
  return () => { if (commands === next) commands = null; };
}
export function reviewRunCommands(): ReviewRunCommands | null { return commands; }

/**
 * The host's way back (SPC-2073): the comment the run showed before this one, on this page or another, whatever happened
 * to it since. Previous (the bar, K) asks it first; it answers false when it has none, and the list's previous card is
 * selected as before.
 */
let back: (() => boolean) | null = null;
export function registerReviewRunBack(next: () => boolean): () => void {
  back = next;
  return () => { if (back === next) back = null; };
}

// ---------- Answered here, before the server counts again ----------

/**
 * How long an answer given here outweighs the host's list of what waits. The server files an answer a few seconds
 * later (up to about 24); after that its own list is the truth again (a new question in the same thread waits again).
 */
export const REVIEW_RUN_ANSWER_HOLD_MS = 45_000;

const answered = new Map<string, { at: number; kept: boolean }>();
const answeredListeners = new Set<() => void>();
let answeredVersion = 0;
function emitAnswered() {
  answeredVersion += 1;
  for (const listener of [...answeredListeners]) listener();
}
/** A thread answered in this run: `kept` when its card stays listed with the answer (the setting is off). */
export function markReviewRunAnswered(key: string, kept: boolean, now = Date.now()): void {
  answered.set(key, { at: now, kept });
  emitAnswered();
}
/** Undo: the thread waits again. */
export function unmarkReviewRunAnswered(key: string): void {
  if (answered.delete(key)) emitAnswered();
}
/** Forgets every answer held here (a run that starts, "Waiting for you" turned off). */
export function resetReviewRunAnswered(): void {
  const hadPinned = pinnedTargets.size > 0;
  pinnedTargets.clear();
  if (!answered.size && !hadPinned) return;
  answered.clear();
  emitAnswered();
}
/** Stops keeping answered cards listed under Focus while preserving their waiting hold until the server catches up. */
export function releaseReviewRunKept(keys?: Iterable<string>): void {
  let changed = false;
  if (keys) {
    for (const key of keys) {
      const entry = answered.get(key);
      if (entry?.kept) { entry.kept = false; changed = true; }
    }
  } else {
    for (const entry of answered.values()) {
      if (entry.kept) { entry.kept = false; changed = true; }
    }
  }
  if (changed) emitAnswered();
}

/**
 * Another card was selected: answered cards kept listed under Focus leave now, all but the one selected (Flo,
 * 2026-12-07: a thread leaves the list "only ... after the user has selected an other thread").
 */
export function releaseReviewRunKeptExcept(selected: string | null): void {
  let changed = false;
  for (const [key, entry] of answered) {
    if (entry.kept && key !== selected) { entry.kept = false; changed = true; }
  }
  if (changed) emitAnswered();
}

/**
 * An explicitly opened comment target (via conversation click / comment link / explicit startKey) stays visible
 * under Focus even if `waitingIds` refreshes to omit it, until the reader selects another thread, answers it, or
 * leaves Focus. Scoped per controller owner so unmounting or updating another pane cannot drop this pane's pin.
 */
const pinnedTargets = new Map<unknown, string>();
export function pinReviewRunTarget(key: string, owner: unknown = null): void {
  if (pinnedTargets.get(owner) === key) return;
  pinnedTargets.set(owner, key);
  emitAnswered();
}
export function reviewRunPinnedTarget(key: string, owner?: unknown): boolean {
  if (owner === undefined) {
    for (const pinned of pinnedTargets.values()) if (pinned === key) return true;
    return false;
  }
  return pinnedTargets.get(owner) === key || pinnedTargets.get(null) === key;
}
export function clearReviewRunPinnedTarget(except?: string | null, owner?: unknown): void {
  if (owner === undefined) {
    let changed = false;
    for (const [entryOwner, pinned] of [...pinnedTargets]) {
      if (except && pinned === except) continue;
      pinnedTargets.delete(entryOwner);
      changed = true;
    }
    if (changed) emitAnswered();
    return;
  }
  const current = pinnedTargets.get(owner);
  if (!current || (except && current === except)) return;
  pinnedTargets.delete(owner);
  emitAnswered();
}

/**
 * The cards Previous went back to (SPC-2073): listed under "Waiting for you" whatever happened to them (answered, Done),
 * until the run ends or starts over (`resetReviewRunRevisits`).
 */
const revisits = new Set<string>();
export function markReviewRunRevisit(key: string): void {
  if (revisits.has(key)) return;
  revisits.add(key);
  emitAnswered();
}
export function reviewRunRevisited(key: string): boolean {
  return revisits.has(key);
}
/** The run ended or started over: no card is shown again any more. */
export function resetReviewRunRevisits(): void {
  if (!revisits.size) return;
  revisits.clear();
  emitAnswered();
}
/** Whether the thread was answered here a moment ago: it no longer waits, whatever the host's list says. */
export function reviewRunAnswered(key: string, now = Date.now()): boolean {
  const entry = answered.get(key);
  return Boolean(entry) && now - entry!.at < REVIEW_RUN_ANSWER_HOLD_MS;
}
/** Whether the thread's card stays listed under "Waiting for you" though it was answered (the setting is off). */
export function reviewRunKept(key: string): boolean {
  return answered.get(key)?.kept === true;
}
export function subscribeReviewRunAnswered(listener: () => void): () => void {
  answeredListeners.add(listener);
  return () => { answeredListeners.delete(listener); };
}
/** Re-renders the caller when an answer is marked or undone; returns a number that changes with it. */
export function useReviewRunAnswered(): number {
  const [version, setVersion] = useState(answeredVersion);
  useEffect(() => {
    const listener = () => setVersion(answeredVersion);
    listener();
    return subscribeReviewRunAnswered(listener);
  }, []);
  return version;
}

// ---------- What a card reports ----------

export type ReviewRunAction = {
  kind: 'answered' | 'replied' | 'done'; key: string;
  /** An option picked: whether its write was saved. A refused answer was never given: the thread waits again. */
  saved?: Promise<boolean>;
  /** Whether the thread was waiting right before this action mutated optimistic thread state. */
  wasWaiting?: boolean;
  /** Explicit advance (Cmd/Ctrl+Enter): moves on even when the auto-advance setting is off. */
  advance?: boolean;
  /** An answer held on a touch screen and sent after its hold (SPC-2910): it moves on only while its card is still the
   * selected one, so a card the person went to meanwhile keeps the selection. */
  late?: boolean;
};

const actionListeners = new Set<(action: ReviewRunAction) => boolean>();
/**
 * A card says what the person just did on it. True when a pane's run took it (it moves on, or keeps the card); false
 * when none did and the card acts alone (Done then archives the thread itself).
 */
export function notifyReviewRunAction(action: ReviewRunAction): boolean {
  let taken = false;
  for (const listener of [...actionListeners]) taken = listener(action) || taken;
  return taken;
}

const advanceListeners = new Set<(root: HTMLElement, fromKey: string | null) => boolean>();
/**
 * Explicit advance (Cmd/Ctrl+Enter) without sending a reply: moves to the next waiting card on this page (or reaches
 * the page's end, as auto-advance does) when the pane at `root` runs a waiting filter.
 */
export function notifyReviewRunAdvance(root: HTMLElement | null, fromKey: string | null = null): boolean {
  if (!root) return false;
  let taken = false;
  for (const listener of [...advanceListeners]) taken = listener(root, fromKey) || taken;
  return taken;
}

// ---------- A comment being sent ----------

let sending = 0;
/**
 * A comment was just sent from a comment box, until the returned call-back runs: the run's keys stand still meanwhile.
 * The box lets the focus go to the page as it sends, where a second Enter would otherwise pick a card's recommended
 * option.
 */
export function holdReviewRunKeys(): () => void {
  sending += 1;
  let done = false;
  return () => { if (!done) { done = true; sending -= 1; } };
}

/** Whether a comment was sent a moment ago: a second Cmd/Ctrl+Enter then never skips a card. */
export function commentJustSent(): boolean {
  return sending > 0;
}

// ---------- The pane's side ----------

const TRAVEL_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
/** How long the next card takes to come into place, as the next conversation does. */
export const REVIEW_RUN_TRAVEL_MS = 320;

/**
 * A card comes into place the way the next conversation does: from below for next, from above for previous, over
 * REVIEW_RUN_TRAVEL_MS; a fade alone for reduced motion.
 */
export function cardComesIntoPlace(card: HTMLElement, direction: 'next' | 'previous'): void {
  if (typeof card.animate !== 'function') return;
  const view = card.ownerDocument.defaultView;
  const reduced = view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const sign = direction === 'next' ? 1 : -1;
  card.animate([reduced ? { opacity: 0 } : { transform: `translateY(${sign * 28}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
    { duration: REVIEW_RUN_TRAVEL_MS, easing: TRAVEL_EASING });
}

/** The card that takes the place of one that left the list: the key at the index `before` held it, when nothing else changed. */
export function cardThatTookThePlace(before: readonly string[], after: readonly string[]): string | null {
  if (after.length !== before.length - 1) return null;
  const index = before.findIndex((key, at) => after[at] !== key);
  if (index < 0) return null;
  // Everything else is as it was: one card left (an answer, Done, Delete), nothing was filtered or added.
  for (let at = index; at < after.length; at += 1) if (after[at] !== before[at + 1]) return null;
  return after[index] ?? null;
}

/**
 * After an answer that moves on, Done or Delete, the next card comes into place: the card that takes the place of the
 * one that left slides up into it. A list that changes any other way (a filter, a new comment, Undo) does not move.
 */
export function useNextCardComesIntoPlace(rootRef: RefObject<HTMLElement | null>, scope: unknown): void {
  const seen = useRef<{ keys: string[]; scope: unknown } | null>(null);
  useEffect(() => {
    const cards = [...(rootRef.current?.querySelectorAll<HTMLElement>('[data-comment-scroll] [data-thread]') ?? [])];
    const keys = cards.map(card => card.dataset.thread ?? '');
    const before = seen.current;
    seen.current = { keys, scope };
    // Another filter or item is another list, not a card that left.
    if (!before || before.scope !== scope) return;
    const next = cardThatTookThePlace(before.keys, keys);
    const card = next ? cards.find(item => item.dataset.thread === next) : null;
    if (card) cardComesIntoPlace(card, 'next');
  });
}

/** How long after a run starts a list that fills in may still change which card is first. */
export const START_SETTLE_MS = 6000;
/** How long a run's start waits for the comment it asked for to be listed (a page changing in place, SPC-2072). */
export const START_KEY_WAIT_MS = 1500;

export interface ReviewRunPaneOptions {
  controller: CommentController;
  rootRef: RefObject<HTMLElement | null>;
  /** The threads the pane can list (for the keys and the first card). */
  threads: readonly CommentThread[];
  /** A new comment is being written: the run's keys stand still. */
  drafting: boolean;
  /** The options of a thread's question still waiting for a pick, and the recommended one. */
  asking(thread: CommentThread): { comment: CommentRecord; options: string[]; recommended: string | null } | null;
}

export interface ReviewRunPaneView {
  /** "Waiting for you" is on in the host panel's main pane: the run's rules apply. */
  running: boolean;
  /** Attributes for the pane's root element. */
  attrs: Record<string, string | undefined>;
  /** What waits in the run while it is going (its bar says it; the pane keeps the item scope it set); null: no run. */
  count: number | null;
}

/** The pane the host panel shows beside a page; the stacked panes of the Spaces root and Home stay out of a run. */
function mainPane(root: HTMLElement | null): boolean {
  if (!root || !root.closest('[data-notis-comments-mount]')) return false;
  const shadowHost = (root.getRootNode() as ShadowRoot).host as HTMLElement | undefined;
  return Boolean(shadowHost) && !shadowHost!.hasAttribute('data-space-pane');
}

/** The pane is drawn and can be used: a closed right panel keeps its width, and is inert, like the side that shows Chat. */
function shown(root: HTMLElement | null): boolean {
  if (!root || !root.isConnected || !root.getClientRects().length) return false;
  for (let node: Element | null = root; node;) {
    if (node.closest('[inert]')) return false;
    const home = node.getRootNode() as ShadowRoot;
    node = home.host && home.host.nodeType === 1 ? home.host : null;
  }
  return true;
}

export function commentPaneVisible(root: HTMLElement | null): boolean {
  return shown(root);
}

/**
 * Whether a run going in the pane at `root` may take a key: the focus is in the Comments panel (the pane, its bar, a
 * box of it) or nowhere (the page's body). An element of the page that holds the focus keeps its keys.
 */
export function reviewRunHoldsKeys(root: HTMLElement): boolean {
  const doc = root.ownerDocument;
  const focus = doc.activeElement;
  if (!focus || focus === doc.body || focus === doc.documentElement) return true;
  const shadowHost = (root.getRootNode() as ShadowRoot).host as Element | undefined;
  const panel = shadowHost?.closest('[data-notis-comments-panel]') ?? shadowHost ?? root;
  return panel.contains(focus);
}

/**
 * Whether a selected card may take its question's keys from outside itself (SPC-2218), by the run's own rules: its
 * panel shows (not closed, not inert), no reply is being sent, and the focus is in the Comments panel or nowhere (an
 * element of the page that holds the focus keeps its keys).
 */
export function selectedCardTakesKeys(card: HTMLElement): boolean {
  return sending === 0 && shown(card) && reviewRunHoldsKeys(card);
}

/** Runs `fn` on the window's next frame (a window that draws no frames: its next turn); returns the way to call it off. */
function nextFrame(view: Window | null | undefined, fn: () => void): () => void {
  if (view && typeof view.requestAnimationFrame === 'function') {
    const id = view.requestAnimationFrame(fn);
    return () => view.cancelAnimationFrame(id);
  }
  const id = setTimeout(fn, 0);
  return () => clearTimeout(id);
}

/** Done on a card outside a run: archives it, then selects the card that takes its place, so E archives it in turn. */
export function archiveThenNext(controller: CommentController, root: CommentThread['root'], card: HTMLElement | null): void {
  const scroller = card?.closest('[data-comment-scroll]') ?? null;
  const cards = scroller ? [...scroller.querySelectorAll<HTMLElement>('[data-thread]')] : [];
  const index = card ? cards.indexOf(card) : -1;
  const nextKey = index >= 0 ? (cards[index + 1] ?? cards[index - 1])?.dataset.thread : undefined;
  controller.actions.archive(root);
  const next = nextKey ? controller.threads.find(item => item.root.recordKey === nextKey) : undefined;
  if (!next) return;
  controller.selectThread(next);
  setTimeout(() => {
    const target = scroller ? [...scroller.querySelectorAll<HTMLElement>('[data-thread]')].find(item => item.dataset.thread === nextKey) : null;
    target?.focus({ preventScroll: true });
  }, 0);
}

export function useReviewRunPane({ controller, rootRef, threads, drafting, asking }: ReviewRunPaneOptions): ReviewRunPaneView {
  const run = useReviewRunHost();
  useReviewRunAnswered();
  const live = useRef({ controller, threads, run, asking, drafting });
  live.current = { controller, threads, run, asking, drafting };
  const consumed = useRef(-1);
  // The threads marked Done in this run, and whether each was seen archived since: one that is open again came back
  // (the toast's Undo, Z, a refused write). The last one is the card Z selects again.
  const doneHere = useRef(new Map<string, boolean>());
  const lastDone = useRef<string | null>(null);
  // The card the start picked, until the person moves: a list that fills in after the start (the host's read of what
  // waits lands a moment later) may put another card first, and the run starts on the first one, never the second.
  const startPick = useRef<{ key: string | null; at: number; scope: string | null } | null>(null);
  const waitingIds = useWaitingCommentThreads();
  const waitingOn = controller.waitingFilter;
  // When the run last asked for a card here, and a render once the wait for that card is over.
  const tokenAt = useRef<{ token: number; at: number; initialKey: string | null; sawTarget: boolean }>({
    token: run.startToken,
    at: Date.now(),
    initialKey: controller.threadKey,
    sawTarget: Boolean(run.startKey && controller.threadKey === run.startKey),
  });
  if (tokenAt.current.token !== run.startToken) {
    tokenAt.current = {
      token: run.startToken,
      at: Date.now(),
      initialKey: controller.threadKey,
      sawTarget: Boolean(run.startKey && controller.threadKey === run.startKey),
    };
  } else if (consumed.current !== run.startToken && run.active && run.startKey) {
    const currentKey = controller.threadKey;
    if (currentKey === run.startKey) {
      tokenAt.current.sawTarget = true;
    } else if (currentKey && (tokenAt.current.sawTarget || currentKey !== tokenAt.current.initialKey)) {
      consumed.current = run.startToken;
    }
  }
  const [late, setLate] = useState(0);
  const [, setDomOrderTick] = useState(0);
  const lateTimer = useRef<{ id: number; view: Window } | null>(null);
  const focusCancel = useRef<(() => void) | null>(null);
  const commandSelectCancel = useRef<(() => void) | null>(null);
  const pendingSelectKey = useRef<string | null>(null);
  const selectSeq = useRef(0);
  const cancelPendingFocus = () => {
    selectSeq.current += 1;
    pendingSelectKey.current = null;
    focusCancel.current?.();
    focusCancel.current = null;
    commandSelectCancel.current?.();
    commandSelectCancel.current = null;
  };
  useEffect(() => subscribePageDomOrderChange(() => setDomOrderTick(tick => tick + 1)), []);
  useEffect(() => () => {
    lateTimer.current?.view.clearTimeout(lateTimer.current.id);
    cancelPendingFocus();
  }, []);
  useEffect(() => {
    // Selection changed or run ended: cancel any earlier queued focus frame or Previous retry.
    if (!run.active) cancelPendingFocus();
  }, [run.active, run.startToken]);
  const seenSelection = useRef({ key: controller.threadKey, revealRequest: controller.revealRequest });
  useEffect(() => {
    const prev = seenSelection.current;
    seenSelection.current = { key: controller.threadKey, revealRequest: controller.revealRequest };
    const revealed = controller.revealRequest !== prev.revealRequest;
    const changed = controller.threadKey !== prev.key;
    if (revealed || (changed && controller.threadKey !== pendingSelectKey.current)) {
      cancelPendingFocus();
    }
  }, [controller.threadKey, controller.revealRequest]);

  const cardKeys = () => [...(rootRef.current?.querySelectorAll<HTMLElement>('[data-thread]') ?? [])]
    .map(card => card.dataset.thread ?? '').filter(Boolean);
  const cardOf = (key: string) => [...(rootRef.current?.querySelectorAll<HTMLElement>('[data-thread]') ?? [])]
    .find(card => card.dataset.thread === key) ?? null;
  const threadOf = (key: string | null) => (key ? live.current.threads.find(thread => thread.root.recordKey === key) : undefined);

  const select = (key: string, direction: 'next' | 'previous', by: 'start' | 'step' | 'answer') => {
    const thread = threadOf(key);
    if (!thread) return false;
    cancelPendingFocus();
    const seq = selectSeq.current;
    const runToken = live.current.run.startToken;
    const activeAtSelect = live.current.run.active;
    pendingSelectKey.current = key;
    live.current.controller.selectThread(thread);
    if (by !== 'start') startPick.current = null;
    const view = rootRef.current?.ownerDocument.defaultView;
    // The card is drawn selected a frame later: it takes the focus, and comes into place the way a conversation does
    // (from below for next, from above for previous; a fade alone for reduced motion).
    const settle = (tries: number) => {
      focusCancel.current = null;
      const now = live.current;
      // Bail if a newer selection happened, the reader moved elsewhere, or the run ended/restarted before this frame.
      if (selectSeq.current !== seq || now.controller.threadKey !== key) {
        if (pendingSelectKey.current === key) pendingSelectKey.current = null;
        return;
      }
      if (activeAtSelect && (!now.run.active || now.run.startToken !== runToken)) {
        if (pendingSelectKey.current === key) pendingSelectKey.current = null;
        return;
      }
      const card = cardOf(key);
      if (!card) {
        if (tries > 0) focusCancel.current = nextFrame(view, () => settle(tries - 1));
        else if (pendingSelectKey.current === key) pendingSelectKey.current = null;
        return;
      }
      if (pendingSelectKey.current === key) pendingSelectKey.current = null;
      card.focus({ preventScroll: true });
      // A step (J, K, the bar) brings the card in from the side it comes from. A card that takes the place of one that
      // left (an answer, Done) is moved by the list itself (`useNextCardComesIntoPlace`).
      if (by === 'step') cardComesIntoPlace(card, direction);
    };
    if (view) focusCancel.current = nextFrame(view, () => settle(6)); else settle(0);
    emitReviewRunEvent({ type: 'selected', key, direction, by });
    return true;
  };

  const step = (delta: 1 | -1): boolean => {
    if (delta < 0 && back?.()) return true;
    const keys = cardKeys();
    const current = live.current.controller.threadKey;
    const index = current ? keys.indexOf(current) : -1;
    const target = index < 0 ? (delta > 0 ? keys[0] : keys[keys.length - 1]) : keys[index + delta];
    if (target) return select(target, delta > 0 ? 'next' : 'previous', 'step');
    // Past the page's last card: the host crosses to the next page when one follows; else the selection stays.
    if (delta > 0 && keys.length && live.current.run.hasNext) emitReviewRunEvent({ type: 'end', advance: false });
    return false;
  };

  const waitsKey = (key: string) => {
    const thread = threadOf(key);
    return Boolean(thread) && live.current.controller.waits(thread!);
  };

  /** The card left the waiting list: the next one is selected, or the list's end takes over. */
  const moveOn = (key: string) => {
    const keys = cardKeys();
    const index = keys.indexOf(key);
    if (index < 0) return;
    // After the last card comes a card skipped earlier on this page; with none, the next page.
    const next = keys.slice(index + 1).find(waitsKey) ?? keys.slice(0, index).find(waitsKey);
    if (next && select(next, 'next', 'answer')) return;
    live.current.controller.setThreadKey(null);
    emitReviewRunEvent({ type: 'end', advance: true });
  };

  // Leaving the pane (closing Comments, switching conversations or spaces) drops cards kept listed in Focus.
  useEffect(() => () => {
    releaseReviewRunKept(live.current.controller.threads.map(thread => thread.root.recordKey));
    clearReviewRunPinnedTarget(undefined, live.current.controller.setThreadKey);
  }, []);

  // Explicit advance (Cmd/Ctrl+Enter) without sending a reply: same waiting-queue continuation as auto-advance.
  useEffect(() => {
    const listener = (targetRoot: HTMLElement, fromKey: string | null): boolean => {
      const now = live.current;
      if (targetRoot !== rootRef.current || !mainPane(rootRef.current) || !now.controller.waitingFilter) return false;
      const keys = cardKeys();
      if (!keys.length) return false;
      const rootNode = targetRoot.getRootNode() as Document | ShadowRoot;
      const active = rootNode.activeElement;
      const activeCard = active?.closest<HTMLElement>('[data-thread]') ?? null;
      const slottedCard = targetRoot.ownerDocument.activeElement
        ?.closest<HTMLElement>('[data-comment-box]')?.assignedSlot?.closest<HTMLElement>('[data-thread]') ?? null;
      const cardInRoot = (card: HTMLElement | null) => (card && targetRoot.contains(card) ? card.dataset.thread ?? null : null);
      const focusedKey = fromKey ?? cardInRoot(activeCard) ?? cardInRoot(slottedCard);
      const current = focusedKey ?? now.controller.threadKey;
      const index = current ? keys.indexOf(current) : -1;
      const after = index >= 0 ? keys.slice(index + 1) : keys;
      const before = index > 0 ? keys.slice(0, index) : [];
      const next = after.find(waitsKey) ?? before.find(waitsKey);
      const keptToRelease = [now.controller.threadKey, current].filter(
        (k): k is string => typeof k === 'string' && k.length > 0 && reviewRunKept(k),
      );
      if (keptToRelease.length) releaseReviewRunKept(keptToRelease);
      if (next && select(next, 'next', 'answer')) return true;
      now.controller.setThreadKey(null);
      emitReviewRunEvent({ type: 'end', advance: true });
      return true;
    };
    advanceListeners.add(listener);
    return () => { advanceListeners.delete(listener); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // What a card reports. Done always moves on; an answer and a sent reply move on with the setting (or explicit advance), else they stay until another card is selected.
  useEffect(() => {
    const listener = (action: ReviewRunAction): boolean => {
      const now = live.current;
      const waitsNow = (thread: CommentThread | undefined) => action.wasWaiting ?? (thread ? now.controller.waits(thread) : false);
      if (!mainPane(rootRef.current) || !now.controller.waitingFilter) {
        const thread = threadOf(action.key);
        if (!thread || reviewRunAnswered(action.key) || !waitsNow(thread)) return false;
        if (action.kind === 'done') {
          doneHere.current.set(action.key, false);
          lastDone.current = action.key;
          markReviewRunAnswered(action.key, false);
          emitReviewRunEvent({ type: 'answered', key: action.key });
          return false;
        }
        void action.saved?.then((ok) => {
          if (ok) return;
          unmarkReviewRunAnswered(action.key);
          emitReviewRunEvent({ type: 'restored', key: action.key });
        });
        // Out of a run: no card moves, yet the thread stops waiting at once. Under "Waiting for you" its card stays
        // listed with its answer until another card is selected (Flo, 2026-12-07: "only do it after the user has
        // selected an other thread"); Cmd/Ctrl+Enter, which moves on, takes it out.
        markReviewRunAnswered(action.key, now.controller.waitingFilter && !action.advance);
        emitReviewRunEvent({ type: 'answered', key: action.key });
        return false;
      }
      if (action.kind === 'done') {
        const thread = threadOf(action.key);
        if (!thread || thread.root.status !== 'Open') return true;
        const shouldEmit = !reviewRunAnswered(action.key) && waitsNow(thread);
        // The next card is read before the archive takes this one out of the list.
        const keys = cardKeys();
        const index = keys.indexOf(action.key);
        const next = keys.slice(index + 1).find(waitsKey) ?? keys.slice(0, index).find(waitsKey);
        now.controller.actions.archive(thread.root);
        lastDone.current = action.key;
        if (shouldEmit) {
          doneHere.current.set(action.key, false);
          emitReviewRunEvent({ type: 'answered', key: action.key });
        }
        if (next && select(next, 'next', 'answer')) return true;
        now.controller.setThreadKey(null);
        emitReviewRunEvent({ type: 'end', advance: true });
        return true;
      }
      const thread = threadOf(action.key);
      const shouldEmit = !reviewRunAnswered(action.key) && waitsNow(thread);
      // An answer the server refuses was never given: the thread waits again and the host's numbers come back. When
      // the run has nothing selected by then (it had reached its end), the card that came back is selected.
      if (shouldEmit) {
        void action.saved?.then((ok) => {
          if (ok) return;
          unmarkReviewRunAnswered(action.key);
          emitReviewRunEvent({ type: 'restored', key: action.key });
          if (live.current.controller.threadKey) return;
          const view = rootRef.current?.ownerDocument.defaultView;
          view?.setTimeout(() => { if (!live.current.controller.threadKey && cardOf(action.key)) select(action.key, 'previous', 'step'); }, 60);
        });
      }
      // Under "Waiting for you" an answered or replied thread leaves the list only once another card is selected (Flo,
      // 2026-12-07: "only do it after the user has selected an other thread ... this way we don't lose the position in
      // the list"). With "Move to the next one after sending" on (or Cmd/Ctrl+Enter) the next card is selected now, read
      // while this one is still listed, and this one leaves; off, the selected card stays in place with its answer and
      // leaves when J, K, a click or the bar selects another (`useComments` releases it).
      if ((!now.run.advance && !action.advance) || (action.late && live.current.controller.threadKey !== action.key)) {
        if (shouldEmit) {
          markReviewRunAnswered(action.key, true);
          emitReviewRunEvent({ type: 'answered', key: action.key });
        }
        return true;
      }
      moveOn(action.key);
      if (shouldEmit) {
        markReviewRunAnswered(action.key, false);
        emitReviewRunEvent({ type: 'answered', key: action.key });
      } else if (reviewRunKept(action.key)) {
        releaseReviewRunKept([action.key]);
      }
      return true;
    };
    actionListeners.add(listener);
    return () => { actionListeners.delete(listener); };
    // The handlers read `live`; nothing here changes between renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A thread marked Done here that is open again waits again: the host's numbers come back, whatever undid it (the
  // toast's Undo button, Z, a write the server refused).
  useEffect(() => {
    for (const [key, archived] of doneHere.current) {
      const thread = controller.threads.find(item => item.root.recordKey === key);
      if (!thread) continue;
      if (thread.root.status !== 'Open') { if (!archived) doneHere.current.set(key, true); continue; }
      if (!archived) continue;
      doneHere.current.delete(key);
      unmarkReviewRunAnswered(key);
      emitReviewRunEvent({ type: 'restored', key });
    }
  });

  // What the host asks.
  useEffect(() => {
    if (!mainPane(rootRef.current)) return undefined;
    const unregister = registerReviewRunCommands({
      step,
      select: (key) => {
        if (!threadOf(key)) return false;
        cancelPendingFocus();
        const seq = selectSeq.current;
        const runToken = live.current.run.startToken;
        const activeAtCall = live.current.run.active;
        const revealAtCall = live.current.controller.revealRequest;
        const threadKeyAtCall = live.current.controller.threadKey;
        pendingSelectKey.current = key;
        // A card shown again is listed once the pane draws the list again.
        const view = rootRef.current?.ownerDocument.defaultView;
        const attempt = (tries: number) => {
          commandSelectCancel.current = null;
          const now = live.current;
          if (selectSeq.current !== seq || now.controller.revealRequest !== revealAtCall) {
            if (pendingSelectKey.current === key) pendingSelectKey.current = null;
            return;
          }
          if (now.controller.threadKey !== threadKeyAtCall && now.controller.threadKey !== key) {
            if (pendingSelectKey.current === key) pendingSelectKey.current = null;
            return;
          }
          if (activeAtCall && (!now.run.active || now.run.startToken !== runToken)) {
            if (pendingSelectKey.current === key) pendingSelectKey.current = null;
            return;
          }
          if (cardOf(key) || tries <= 0 || !view) { select(key, 'previous', 'step'); return; }
          commandSelectCancel.current = nextFrame(view, () => attempt(tries - 1));
        };
        attempt(8);
        return true;
      },
      last: () => {
        const keys = cardKeys();
        const key = keys[keys.length - 1];
        return key ? select(key, 'previous', 'step') : false;
      },
      setWaiting: next => {
        if (!next) { releaseReviewRunKept(); resetReviewRunRevisits(); clearReviewRunPinnedTarget(undefined, live.current.controller.setThreadKey); }
        live.current.controller.setWaitingFilter(next);
      },
    });
    return () => {
      commandSelectCancel.current?.();
      commandSelectCancel.current = null;
      unregister();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A run that starts here, or crosses to this page: the filter goes on, for every item of the page, and the first
  // waiting card is selected (the one the crossing asked for, else the list's first).
  const ready = !controller.loading;
  useEffect(() => {
    if (!run.active || !ready || consumed.current === run.startToken || !mainPane(rootRef.current)) return undefined;
    if (!waitingOn) {
      releaseReviewRunKept();
      controller.setWaitingFilter(true);
      if (controller.anchors.length) controller.setFilter('all');
      return undefined;
    }
    // A crossing that names its comment, with the filter kept on from the page before: when the list shows one item's
    // comments and hides that one (a comment on the whole page), it widens to every item of the page, as above.
    if (run.startKey && controller.filter === 'anchor' && controller.anchors.length
      && controller.threads.some(thread => thread.root.recordKey === run.startKey)
      && !controller.visibleThreads.some(thread => thread.root.recordKey === run.startKey)) {
      controller.setFilter('all');
      return undefined;
    }
    // The filtered list is drawn by now: its first card, read from the list itself, never from the threads' order.
    const view = rootRef.current?.ownerDocument.defaultView;
    const start = () => {
      if (consumed.current === run.startToken) return;
      const keys = cardKeys();
      // Nothing listed while the host has not said what waits: the list is not known yet, so this is not the end.
      if (!keys.length && waitingIds === null) return;
      // The comment the run opened this page for is not listed yet while it still waits: a page that changed in place
      // (SPC-2072) still lists the page before for a moment. It is waited for briefly; one that comes later still is
      // taken by the start's pick below, while the person has not moved.
      const asked = run.startKey ? threadOf(run.startKey) : undefined;
      const waited = Date.now() - tokenAt.current.at;
      // Wait for an explicit startKey to appear in the filtered list unless it is definitively closed/answered.
      // Host waitingIds can refresh a tick after startReviewRun changes pile, so controller.waits(asked) may be
      // momentarily false even when the opened comment is waiting.
      const askedClosed = Boolean(asked && (asked.root.status !== 'Open' || reviewRunAnswered(asked.root.recordKey)));
      if (run.startKey && !keys.includes(run.startKey) && !askedClosed && waited < START_KEY_WAIT_MS) {
        if (view && !lateTimer.current) {
          const id = view.setTimeout(() => { lateTimer.current = null; setLate(value => value + 1); }, START_KEY_WAIT_MS - waited);
          lateTimer.current = { id, view };
        }
        return;
      }
      consumed.current = run.startToken;
      if (run.startKey && !run.startAtFirst && !keys.includes(run.startKey) && asked) {
        // The clicked comment exists on this page even though the waiting list did not include it: keep it selected
        // instead of overriding it with keys[0].
        pinReviewRunTarget(asked.root.recordKey, live.current.controller.setThreadKey);
        startPick.current = { key: asked.root.recordKey, at: Date.now(), scope: live.current.controller.pageFilter };
        live.current.controller.revealThread(asked);
        return;
      }
      const explicitTarget = Boolean(run.startKey && !run.startAtFirst && keys.includes(run.startKey));
      const key = explicitTarget ? run.startKey! : keys[0];
      if (explicitTarget && key) pinReviewRunTarget(key, live.current.controller.setThreadKey);
      startPick.current = { key: key ?? null, at: Date.now(), scope: live.current.controller.pageFilter };
      if (key) select(key, 'next', 'start');
      else { live.current.controller.setThreadKey(null); emitReviewRunEvent({ type: 'end', advance: false, start: true }); }
    };
    if (!view) { start(); return undefined; }
    return nextFrame(view, start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.active, run.startToken, run.startKey, run.startAtFirst, ready, waitingOn, waitingIds, threads, late]);

  // The list filled in after the start and the person has not moved: the start's pick is taken again.
  useEffect(() => {
    const pick = startPick.current;
    if (!pick || !run.active || !waitingOn) return;
    // The person widened the list to the whole Space (or back): what fills in now is their pick, not a late start, so
    // the run never crosses to another page by itself.
    if (Date.now() - pick.at > START_SETTLE_MS || controller.threadKey !== pick.key || controller.pageFilter !== pick.scope) {
      startPick.current = null; return;
    }
    const keys = cardKeys();
    // An explicit startKey never yields to keys[0]; if it arrives after a fallback, switch to it.
    if (run.startKey && !run.startAtFirst) {
      if (!keys.includes(run.startKey) || pick.key === run.startKey) return;
      startPick.current = { key: run.startKey, at: pick.at, scope: pick.scope };
      select(run.startKey, 'next', 'start');
      return;
    }
    const key = keys[0];
    if (!key || key === pick.key) return;
    startPick.current = { key, at: pick.at, scope: pick.scope };
    select(key, 'next', 'start');
  });

  // "Waiting for you" turned off while a run is going (its chip removed, another filter picked, a thread that does not
  // wait opened, a new comment started): the run is left, so the next page opened does not turn the filter on again.
  const wasWaiting = useRef(waitingOn);
  useEffect(() => {
    const was = wasWaiting.current;
    wasWaiting.current = waitingOn;
    if (was && !waitingOn && live.current.run.active && mainPane(rootRef.current)) emitReviewRunEvent({ type: 'leave' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingOn]);

  // What the host reads: the cards listed, those that still wait, the one selected.
  useEffect(() => {
    if (!mainPane(rootRef.current)) return;
    const keys = cardKeys();
    const selected = controller.threadKey && keys.includes(controller.threadKey) ? controller.threadKey : null;
    // The selected card's own first words, as it draws them: its quote, its place, else the comment's text.
    const about = selected ? cardOf(selected)?.querySelector('[data-part="quote"], [data-part="place"], .nui-comment-body') : null;
    const words = about?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 120) || null;
    publishReviewRunPane({
      waiting: waitingOn, keys, waitingKeys: keys.filter(key => { const thread = threadOf(key); return Boolean(thread) && controller.waits(thread!); }),
      selected, drafting, words, revealRequest: controller.revealRequest,
    });
  });
  useEffect(() => () => { if (mainPane(rootRef.current) || !rootRef.current) publishReviewRunPane(null); }, [rootRef]);

  // The keys.
  useEffect(() => {
    const root = rootRef.current;
    const view = root?.ownerDocument.defaultView;
    if (!view || !mainPane(root)) return undefined;
    const onKey = (event: KeyboardEvent) => {
      const now = live.current;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      // A key held down acts once: the Enter that sent a reply never goes on to answer the card.
      if (event.repeat || sending > 0) return;
      if (!shown(rootRef.current) || now.drafting || !now.controller.waitingFilter) return;
      const target = event.composedPath()[0];
      const element = target && (target as Element).nodeType === 1 ? target as Element : null;
      // A field keeps its keys, also while it is switched off to send (`contenteditable="false"`).
      if (element?.closest('input, textarea, select, [contenteditable], [role="textbox"], [role="menu"], [role="dialog"], [role="listbox"]')) return;
      const home = rootRef.current!.getRootNode() as ShadowRoot | Document;
      const inside = Boolean(home.activeElement && rootRef.current!.contains(home.activeElement));
      // In a run the keys are the run's with the focus in the Comments panel or on the page's body, never while an
      // element of the page holds it (a Space with keys of its own); out of a run, only with the focus in the pane.
      if (now.run.active ? !reviewRunHoldsKeys(rootRef.current!) : !inside) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const take = () => { event.preventDefault(); event.stopPropagation(); };
      const thread = threadOf(now.controller.threadKey);
      if (key === 'j' || key === 'k') {
        if (event.shiftKey) return;
        take();
        step(key === 'j' ? 1 : -1);
        return;
      }
      if (key === 'Escape') {
        if (!now.run.active) return;
        // An open menu or picker takes this Escape, wherever the focus is: the run is not left by closing it.
        if (rootRef.current?.querySelector('[role="menu"], [role="dialog"], [role="listbox"]')) return;
        take();
        emitReviewRunEvent({ type: 'leave' });
        return;
      }
      if (key === 'z' && !event.shiftKey) {
        // Z is the toast's Undo (a Done, a Delete, or a held choice answer — SPC-4240); a sent reply or an answer
        // already sent has no undo, so Z after one changes nothing, here or on the server.
        const host = hostUndoToast();
        const hasHost = Boolean(host?.hasActive());
        const hasPane = Boolean(now.controller.toaster.toast?.undo);
        if (!hasPane && !hasHost) return;
        take();
        if (hasPane) {
          if (now.controller.toaster.toast?.undoing) return;
          const back = lastDone.current;
          void now.controller.toaster.undo().then(() => {
            // The Done this undid, if it is the last one: its card is selected again once it is listed.
            view.setTimeout(() => {
              if (!back || live.current.controller.threads.find(item => item.root.recordKey === back)?.root.status !== 'Open') return;
              if (lastDone.current === back) lastDone.current = null;
              if (cardOf(back)) select(back, 'previous', 'step');
            }, 60);
          });
          return;
        }
        void host!.undoAll();
        return;
      }
      if (!thread || event.shiftKey) return;
      // A button keeps its own Enter and Space (an option row, the bar); the card and the page give theirs to the run.
      const onControl = Boolean(element?.closest('button, a[href], [role="button"]')) && !element?.matches('.nui-comment-card');
      const ask = now.controller.canWrite ? now.asking(thread) : null;
      const reply = (other?: string) => cardOf(thread.root.recordKey)?.dispatchEvent(
        new view.CustomEvent('notis-comment-reply', { bubbles: false, detail: other ? { other } : null }));
      const pickChoice = (choice: string) => {
        if (!ask) return;
        const wasWaiting = now.controller.waits(thread);
        const askKey = ask.comment.recordKey;
        const rootKey = thread.root.recordKey;
        holdCommentAnswer({
          controller: now.controller,
          comment: ask.comment,
          choice,
          latestAnswer: () => {
            const liveThread = live.current.controller.threads.find(item => item.root.recordKey === rootKey);
            if (!liveThread) return '';
            if (liveThread.root.recordKey === askKey) return liveThread.root.answer;
            return liveThread.replies.find(item => item.recordKey === askKey)?.answer ?? '';
          },
          send: picked => {
            const saved = live.current.controller.actions.answer(ask.comment, picked);
            notifyReviewRunAction({ kind: 'answered', key: rootKey, saved, wasWaiting, late: true });
          },
        });
      };
      // One answer per question: a key in the same instant as the one that answered is spent and sends nothing.
      if ((key === 'Enter' || /^[1-9]$/.test(key)) && ask && (now.controller.actions.answering(ask.comment.recordKey)
        || answerHeld(ask.comment.recordKey)) && !(key === 'Enter' && onControl)) { take(); return; }
      if (key === 'Enter') {
        if (onControl || !ask?.recommended) return;
        take();
        pickChoice(ask.recommended);
        return;
      }
      if (/^[1-9]$/.test(key)) {
        if (!ask) return;
        const position = Number(key);
        if (position > ask.options.length + 1) return;
        take();
        if (position <= ask.options.length) pickChoice(ask.options[position - 1]!);
        else reply(ask.comment.recordKey);
        return;
      }
      if (key === 'r') {
        take();
        reply();
        return;
      }
      if (key === 'e') {
        if (thread.root.status !== 'Open') return;
        take();
        notifyReviewRunAction({ kind: 'done', key: thread.root.recordKey });
      }
    };
    view.addEventListener('keydown', onKey, true);
    return () => view.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const main = mainPane(rootRef.current);
  const running = waitingOn && main;
  return {
    running,
    count: running && run.active ? run.scopeCount : null,
    attrs: {
      'data-run': running && run.active ? '' : undefined,
      'data-run-drafting': running && drafting ? '' : undefined,
      // A phone's sheet: the height it rests at, and whether a card or a new comment is there to show at half.
      'data-sheet': main && run.sheet ? run.sheet : undefined,
      'data-sheet-card': main && run.sheet && controller.threadKey && !drafting ? '' : undefined,
      'data-sheet-drafting': main && run.sheet && drafting ? '' : undefined,
    },
  };
}
