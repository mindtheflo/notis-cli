/**
 * A choice picked on a touch screen is held a moment before it is sent (SPC-2910): a tap is easy to land on the wrong
 * row, and an answer once sent wakes the agent and cannot be taken back. The row shows as chosen with Undo under it;
 * Undo cancels before anything is written. The hold lives outside the card, so a card that scrolls away, a thread
 * switched or a panel lowered still sends it; a page that is hidden or left sends what it holds at once. While an
 * answer is held, the keys that answer (Enter, the numbers) are spent on that question and send nothing.
 */
import { useCallback, useSyncExternalStore } from 'react';

export const TOUCH_ANSWER_HOLD_MS = 5000;
const held = new Map<string, { choice: string; timer: ReturnType<typeof setTimeout>; send(): void }>();
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };

/** Whether the question with this key has an answer held, waiting to be sent. */
export function answerHeld(key: string): boolean {
  return held.has(key);
}

/** Holds `choice` for TOUCH_ANSWER_HOLD_MS, then runs `send`; a question already holding one keeps it. */
export function holdAnswer(key: string, choice: string, send: () => void): void {
  if (held.has(key)) return;
  sendHeldAnswersWhenLeft();
  const timer = setTimeout(() => sendHeldAnswer(key), TOUCH_ANSWER_HOLD_MS);
  held.set(key, { choice, timer, send });
  changed();
}

function sendHeldAnswer(key: string): void {
  const answer = held.get(key);
  if (!answer) return;
  clearTimeout(answer.timer);
  held.delete(key);
  changed();
  answer.send();
}

/** Undo: the held answer is dropped and nothing is written. */
export function undoHeldAnswer(key: string): boolean {
  const answer = held.get(key);
  if (!answer) return false;
  clearTimeout(answer.timer);
  held.delete(key);
  changed();
  return true;
}

/** Sends every held answer now: the page is going away (also for tests). */
export function sendHeldAnswers(): void {
  for (const key of [...held.keys()]) sendHeldAnswer(key);
}

// A page that is hidden or left sends what it holds. Listened for from the first held answer, never at import: importing
// the SDK on the server or under a page without these events (a test's stand-in document) must do nothing.
let listeningForLeave = false;
function sendHeldAnswersWhenLeft(): void {
  if (listeningForLeave || typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof window.addEventListener !== 'function' || typeof document.addEventListener !== 'function') return;
  listeningForLeave = true;
  window.addEventListener('pagehide', sendHeldAnswers);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sendHeldAnswers(); });
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** The choice held for this question, or null. */
export function useHeldAnswer(key: string): string | null {
  const read = useCallback(() => held.get(key)?.choice ?? null, [key]);
  return useSyncExternalStore(subscribe, read, () => null);
}

/** A finger, not a mouse: the hold is for touch screens only, never a narrow window on a computer. */
export function coarsePointer(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.matchMedia?.('(pointer: coarse)').matches === true;
  } catch {
    return false;
  }
}
