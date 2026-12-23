/**
 * What a comment pane and the host panel around it share. The pane is SDK code drawn in the host Comments panel's
 * shadow root (`hostComments`); the host (the Portal) owns the panel's frame. `@notis/sdk/ui` is one module instance
 * for the host and every Space on the page (`runtimeModules`), so these stores are read on both sides.
 *
 * - Slots. The pane's one header row leaves `<slot name="lead">` and `<slot name="trail">` for the host's own
 *   Chat | Comments switch and close button, its list ends with `<slot name="after-list">`, and the selected card
 *   starts with `<slot name="run-bar">` (the pane's foot holds a second one, which shows the bar only while no card
 *   is selected: the first slot of a name in the tree takes the host's element). They are real shadow DOM slots: the
 *   host renders children of the shadow host with a `slot` attribute, which keep the host's styles and React tree. A
 *   pane drawn anywhere else leaves them empty.
 * - Waiting for you. The host tells the pane which comment threads wait for the viewer, as the server counts them
 *   (`setWaitingCommentThreads`), so the pane's "Waiting for you" filter lists exactly what the host's numbers count,
 *   and the number on its switch (`setWaitingCommentCount`), which the Filter shows beside "Waiting for you".
 * - The Comments switch (SPC-2170). A host that draws the five-position switch the conversations use (Focus,
 *   Running, Later, All, Done) marks the pane's shadow host (`COMMENT_VIEWS_ATTRIBUTE`) and slots the switch into
 *   `<slot name="views">`, a row under
 *   the header; the pane then drops its own "For you" toggle and its Open, Done and All, and publishes which position it
 *   shows with each one's number (`publishCommentPaneView`). The host tells it which threads are put off and which an
 *   agent works on (`setCommentThreadMarks`), and how to put one off (`setCommentLaterAction`).
 * - Comment boxes. A new comment and a reply are written in the host's own composer (the chat box's parts: the pills,
 *   the / and @ menus, attach, Send). The pane asks for one (`useHostComposer`), which adds a slotted box to the shadow
 *   host; the host lists the requests (`subscribeHostComposers`) and draws its composer into each box, so the composer
 *   keeps the host's styles and React tree while it sits inside the card. Where no host draws composers the pane keeps
 *   its own plain text box.
 */

import { useEffect, useRef, useState, type RefObject } from 'react';
import { useIsoLayoutEffect } from '../util';
import type { UsageLimitAction, UsageLimitSnooze } from './usageLimitTypes';
import type { CommentReturn } from './commentDrafts';

/** The slot names a pane leaves for its host. */
export const COMMENT_PANE_SLOTS = Object.freeze({
  /** The start of the header row: the host's Chat | Comments switch. */
  lead: 'lead',
  /** The end of the header row: the host's close button. */
  trail: 'trail',
  /** After the last card: where the review run says what follows this page. */
  afterList: 'after-list',
  /** The top of the selected card, above its quoted words (the pane's foot while none is selected): the review run's bar. */
  runBar: 'run-bar',
  /** A row under the header: the host's Comments switch (Focus, Running, Later, All, Done; SPC-2170). */
  views: 'views',
} as const);

/** The shadow host of the host Comments panel `element` draws in, or null (a card a Space lays out itself). */
export function commentsShadowHost(element: Element | null): HTMLElement | null {
  if (!element || !element.closest('[data-notis-comments-mount]')) return null;
  const root = element.getRootNode() as ShadowRoot;
  const host = root.host;
  // Not `instanceof HTMLElement`: a pane drawn in another window (a test DOM) has that window's own classes.
  return host && host.nodeType === 1 ? host as HTMLElement : null;
}

// ---------- Waiting for you ----------

let waitingIds: ReadonlySet<string> | null = null;
const waitingListeners = new Set<() => void>();

/**
 * The comment threads that wait for the viewer (their first comments' ids), as the server counts them: a mention, an
 * agent's question, a reply in a thread they started or replied to. Null: not read (the pane then counts what it can
 * see for itself, an agent's unanswered question).
 */
export function setWaitingCommentThreads(ids: readonly string[] | null): void {
  if (!ids && !waitingIds) return;
  if (ids && waitingIds && ids.length === waitingIds.size && ids.every(id => waitingIds!.has(id))) return;
  waitingIds = ids ? new Set(ids) : null;
  for (const listener of [...waitingListeners]) listener();
}

export function waitingCommentThreads(): ReadonlySet<string> | null { return waitingIds; }

export function useWaitingCommentThreads(): ReadonlySet<string> | null {
  const [value, setValue] = useState(waitingIds);
  useEffect(() => {
    const listener = () => setValue(waitingIds);
    waitingListeners.add(listener);
    listener();
    return () => { waitingListeners.delete(listener); };
  }, []);
  return value;
}

let waitingHere: number | null = null;
const waitingHereListeners = new Set<() => void>();

/**
 * The number the host shows on its Chat | Comments switch: what waits for the viewer in the Space on screen. The
 * pane's Filter shows the same number beside "Waiting for you", so the two never disagree. Null: the host shows none
 * (the pane then counts what waits on the page it lists).
 */
export function setWaitingCommentCount(count: number | null): void {
  if (waitingHere === count) return;
  waitingHere = count;
  for (const listener of [...waitingHereListeners]) listener();
}

export function useWaitingCommentCount(): number | null {
  const [value, setValue] = useState(waitingHere);
  useEffect(() => {
    const listener = () => setValue(waitingHere);
    waitingHereListeners.add(listener);
    listener();
    return () => { waitingHereListeners.delete(listener); };
  }, []);
  return value;
}

// ---------- Stores both sides read ----------

/** A store both sides read: the value, set from anywhere, and a hook that follows it. */
function sharedValue<T>(initial: T, same: (a: T, b: T) => boolean = Object.is) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (same(value, next)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    use(): T {
      // A function is a value here (the host's Later), never an initializer.
      const [seen, setSeen] = useState(() => value);
      useEffect(() => {
        const listener = () => setSeen(() => value);
        listeners.add(listener);
        listener();
        return () => { listeners.delete(listener); };
      }, []);
      return seen;
    },
  };
}

// ---------- Only one conversation's comments (SPC-4840) ----------

const sameList = (a: readonly string[] | null, b: readonly string[] | null) =>
  a === b || Boolean(a && b && a.length === b.length && a.every((id, index) => id === b[index]));
const threadsStore = sharedValue<readonly string[] | null>(null, sameList);

/**
 * The only comment threads (their first comments' ids) the page's own pane lists, counts and walks: the page was opened
 * on a comment from a conversation, which shows the same ones. Null: every thread of the page. A pane given its own
 * `only` keeps that.
 */
export function setHostCommentThreads(ids: readonly string[] | null): void { threadsStore.set(ids); }
export function useHostCommentThreads(): readonly string[] | null { return threadsStore.use(); }

// ---------- The Comments switch: Focus, Running, Later, All, Done (SPC-2170) ----------

/** The switch's positions, in its order. */
export type CommentThreadView = 'focus' | 'running' | 'later' | 'all' | 'done';
export const COMMENT_THREAD_VIEWS: readonly CommentThreadView[] = Object.freeze(['focus', 'running', 'later', 'all', 'done']);

/**
 * The open comment threads (first comments' ids) the viewer put off with Later, those an agent works on now, and those
 * whose agent ran out of usage on a pinned harness and waits for the reset (`snoozed`, NOT-504). A snoozed thread
 * starts in Later. Moving it back to Focus does not resume the agent.
 */
export interface CommentThreadMarks {
  later: ReadonlySet<string>;
  running: ReadonlySet<string>;
  /** Always set by `setCommentThreadMarks` (`{}` when none); optional for marks a caller builds by hand. */
  snoozed?: Readonly<Record<string, UsageLimitSnooze>>;
}

/** The marks as the host hands them: ids, and the snoozes by first comment id (absent: none snoozed). */
export interface CommentThreadMarksInput {
  later: readonly string[];
  running: readonly string[];
  snoozed?: Readonly<Record<string, UsageLimitSnooze>> | null;
}

const NO_SNOOZES: Readonly<Record<string, UsageLimitSnooze>> = Object.freeze({});
const sameIds = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every(id => b.has(id));
/** Snoozes compare by what they say (each read of the marks is a new object). */
const snoozeSignature = (snoozed: Readonly<Record<string, UsageLimitSnooze>> = NO_SNOOZES) =>
  JSON.stringify(Object.keys(snoozed).sort().map(id => [id, snoozed[id]]));
const marksStore = sharedValue<CommentThreadMarks | null>(null,
  (a, b) => a === b || Boolean(a && b && sameIds(a.later, b.later) && sameIds(a.running, b.running)
    && snoozeSignature(a.snoozed) === snoozeSignature(b.snoozed)));

/**
 * Which threads are put off, which run and which are snoozed, as the server says for the Space on screen; null: not
 * read (none). Only the inbox decides Later. A paused agent never counts as running.
 */
export function setCommentThreadMarks(marks: CommentThreadMarksInput | null): void {
  if (!marks) { marksStore.set(null); return; }
  const snoozed = marks.snoozed && Object.keys(marks.snoozed).length ? Object.freeze({ ...marks.snoozed }) : NO_SNOOZES;
  const later = new Set(marks.later);
  marksStore.set({ later, running: new Set(marks.running.filter(id => !(id in snoozed))), snoozed });
}
export function commentThreadMarks(): CommentThreadMarks | null { return marksStore.get(); }
export function useCommentThreadMarks(): CommentThreadMarks | null { return marksStore.use(); }

/** Puts one comment thread off (`later` true) or brings it back to Focus, for the viewer. */
export type CommentLaterAction = (rootId: string, later: boolean) => void;
const laterStore = sharedValue<CommentLaterAction | null>(null);
/** The host's Later (the card's Later button and H); null: the pane shows none. */
export function setCommentLaterAction(action: CommentLaterAction | null): void { laterStore.set(action); }
export function useCommentLaterAction(): CommentLaterAction | null { return laterStore.use(); }

/**
 * One action on a comment thread snoozed by a usage limit (NOT-504), as `portal_comments` mode `usage_limit_action`
 * takes it: `autoResume` only with `toggle_auto_resume` (the new value). Resolves once the server took it (the host
 * reads the marks again), rejects when it refused.
 */
export type CommentUsageLimitAction = (rootId: string, action: UsageLimitAction, autoResume?: boolean) => Promise<void>;
const usageLimitStore = sharedValue<CommentUsageLimitAction | null>(null);
/** The host's usage-limit actions (the snoozed card's Resume now, Resume at reset, Switch to Auto, Stop); null: none. */
export function setCommentUsageLimitAction(action: CommentUsageLimitAction | null): void { usageLimitStore.set(action); }
export function useCommentUsageLimitAction(): CommentUsageLimitAction | null { return usageLimitStore.use(); }

/**
 * The attribute a host puts on the shadow host of a pane it draws the Comments switch for (in the `views` slot). Only
 * that pane drops its own "For you" toggle and Open, Done and All, and tells the host what it shows.
 */
export const COMMENT_VIEWS_ATTRIBUTE = 'data-comment-views';

/** Whether the host draws the Comments switch for the pane `element` is in. */
export function hostDrawsCommentViews(element: Element | null): boolean {
  return Boolean(commentsShadowHost(element)?.hasAttribute(COMMENT_VIEWS_ATTRIBUTE));
}

/** What the pane in the host panel shows, for the host's switch: the position, each one's number, and how to move. */
export interface CommentPaneView {
  view: CommentThreadView;
  counts: Readonly<Record<'focus' | 'running' | 'later', number>>;
  setView(view: CommentThreadView): void;
}
const paneViewStore = sharedValue<CommentPaneView | null>(null, (a, b) => a === b || Boolean(a && b && a.view === b.view
  && a.setView === b.setView && a.counts.focus === b.counts.focus && a.counts.running === b.counts.running
  && a.counts.later === b.counts.later));
export function publishCommentPaneView(view: CommentPaneView | null): void { paneViewStore.set(view); }
/** A pane that goes away takes back what it published, never what a newer pane published since. */
export function withdrawCommentPaneView(setView: CommentPaneView['setView']): void {
  if (paneViewStore.get()?.setView === setView) paneViewStore.set(null);
}
export function useCommentPaneView(): CommentPaneView | null { return paneViewStore.use(); }
export function commentPaneView(): CommentPaneView | null { return paneViewStore.get(); }

// ---------- Comment boxes ----------

/** Who a comment goes to, as the box's first pill says it. */
export interface HostComposerTo {
  /** "To Deck polish", "To a new Claude thread", "To Velvet Margin Echo". */
  label: string;
  /** An agent outside Notis: the pill adds "outside Notis". */
  outside: boolean;
  outsideLabel: string;
  /** The app or harness that runs it, for its logo. */
  harness: string | null;
  /**
   * Opens the picker under `anchor`; true once something was picked. A string: an agent outside Notis was picked, and
   * the box writes that @ ("@fred-and-the-machine ") at the start of its text (SPC-1546). Absent: the pill only says
   * where it goes.
   */
  pick?: (anchor: HTMLElement) => Promise<boolean | string>;
  pickLabel: string;
  /**
   * Backspace on the pill, like on any text (Flo, 2026-12-06): the comment goes to no thread. Absent: the pill stays.
   */
  remove?: () => void;
  /** The comment goes to no thread: the box shows no To pill (an @ first in the empty box still opens the picker). */
  hidden?: boolean;
}

/** What the pane hands the host for one comment box. Read fresh by the host each time it draws. */
export interface HostComposerProps {
  kind: 'new' | 'reply';
  /** "Add a comment", "Reply to Claude". */
  placeholder: string;
  /** The box's accessible name ("New comment on Slide 2", "Reply to Claude"). */
  label: string;
  to: HostComposerTo | null;
  /** The words a new text comment quotes. */
  quote: string | null;
  /** Where a new comment sits when it quotes nothing ("Point 1 on hero.png", "Whole page"). */
  place: string | null;
  /** The draft kept while the pane was away. */
  initialText: string;
  onText(text: string): void;
  /**
   * The files the box held when it went away (another page and back, a save that failed): the host attaches them
   * again, and says with `onFiles` each time what it holds, so the pane keeps them (`commentDrafts`).
   */
  initialFiles: readonly File[];
  onFiles(files: readonly File[]): void;
  /** Sends the comment; the host's files upload first. True once saved. */
  send(text: string, files: File[], options?: { advance?: boolean }): Promise<boolean>;
  /**
   * The pane takes the comment as it is sent (SPC-1551): the host empties its box right away, never waits for `send`,
   * and puts what comes back with `returned` in front of what the box holds then. Absent: the box keeps the comment
   * and waits for `send`.
   */
  instant?: boolean;
  /** What could not be saved and came back to this box, oldest first; the host adds each `token` once. */
  returned?: readonly CommentReturn[];
  /** Drops a new comment (Escape in an empty box, the cross on a phone); a reply box folds back to its one line. */
  dismiss(): void;
  canWrite: boolean;
  /** Whether files can be attached here. */
  attach: boolean;
  /**
   * The words of a recording (SPC-1570): the box shows a microphone when it is given, and sends what comes back as
   * the comment's words, after any typed before.
   */
  transcribe?: ((audio: Blob) => Promise<string>) | null;
  /** Goes up each time the pane asks for the caret in this box (Other on a question, a key). */
  focusToken: number;
  /**
   * A picked agent outside Notis's @ the box writes ("@fred-and-the-machine ", SPC-1546), each time `token` goes up:
   * the whole text of an empty box, else after the words already written, never twice.
   */
  mention?: { token: number; text: string } | null;
  /** A new comment takes the caret as it opens; a reply box waits for a press. */
  autoFocus: boolean;
  /**
   * Backspace on a new comment's quote or place pill, like on any text (Flo, 2026-12-06): the comment is on the whole
   * page instead. Absent (a comment already on the whole page, a passage comment): the pill stays.
   */
  removePlace?: () => void;
}

export interface HostComposerRequest {
  id: string;
  /** The slotted element the host draws the composer in. */
  box: HTMLElement;
  props(): HostComposerProps;
}

const composers = new Map<string, HostComposerRequest>();
const composerListeners = new Set<() => void>();
let composerList: readonly HostComposerRequest[] = [];
let composerHosts = 0;
let composerSeq = 0;

function emitComposers() {
  composerList = [...composers.values()];
  for (const listener of [...composerListeners]) listener();
}

export function subscribeHostComposers(listener: () => void): () => void {
  composerListeners.add(listener);
  return () => { composerListeners.delete(listener); };
}
/** The boxes the panes ask for now. The same array until one comes, goes or changes what it shows. */
export function listHostComposers(): readonly HostComposerRequest[] { return composerList; }

/** The host says it draws comment boxes, until the returned call-back runs. */
export function registerHostComposerHost(): () => void {
  composerHosts += 1;
  emitComposers();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    composerHosts -= 1;
    emitComposers();
  };
}
export function hostComposerAvailable(): boolean { return composerHosts > 0; }

/**
 * Asks the host for its composer at `marker` (an element of the pane, beside the `<slot>` the box shows in). Returns
 * the slot's name once the box exists, or null when no host draws composers here (the pane then keeps its own text
 * box). `watch` lists what the host draws from `props`: it draws again when one changes, never on each keystroke.
 */
export function useHostComposer(marker: RefObject<HTMLElement | null>, active: boolean, props: HostComposerProps,
  watch: readonly unknown[]): string | null {
  const [name, setName] = useState<string | null>(null);
  const [hosted, setHosted] = useState(hostComposerAvailable);
  const latest = useRef(props);
  latest.current = props;
  // A host that starts drawing after the pane (or stops) is heard.
  useEffect(() => {
    const sync = () => setHosted(hostComposerAvailable());
    sync();
    return subscribeHostComposers(sync);
  }, []);
  useIsoLayoutEffect(() => {
    if (!active || !hosted) { setName(null); return undefined; }
    const host = commentsShadowHost(marker.current);
    if (!host) { setName(null); return undefined; }
    const id = `comment-box-${composerSeq += 1}`;
    const box = host.ownerDocument.createElement('div');
    box.slot = id;
    box.setAttribute('data-comment-box', latest.current.kind);
    host.appendChild(box);
    composers.set(id, { id, box, props: () => latest.current });
    setName(id);
    emitComposers();
    return () => {
      composers.delete(id);
      box.remove();
      emitComposers();
    };
  }, [active, hosted, marker]);
  useEffect(() => { if (name) emitComposers(); }, [name, ...watch]); // eslint-disable-line react-hooks/exhaustive-deps
  return name;
}

// ---------- Host Undo notification (LAY-035, SPC-2910) ----------

/** One undoable action pushed into the host's Undo notification (the same one archiving a thread uses). */
export interface HostUndoToastInput {
  /** The words shown ("“Move it” sends in a moment"). */
  label: string;
  /** The Undo button's word ("Undo", "Annuler"). */
  undoLabel: string;
  /** How long this action stays undoable, in ms. */
  durationMs?: number;
  /** Undoes the action when the viewer presses Undo or Z. */
  undo: () => unknown;
  /** Called once when the hold ends without Undo (its timer ended or the notification was closed by hand). */
  onExpire?: () => void;
}

/** The host's Undo notification queue, registered while the host's Toaster is mounted. */
export interface HostUndoToastBridge {
  /** Shows the action in the host's Undo notification; returns a revoke that removes it without Undo or onExpire. */
  push(input: HostUndoToastInput): () => void;
  /** Undoes every action still within its timer (for Z from a comment pane or review run). */
  undoAll(): Promise<void>;
  /** Whether the host's Undo notification currently holds any undoable action. */
  hasActive(): boolean;
}

const undoToastStack: HostUndoToastBridge[] = [];

/** Registers the host's Undo notification bridge until the returned cleanup runs. */
export function registerHostUndoToast(bridge: HostUndoToastBridge): () => void {
  undoToastStack.push(bridge);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const index = undoToastStack.lastIndexOf(bridge);
    if (index !== -1) undoToastStack.splice(index, 1);
  };
}

/** The active host Undo notification bridge, or null outside a host that registers one. */
export function hostUndoToast(): HostUndoToastBridge | null {
  return undoToastStack.length ? undoToastStack[undoToastStack.length - 1]! : null;
}
