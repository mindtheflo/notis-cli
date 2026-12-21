/**
 * `useToast` (toolkit spec 2.7): the toast a page shows after something it did, the same toast the actions show.
 * One at a time: a new one replaces the one on screen. It stays ACTION_TOAST_MS; an Undo that is running keeps it,
 * busy, until the Undo ends. Draw it with `<ActionToast toast={toaster.toast} onUndo={toaster.undo}
 * onDismiss={toaster.dismiss} />`. `useActions` and ListReader use it, so a ListReader page reaches it through its
 * controller or ReaderCtx.notify.
 *
 * Undoable actions add up (LAY-035): each keeps its own timer from the moment it was shown, never extended by a later
 * one, and the one toast counts those still within their timer (`undoCount`). Undo, or Z, undoes all of them, newest
 * first; the toast leaves with the last one whose timer ends. A toast without Undo replaces them, as before.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { actionErrorReason, toWords, type UndoFn, type Words } from '../../words';
import { ACTION_TOAST_MS, ACTION_WORDS } from './actionWords';

export interface ActionToastState {
  id: number;
  words: Words;
  /** A muted second line: why it failed, or a note on what happened. */
  reason: Words | null;
  tone: 'default' | 'danger';
  /** Present when the toast offers Undo: the button shows and Z undoes. */
  undo: UndoFn | null;
  /** The Undo is running: its button says so, and a second press does nothing. */
  undoing: boolean;
  /** How many actions Undo would undo, each still within its own timer (1 when absent). */
  undoCount?: number;
}

export interface ToastOptions {
  /** `danger` for a failure. */
  tone?: 'default' | 'danger';
  /** Offers Undo (the button, and Z). An UndoFn that throws shows "Could not undo that." with an ActionError's reason. */
  undo?: UndoFn | null;
  /** Called once when an undoable toast leaves without Undo (its timer ended, dismissed, or replaced). */
  onExpire?: () => void;
  /** A muted second line under the words. */
  reason?: Words | string | null;
  /** How long it stays, in ms (default ACTION_TOAST_MS); Dismiss still hides it sooner. */
  durationMs?: number;
}

export interface UseToastOptions {
  /** An Undo threw or rejected (the toast already says so). */
  onError?: (error: unknown) => void;
}

export interface ToastController {
  toast: ActionToastState | null;
  /** Shows `words`, replacing the toast on screen. Returns a revoke callback that removes this toast without Undo or onExpire. */
  notify(words: Words | string, options?: ToastOptions): () => void;
  /**
   * Undoes every action still within its timer, newest first. The toast stays, busy, until they end, then says whether
   * they all worked.
   */
  undo(): Promise<void>;
  /** Hides the toast (not while its Undo runs: the outcome still shows). When `expectedId` is given, ignores stale calls for a replaced toast. */
  dismiss(expectedId?: number): void;
}

type ToastInput = Omit<ActionToastState, 'id' | 'undoing'> & { durationMs?: number; onExpire?: () => void };

/** One undoable action still within its timer. */
interface PendingUndo {
  undo: UndoFn;
  onExpire?: () => void;
  words: Words;
  reason: Words | null;
  tone: ActionToastState['tone'];
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  settled: boolean;
}

const toastMs = (durationMs: number | undefined) =>
  durationMs != null && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : ACTION_TOAST_MS;

const runExpire = (entry: PendingUndo) => {
  if (!entry.onExpire) return;
  try { entry.onExpire(); } catch (error) { console.error('[useToast] onExpire failed', error); }
};

export function useToast(options: UseToastOptions = {}): ToastController {
  const [toast, setToast] = useState<ActionToastState | null>(null);
  // The toast on screen, read by undo so a second press in the same tick sees the first one running.
  const current = useRef<ActionToastState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The undoable actions the toast holds, oldest first, each on its own timer.
  const pending = useRef<PendingUndo[]>([]);
  const seq = useRef(0);
  // False once unmounted: an Undo that ends afterwards shows nothing (and starts no timer).
  const mounted = useRef(true);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const clearPending = (expire = false) => {
    const entries = pending.current;
    pending.current = [];
    for (const entry of entries) {
      entry.settled = true;
      clearTimeout(entry.timer);
    }
    if (expire) {
      for (const entry of entries) runExpire(entry);
    }
  };
  const set = (next: ActionToastState | null) => {
    current.current = next;
    setToast(next);
  };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearTimer(); clearPending(false); };
  }, []);

  /** Draws the undoable actions left: the newest one's words, the count, or nothing once none is left. */
  const showPending = (id: number) => {
    const left = pending.current;
    const latest = left[left.length - 1];
    if (!latest) { set(null); return; }
    set({ id, words: latest.words, reason: latest.reason, tone: latest.tone, undo: latest.undo, undoing: false, undoCount: left.length });
  };

  const show = useCallback(({ durationMs, onExpire, ...next }: ToastInput): () => void => {
    clearTimer();
    const id = ++seq.current;
    if (!next.undo) {
      // A toast without Undo replaces the undoable ones: they can no longer be undone from here.
      clearPending(true);
      const state: ActionToastState = { ...next, undoing: false, id };
      set(state);
      timer.current = setTimeout(() => {
        timer.current = null;
        if (current.current?.id === state.id && !current.current.undoing) set(null);
      }, toastMs(durationMs));
      return () => {
        if (current.current?.id === state.id && !current.current.undoing) {
          clearTimer();
          set(null);
        }
      };
    }
    // A toast that is not one of the undoable ones (an error, "Undone.") leaves them behind.
    if (current.current && !current.current.undo) clearPending(true);
    // Drop actions whose timer ended but has not run yet, so the count never includes them.
    const at = Date.now();
    const expired: PendingUndo[] = [];
    pending.current = pending.current.filter((item) => {
      if (item.expiresAt > at) return true;
      item.settled = true;
      clearTimeout(item.timer);
      expired.push(item);
      return false;
    });
    for (const item of expired) runExpire(item);
    const ms = toastMs(durationMs);
    const entry: PendingUndo = {
      undo: next.undo, onExpire, words: next.words, reason: next.reason, tone: next.tone, expiresAt: Date.now() + ms,
      settled: false,
      timer: setTimeout(() => {
        if (entry.settled) return;
        entry.settled = true;
        // Its own timer ended: it leaves; the others keep theirs.
        pending.current = pending.current.filter((item) => item !== entry);
        const shown = current.current;
        if (shown?.undo && !shown.undoing) showPending(shown.id);
        runExpire(entry);
      }, ms),
    };
    pending.current = [...pending.current, entry];
    showPending(id);
    return () => {
      if (entry.settled) return;
      entry.settled = true;
      clearTimeout(entry.timer);
      pending.current = pending.current.filter((item) => item !== entry);
      const shown = current.current;
      if (shown?.undo && !shown.undoing) showPending(shown.id);
    };
  }, []);

  const notify = useCallback((words: Words | string, notifyOptions: ToastOptions = {}): () => void => {
    return show({
      words: toWords(words),
      reason: notifyOptions.reason ? toWords(notifyOptions.reason) : null,
      tone: notifyOptions.tone ?? 'default',
      undo: notifyOptions.undo ?? null,
      onExpire: notifyOptions.onExpire,
      durationMs: notifyOptions.durationMs,
    });
  }, [show]);

  const dismiss = useCallback((expectedId?: number) => {
    const shown = current.current;
    if (!shown || shown.undoing) return;
    if (typeof expectedId === 'number' && shown.id !== expectedId) return;
    clearTimer();
    clearPending(true);
    set(null);
  }, []);

  const undo = useCallback(async () => {
    const shown = current.current;
    if (!shown?.undo || shown.undoing) return;
    clearTimer();
    // Only actions still within their timer, even when a timer that just ended has not run yet.
    const at = Date.now();
    const expired = pending.current.filter((entry) => entry.expiresAt <= at);
    const batch = pending.current.filter((entry) => entry.expiresAt > at);
    clearPending(false);
    for (const entry of expired) runExpire(entry);
    if (!batch.length) { set(null); return; }
    set({ ...shown, undoing: true, undoCount: batch.length });
    let failure: { error: unknown } | null = null;
    for (const entry of [...batch].reverse()) {
      try {
        await entry.undo();
      } catch (error) {
        failure ??= { error };
        optionsRef.current.onError?.(error);
      }
    }
    if (!mounted.current) return;
    // A toast shown while the Undo ran (a new undoable action, another Undo) keeps its place, a failure included: the
    // caller still heard of it through onError.
    if (current.current && current.current.id !== shown.id) return;
    if (failure) {
      const reason = actionErrorReason(failure.error);
      show({ words: ACTION_WORDS.undoFailed, reason: reason ? toWords(reason) : null, tone: 'danger', undo: null });
    } else {
      show({ words: ACTION_WORDS.undone, reason: null, tone: 'default', undo: null });
    }
  }, [show]);

  return useMemo(() => ({ toast, notify, undo, dismiss }), [toast, notify, undo, dismiss]);
}
