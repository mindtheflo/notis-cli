/**
 * Swipe actions on a list row, as iOS lists have them (Flo, 2026-12-08: "Should feel like a modern purely native app").
 *
 * On a touch screen a swipe left on a row slides it aside and shows its trailing buttons from the right edge. Letting
 * go past half their width leaves them open; a tap on one runs it, a tap anywhere else or a scroll closes them. A long
 * swipe (past 60% of the row) runs the last button at once, the way Mail deletes. Only a swipe left belongs to the row:
 * a swipe right stays the page's own swipe back (`PhoneSwipeBack` in the Portal), and an open row slides back with it.
 *
 * One row is open at a time. The gesture is read from one set of listeners on the list's scroll box (touchmove must be
 * non-passive to keep the page from scrolling once the row has the move), so rows need no listener of their own.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ROW_ID_ATTRIBUTE } from './useListKeys';

/** Width of one revealed button (iOS draws them about 74pt wide). */
export const SWIPE_BUTTON_PX = 76;
/** Movement before the gesture picks an axis, and how much more sideways than down it must be. */
const AXIS_SLOP_PX = 10;
const AXIS_RATIO = 1.3;
/** A flick this fast (px per ms over the last 100 ms) opens or closes whatever the distance. */
const FLICK_SPEED = 0.5;
/** Past this share of the row, letting go runs the last button. */
const FULL_SWIPE_SHARE = 0.6;
/** Rubber band past the full swipe. */
const OVERDRAG = 0.35;

export interface RowSwipeState {
  /** The row being moved or held open. */
  id: string | null;
  /** How far the row is pulled left, in px (0 when closed, positive). */
  offset: number;
  dragging: boolean;
  /** The finger is past the full swipe: letting go runs the last button. */
  full: boolean;
  /** Width of the buttons under the row: follows the finger, and keeps its last size while the row slides back. */
  width: number;
}

const CLOSED: RowSwipeState = { id: null, offset: 0, dragging: false, full: false, width: 0 };

export interface UseRowSwipeOptions {
  /** The list's scroll box, as an element (state, not a ref): it can mount after the first render. */
  box: HTMLElement | null;
  /** How many buttons the row shows (0: the row does not swipe). */
  buttonsFor: (id: string) => number;
  /** The last button runs on a long swipe. */
  onFullSwipe: (id: string) => void;
  enabled: boolean;
}

export function rowHaptic(): void {
  try {
    (window as Window & { notisNative?: { haptics?: { impact?: (style?: string) => unknown } } })
      .notisNative?.haptics?.impact?.('light');
  } catch { /* haptics are best effort */ }
}

function rowOf(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
  let node = target as HTMLElement | null;
  while (node && node !== root) {
    if (node.nodeType === 1 && node.hasAttribute(ROW_ID_ATTRIBUTE)) return node;
    node = node.parentElement;
  }
  return null;
}

/** Fields keep their own horizontal touches (caret, text selection, sliders). Buttons and links in the row do not:
 *  a swipe that starts on one still moves the row, and the click it would end in is swallowed. */
const OWN_TOUCH_SELECTOR = 'input, textarea, select, [role="slider"], [contenteditable]:not([contenteditable="false"]), [data-no-swipe]';

/** Whether the touch began on something that keeps its own touches. */
function startsOnControl(target: EventTarget | null, row: HTMLElement): boolean {
  let node = target as HTMLElement | null;
  while (node && node !== row) {
    if (node.nodeType === 1 && node.matches(OWN_TOUCH_SELECTOR)) return true;
    node = node.parentElement;
  }
  return false;
}

/** Any touch-capable device (phone, touch-only iPad, or iPad with Magic Keyboard/trackpad): where touch row swipes and hold menus belong. */
export const PHONE_TOUCH_QUERY = '(any-pointer: coarse)';
/** Coarse primary pointer (no fine trackpad/mouse primary pointer): hides hover-only row dots. */
export const COARSE_PRIMARY_QUERY = '(pointer: coarse)';
const matchMediaQuery = (query: string) => (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia(query) : null);
function useMediaQueryMatch(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = matchMediaQuery(query);
      if (!mql) return () => {};
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => matchMediaQuery(query)?.matches ?? false,
    () => false,
  );
}
export function usePhoneTouch(): boolean {
  return useMediaQueryMatch(PHONE_TOUCH_QUERY);
}
export function useCoarsePrimaryPointer(): boolean {
  return useMediaQueryMatch(COARSE_PRIMARY_QUERY);
}

export function useRowSwipe({ box, buttonsFor, onFullSwipe, enabled }: UseRowSwipeOptions) {
  const [state, setState] = useState<RowSwipeState>(CLOSED);
  const stateRef = useRef(state);
  stateRef.current = state;
  const latest = useRef({ buttonsFor, onFullSwipe });
  latest.current = { buttonsFor, onFullSwipe };
  /** A press that moved the row presses nothing. */
  const swallowClick = useRef(false);

  // A closing row keeps its id while it slides back, so its buttons stay under it until it covers them.
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Slides the row back. `from` names it when the caller knows better than the last render (a fast release). */
  const close = useCallback((from?: { id: string; width: number }) => {
    const current = stateRef.current;
    const id = from?.id ?? current.id;
    if (id === null || (!from && current.offset === 0 && !current.dragging)) return;
    if (settleTimer.current) clearTimeout(settleTimer.current);
    const next = { id, offset: 0, dragging: false, full: false, width: from?.width ?? current.width };
    stateRef.current = next;
    setState(next);
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      if (stateRef.current.offset === 0 && !stateRef.current.dragging) setState(CLOSED);
    }, 320);
  }, []);
  const closeRef = useRef(close);
  closeRef.current = close;
  /** Drops the gesture under way (a press and hold opened the row's menu instead). */
  const cancelRef = useRef<() => void>(() => {});
  const cancel = useCallback(() => { cancelRef.current(); }, []);
  useEffect(() => () => { if (settleTimer.current) clearTimeout(settleTimer.current); }, []);

  useEffect(() => {
    if (!enabled || !box) return undefined;
    let gesture: {
      id: string; row: HTMLElement; x: number; y: number; base: number; locked: boolean; width: number; buttons: number;
      samples: Array<{ x: number; t: number }>; wasFull: boolean;
      /** Where the finger last put the row: touchend can arrive before React drew that move. */
      offset: number;
    } | null = null;

    const start = (event: TouchEvent) => {
      swallowClick.current = false;
      if (event.touches.length !== 1) { gesture = null; return; }
      const row = rowOf(event.target, box);
      const open = stateRef.current;
      const id = row?.getAttribute(ROW_ID_ATTRIBUTE) ?? null;
      // A touch on another row (or outside the rows) while one is open only closes it.
      if (open.id !== null && open.offset > 0 && open.id !== id) {
        closeRef.current();
        swallowClick.current = true;
        gesture = null;
        return;
      }
      if (!row || !id) { gesture = null; return; }
      const buttons = latest.current.buttonsFor(id);
      if (!buttons) { gesture = null; return; }
      const onButton = (event.target as HTMLElement | null)?.closest?.('[data-swipe-button]');
      if (onButton) { gesture = null; return; }
      if (open.id === null && startsOnControl(event.target, row)) { gesture = null; return; }
      // A tap on the open row itself closes it instead of opening the item.
      if (open.id === id && open.offset > 0) swallowClick.current = true;
      const touch = event.touches[0];
      gesture = {
        id, row, x: touch.clientX, y: touch.clientY, base: open.id === id ? open.offset : 0, locked: false,
        width: row.getBoundingClientRect().width || box.clientWidth, buttons,
        samples: [{ x: touch.clientX, t: performance.now() }], wasFull: false, offset: open.id === id ? open.offset : 0,
      };
    };

    const move = (event: TouchEvent) => {
      const g = gesture;
      if (!g || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = touch.clientX - g.x;
      const dy = touch.clientY - g.y;
      if (!g.locked) {
        if (event.defaultPrevented) { gesture = null; return; }
        if (Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_SLOP_PX) return;
        // Down wins, or a swipe right on a closed row: that is the page's (scroll, swipe back).
        if (Math.abs(dx) < Math.abs(dy) * AXIS_RATIO || (dx > 0 && g.base === 0)) {
          gesture = null;
          if (stateRef.current.offset > 0 && Math.abs(dy) > Math.abs(dx)) closeRef.current();
          return;
        }
        g.locked = true;
        swallowClick.current = true;
      }
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
      g.samples.push({ x: touch.clientX, t: performance.now() });
      if (g.samples.length > 8) g.samples.shift();
      const reveal = g.buttons * SWIPE_BUTTON_PX;
      const fullAt = Math.max(reveal + 40, g.width * FULL_SWIPE_SHARE);
      let offset = Math.max(0, g.base - dx);
      if (offset > fullAt) offset = fullAt + (offset - fullAt) * OVERDRAG;
      const full = offset >= fullAt;
      if (full !== g.wasFull) { g.wasFull = full; rowHaptic(); }
      g.offset = offset;
      setState({ id: g.id, offset, dragging: true, full, width: offset });
    };

    const end = () => {
      const g = gesture;
      gesture = null;
      if (!g) return;
      if (!g.locked) {
        if (g.base > 0) closeRef.current({ id: g.id, width: g.base });
        return;
      }
      const reveal = g.buttons * SWIPE_BUTTON_PX;
      const recent = g.samples.filter((sample) => performance.now() - sample.t < 100);
      const first = recent[0] ?? g.samples[0];
      const last = g.samples[g.samples.length - 1];
      // Speed only counts over a real stretch of time (synthetic moves land in the same millisecond).
      const speed = last.t - first.t >= 16 ? (first.x - last.x) / (last.t - first.t) : 0;
      if (g.wasFull) {
        setState({ id: g.id, offset: g.width, dragging: false, full: true, width: g.width });
        latest.current.onFullSwipe(g.id);
        return;
      }
      const opens = speed > FLICK_SPEED || (speed > -FLICK_SPEED && g.offset > reveal / 2);
      if (opens) setState({ id: g.id, offset: reveal, dragging: false, full: false, width: reveal });
      else closeRef.current({ id: g.id, width: Math.max(g.offset, 1) });
    };
    cancelRef.current = () => {
      const g = gesture;
      gesture = null;
      if (g && (g.locked || g.base > 0)) closeRef.current({ id: g.id, width: g.locked ? Math.max(g.offset, 1) : g.base });
    };

    // A scroll of the list puts an open row back.
    const scroll = () => { if (!gesture && stateRef.current.offset > 0) closeRef.current(); };
    // The press that ended a swipe, or that only closed an open row, does not open a row.
    const click = (event: MouseEvent) => {
      if (!swallowClick.current) return;
      swallowClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    };
    box.addEventListener('touchstart', start, { passive: true });
    box.addEventListener('touchmove', move, { passive: false });
    box.addEventListener('touchend', end);
    box.addEventListener('touchcancel', end);
    box.addEventListener('scroll', scroll, { passive: true });
    box.addEventListener('click', click, true);
    return () => {
      cancelRef.current = () => {};
      box.removeEventListener('touchstart', start);
      box.removeEventListener('touchmove', move);
      box.removeEventListener('touchend', end);
      box.removeEventListener('touchcancel', end);
      box.removeEventListener('scroll', scroll);
      box.removeEventListener('click', click, true);
    };
  }, [enabled, box]);

  // A row held open closes when the page is tapped outside the list.
  useEffect(() => {
    if (state.id === null || state.dragging || state.offset === 0) return undefined;
    const outside = (event: PointerEvent) => {
      if (box && event.composedPath().includes(box)) return;
      closeRef.current();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [box, state.dragging, state.id, state.offset]);

  return { state, close: useCallback(() => close(), [close]), cancel };
}
