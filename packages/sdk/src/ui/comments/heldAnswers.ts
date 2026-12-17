/**
 * A choice picked in a comment (tap, click, picture option, Enter, or 1–9, on mobile and desktop) is held 5 seconds
 * before it is sent (SPC-4240): an answer once sent wakes the agent and cannot be taken back. While held, the chosen
 * row stays highlighted with no inline banner or layout shift, and the same Undo notification as archiving a thread
 * offers Undo (and Z). Undo cancels before anything is written; letting the 5 seconds finish, dismissing the
 * notification, or hiding/leaving the page sends it once. The hold lives outside the card, so a card that scrolls
 * away, a thread switched or a panel lowered still sends it. While an answer is held, Enter and the number keys are
 * spent on that question and send nothing.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import { COMMENT_CHECK_ANSWERS, type CommentRecord, type CommentThread } from './commentModel';
import { hostUndoToast } from './hostPanel';
import type { CommentController } from './useComments';

export const TOUCH_ANSWER_HOLD_MS = 5000;

export interface HoldAnswerControls {
  /** Drops the held answer without sending anything. */
  undo: () => void;
  /** Commits and sends the held answer immediately (timer ended or notification dismissed). */
  expire: () => void;
}

export interface HoldAnswerOptions {
  /**
   * Registers the Undo notification for this held answer. May return a `revoke` callback that dismisses/removes the
   * notification without invoking `undo` or `expire` (when sent early on page leave, or cancelled externally).
   */
  notify?: (controls: HoldAnswerControls) => (() => void) | void;
}

interface HeldEntry {
  choice: string;
  timer: ReturnType<typeof setTimeout>;
  send(): void;
  revoke: (() => void) | null;
}

const held = new Map<string, HeldEntry>();
const listeners = new Set<() => void>();
const activeThreadLists = new Set<RefObject<readonly CommentThread[]>>();
const changed = () => { for (const listener of listeners) listener(); };

/** Live answer for `key` across every mounted comment pane, even when its card is unmounted (filter switch, fold). */
function latestLiveAnswer(key: string): string {
  for (const listRef of activeThreadLists) {
    for (const thread of listRef.current) {
      if (thread.root.recordKey === key) {
        if (thread.root.answer) return thread.root.answer;
        continue;
      }
      for (const reply of thread.replies) {
        if (reply.recordKey === key && reply.answer) return reply.answer;
      }
    }
  }
  return '';
}

/**
 * Watches a pane's full thread list so an external answer revokes any held pick and its Undo notification even while
 * the card itself is unmounted (e.g. switched filter or folded thread).
 */
export function useSyncHeldAnswers(threads: readonly CommentThread[]): void {
  const threadsRef = useRef<readonly CommentThread[]>(threads);
  threadsRef.current = threads;
  useEffect(() => {
    activeThreadLists.add(threadsRef);
    return () => { activeThreadLists.delete(threadsRef); };
  }, []);
  useEffect(() => {
    if (!held.size) return;
    for (const thread of threads) {
      if (thread.root.answer && held.has(thread.root.recordKey)) undoHeldAnswer(thread.root.recordKey);
      for (const reply of thread.replies) {
        if (reply.answer && held.has(reply.recordKey)) undoHeldAnswer(reply.recordKey);
      }
    }
  }, [threads]);
}

/** Whether the question with this key has an answer held, waiting to be sent. */
export function answerHeld(key: string): boolean {
  return held.has(key);
}

/** Holds `choice` for TOUCH_ANSWER_HOLD_MS, then runs `send`; a question already holding one keeps it. */
export function holdAnswer(key: string, choice: string, send: () => void, options?: HoldAnswerOptions): void {
  if (held.has(key)) return;
  sendHeldAnswersWhenLeft();
  const timer = setTimeout(() => sendHeldAnswer(key), TOUCH_ANSWER_HOLD_MS);
  const entry: HeldEntry = { choice, timer, send, revoke: null };
  held.set(key, entry);
  if (options?.notify) {
    const revoke = options.notify({
      undo: () => { undoHeldAnswer(key); },
      expire: () => { sendHeldAnswer(key); },
    });
    if (typeof revoke === 'function') {
      if (held.get(key) === entry) entry.revoke = revoke;
      else revoke();
    }
  }
  changed();
}

function sendHeldAnswer(key: string): void {
  const answer = held.get(key);
  if (!answer) return;
  clearTimeout(answer.timer);
  held.delete(key);
  answer.revoke?.();
  changed();
  answer.send();
}

/** Undo (or external answer arrived): the held answer is dropped, its notification removed, and nothing is written. */
export function undoHeldAnswer(key: string): boolean {
  const answer = held.get(key);
  if (!answer) return false;
  clearTimeout(answer.timer);
  held.delete(key);
  answer.revoke?.();
  changed();
  return true;
}

/** Sends every held answer now: the page is going away (also for tests). */
export function sendHeldAnswers(): void {
  for (const key of [...held.keys()]) sendHeldAnswer(key);
}

/** Drops every held answer without sending (test cleanup). */
export function clearHeldAnswers(): void {
  for (const key of [...held.keys()]) undoHeldAnswer(key);
}

// A page that is hidden or left sends what it holds. Listened for from the first held answer, never at import: importing
// the SDK on the server or under a page without these events (a test's stand-in document) must do nothing.
const listenedWindows = new WeakSet<object>();
const listenedDocuments = new WeakSet<object>();
function sendHeldAnswersWhenLeft(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof window.addEventListener === 'function' && !listenedWindows.has(window)) {
    listenedWindows.add(window);
    window.addEventListener('pagehide', sendHeldAnswers);
  }
  if (typeof document.addEventListener === 'function' && !listenedDocuments.has(document)) {
    listenedDocuments.add(document);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sendHeldAnswers(); });
  }
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** The choice held for this question, or null. */
export function useHeldAnswer(key: string): string | null {
  const read = useCallback(() => held.get(key)?.choice ?? null, [key]);
  return useSyncExternalStore(subscribe, read, () => null);
}

function heldAnswerLabel(controller: CommentController, answer: string): string {
  if (answer === COMMENT_CHECK_ANSWERS[0]) return controller.say('looksGood');
  if (answer === COMMENT_CHECK_ANSWERS[1]) return controller.say('undo');
  return answer;
}

/**
 * Shared 5-second Undo hold for any choice/check comment answer pick (click, tap, picture option, Enter, or 1–9).
 * Uses Portal's shared Undo notification (`hostUndoToast`) when hosted, falling back to `controller.toaster` outside.
 */
export function holdCommentAnswer(input: {
  controller: CommentController;
  comment: CommentRecord;
  choice: string;
  latestAnswer?: () => string;
  send: (choice: string) => void;
}): boolean {
  const { controller, comment, choice, latestAnswer, send } = input;
  if (!controller.canWrite) return false;
  if (controller.actions.answering(comment.recordKey) || answerHeld(comment.recordKey)) return false;
  const label = controller.say('answerSending', {
    answer: heldAnswerLabel(controller, choice).replace(/[\s.,;:!?…]+$/, ''),
  });
  const undoLabel = controller.say('undoAnswer');
  holdAnswer(
    comment.recordKey,
    choice,
    () => { if (!latestAnswer?.() && !latestLiveAnswer(comment.recordKey)) send(choice); },
    {
      notify: ({ undo, expire }) => {
        const host = hostUndoToast();
        if (host) {
          return host.push({
            label,
            undoLabel,
            durationMs: TOUCH_ANSWER_HOLD_MS,
            undo,
            onExpire: expire,
          });
        }
        return controller.toaster.notify(label, {
          durationMs: TOUCH_ANSWER_HOLD_MS,
          undo,
          onExpire: expire,
        });
      },
    },
  );
  return true;
}
