/**
 * The two states of a text box (docs/portal-design-system.md, "Two states of a text box"), for every box a person
 * writes a message or a comment in: the Portal's chat box, quick box and comment box (through its
 * `composerTwoState.ts`) and the comment pane's own fields, where the host draws none.
 *
 * - At rest (empty, no focus; on a phone, the keyboard closed): one line, the placeholder. A box that holds a draft
 *   stays open, on a phone as on a computer.
 * - Open (the focus is in the box): the text takes the full width on top and the buttons a line of their own under it.
 *
 * This file holds what every box shares, so they open and fold the same way: when a box is open
 * ({@link textBoxOpen}), how long a blur waits before it folds ({@link TEXT_BOX_FOLD_DELAY_MS}), how its height moves
 * between the two states ({@link useHeightFollowsState}) and the hook that ties them to an element
 * ({@link useTextBoxTwoState}). The element gets `data-composer-state="rest" | "open"`; each stylesheet draws the two
 * states from that attribute (`globals.css` in the Portal, `toolkit.css` in a comment pane's shadow root).
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { deepActiveElement } from './swipeDownToDismiss';

const LG_QUERY = '(min-width: 1024px)';
/** How long a blur waits before the box folds: a press on one of its own menus or buttons is no blur. */
export const TEXT_BOX_FOLD_DELAY_MS = 160;
/** How long the box takes to change height between its two states. */
export const TEXT_BOX_STATE_MS = 200;
/**
 * Sent by a box's surface (it bubbles) as it starts to shrink, before that frame paints. `detail.by`: how many pixels.
 * Reading the box's new height laid the page out with the short box for a moment, and a list above it that stood at its
 * end was pulled back by as much; the box then takes its old height again for the move. The list puts itself back here.
 */
export const TEXT_BOX_SHRINKS_EVENT = 'notis-text-box-shrinks';
/** Something of a box drawn outside it (the thread picker, a menu, the @ list): the focus there keeps the box open. */
export const TEXT_BOX_OUTSIDE_PARTS = '[data-notis-thread-picker], [role="menu"], [data-mention-dropdown]';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** True from 1024px up (a computer's layout); true before the first effect, as the server draws it. */
export function useWideScreen(): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const query = window.matchMedia?.(LG_QUERY);
    if (!query) return undefined;
    const sync = () => setWide(query.matches);
    sync();
    query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, []);
  return wide;
}

/**
 * Whether a box is open: it has the focus, is busy (recording, sending) or holds a draft. A box with words or files in
 * it never folds, on a phone as on a computer (Flo, 2026-12-04: "When there is a text in a reply field (chat or
 * comment) don't collapse the field when it's not selected (mobile and desktop)"); only an empty box rests on one line.
 */
export function textBoxOpen(input: { focused: boolean; busy: boolean; hasDraft: boolean }): boolean {
  return input.focused || input.busy || input.hasDraft;
}

/**
 * The box's surface changes height over TEXT_BOX_STATE_MS whenever its height changes: between its two states, and
 * when what it holds grows or shrinks (a pill, a file, a new line, the recorder). Nothing moves for reduced motion, or
 * where the browser cannot animate. A change that lands while it moves starts from the height on screen, never from
 * the end of the move before, so the box never jumps. The surface is the holder's first element, or what `surfaceOf`
 * picks in it. Whatever the box draws as it changes state (its pills) goes in during layout, before this hook's effect
 * reads the height, so the move ends on the right height.
 */
export function useHeightFollowsState(holder: RefObject<HTMLElement | null>, state: string | null,
  surfaceOf?: (holder: HTMLElement) => HTMLElement | null): void {
  const last = useRef<{ state: string | null; height: number; surface?: HTMLElement } | null>(null);
  const partHeightsRef = useRef<WeakMap<Element, number>>(new WeakMap());
  const detachedByCleanupRef = useRef(false);
  const moving = useRef<{ animation: Animation; to: number; endsAt: number } | null>(null);
  const observed = useRef<{
    surface: HTMLElement;
    parts: Element[];
    onLayout(stateChanged: boolean): void;
    stop(): void;
  } | null>(null);
  const stateNow = useRef(state);
  stateNow.current = state;
  const pick = useRef(surfaceOf);
  pick.current = surfaceOf;
  const surfaceNow = useCallback((): HTMLElement | null => {
    const element = holder.current;
    if (!element) return null;
    return pick.current ? pick.current(element) : element.firstElementChild as HTMLElement | null;
  }, [holder]);
  // Moves the surface to the height its layout takes now, from the height it shows. `animate` false: only remembers.
  const follow = useCallback((surface: HTMLElement, animate: boolean) => {
    const shown = surface.getBoundingClientRect().height;
    const before = moving.current;
    const view = surface.ownerDocument.defaultView;
    const now = () => view?.performance?.now?.() ?? Date.now();
    let left = TEXT_BOX_STATE_MS;
    if (before) {
      left = Math.max(0, before.endsAt - now());
      moving.current = null;
      before.animation.cancel();
    }
    const height = before ? surface.getBoundingClientRect().height : shown;
    const from = before ? shown : last.current?.height;
    // Focus precedes the keyboard event. The toolbar is already on its second row,
    // so clipping the new layout to the resting height hides every action for a frame.
    const openingDock = last.current?.state === 'rest' && stateNow.current === 'open'
      && surface.closest('[data-composer-dock]') && surface.contains(deepActiveElement(surface.ownerDocument))
      && !view?.matchMedia?.(LG_QUERY).matches;
    last.current = { state: stateNow.current, height, surface };
    if (openingDock) return;
    if (surface.ownerDocument.documentElement.hasAttribute('data-keyboard-riding')) return;
    if (!animate || from === undefined || Math.abs(from - height) < 1) return;
    if (typeof surface.animate !== 'function' || view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    // The same end as the move it replaces keeps that move's time left; a new end takes the whole time.
    const duration = before && Math.abs(before.to - height) < 1 ? left : TEXT_BOX_STATE_MS;
    if (duration < 16) return;
    const animation = surface.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${height}px`, overflow: 'hidden' }],
      { duration, easing: 'ease-out' });
    moving.current = { animation, to: height, endsAt: now() + duration };
    // A native announcement can arrive after focus already started opening the box.
    const stopForKeyboard = () => {
      if (moving.current?.animation === animation) animation.cancel();
    };
    surface.ownerDocument.addEventListener('notis-keyboard-ride', stopForKeyboard, { once: true });
    const done = () => {
      surface.ownerDocument.removeEventListener('notis-keyboard-ride', stopForKeyboard);
      if (moving.current?.animation === animation) moving.current = null;
    };
    animation.onfinish = done;
    animation.oncancel = done;
    if (view && from > height) {
      surface.dispatchEvent(new view.CustomEvent(TEXT_BOX_SHRINKS_EVENT, { bubbles: true, detail: { by: from - height } }));
    }
  }, []);
  useIsoLayoutEffect(() => {
    // One state only (the Desktop overlay, a computer's quick box): nothing is read from the page.
    const surface = state ? surfaceNow() : null;
    if (!surface) {
      detachedByCleanupRef.current = false;
      last.current = null;
      observed.current?.stop();
      observed.current = null;
      moving.current?.animation.cancel();
      moving.current = null;
      return;
    }
    const before = last.current;
    // Measure state changes before paint, once the new layout (including any lead pills) is in place.
    const stateChanged = before?.state !== state;
    if (stateChanged) follow(surface, Boolean(before));
    // What the surface holds is watched, not the surface: the surface's own height is the one that moves. Where no
    // observer exists, each render remembers the height, so the next change of state starts from the right one.
    if (typeof ResizeObserver === 'undefined') {
      detachedByCleanupRef.current = false;
      if (before && before.state === state && !moving.current) follow(surface, false);
      return;
    }
    const parts = Array.from(surface.children);
    const watched = observed.current;
    if (watched?.surface === surface && watched.parts.length === parts.length
      && watched.parts.every((part, index) => part === parts[index])) {
      detachedByCleanupRef.current = false;
      watched.onLayout(stateChanged);
      return;
    }
    // On a pure React <Activity> reveal (same DOM surface, same state, detached only by effect cleanup),
    // avoid forcing synchronous getBoundingClientRect() layout reads before paint; ResizeObserver will
    // deliver the part sizes after layout settles and animate only if a part actually changed.
    const revealingSameSurface = detachedByCleanupRef.current && !stateChanged && before?.surface === surface;
    detachedByCleanupRef.current = false;
    watched?.stop();
    if (!stateChanged && !revealingSameSurface) follow(surface, true);
    // Only a part's height counts: a part only wider or narrower (the padding moving between the two states) leaves
    // the move alone, so it is never restarted frame after frame.
    const heights = revealingSameSurface ? partHeightsRef.current : new WeakMap<Element, number>();
    partHeightsRef.current = heights;
    const rememberPart = (part: Element, height: number) => {
      const previous = heights.get(part);
      heights.set(part, height);
      return previous === undefined || Math.abs(previous - height) >= 1;
    };
    const rememberParts = () => {
      let changed = false;
      for (const part of parts) if (rememberPart(part, part.getBoundingClientRect().height)) changed = true;
      return changed;
    };
    if (!revealingSameSurface) rememberParts();
    let pending: number | null = null;
    // A frame requested from ResizeObserver is too late to hide the new natural height.
    // Read edits in the layout effect, or in a mutation microtask for contenteditable edits
    // that don't render the owner. Retarget a move only when a part actually resized.
    const contentChanged = () => {
      if (surfaceNow() !== surface || !stateNow.current || !last.current) return;
      if (!rememberParts() && moving.current) return;
      if (pending !== null) cancelAnimationFrame(pending);
      pending = null;
      follow(surface, true);
    };
    const Mutation = surface.ownerDocument.defaultView?.MutationObserver;
    const edits = Mutation && new Mutation(contentChanged);
    const observeEdits = () => {
      edits?.observe(surface, { subtree: true, childList: true, characterData: true, attributeFilter: ['class', 'hidden', 'rows'] });
    };
    let revealDeferFrame: number | null = null;
    if (revealingSameSurface && edits && typeof requestAnimationFrame === 'function') {
      revealDeferFrame = requestAnimationFrame(() => {
        revealDeferFrame = null;
        observeEdits();
      });
    } else {
      observeEdits();
    }
    // Handle layout-only resizes outside ResizeObserver delivery. Changing the space
    // above the box during delivery can cause a WebKit layout loop.
    const measure = () => {
      pending = null;
      const now = surfaceNow();
      if (now !== surface || !stateNow.current || !last.current) return;
      if (!moving.current && Math.abs(now.getBoundingClientRect().height - last.current.height) < 1) return;
      follow(now, true);
    };
    const observer = new ResizeObserver((entries) => {
      let resized = false;
      for (const entry of entries) {
        const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        if (rememberPart(entry.target, height)) resized = true;
      }
      if (resized && pending === null) pending = requestAnimationFrame(measure);
    });
    parts.forEach((part) => observer.observe(part));
    observed.current = { surface, parts, onLayout(stateChanged) {
      if (revealDeferFrame !== null) {
        if (!stateChanged) return;
        cancelAnimationFrame(revealDeferFrame);
        revealDeferFrame = null;
        observeEdits();
        rememberParts();
        return;
      }
      const changed = !edits || edits.takeRecords().length > 0;
      if (stateChanged) rememberParts();
      else if (changed) contentChanged();
    }, stop() {
      if (revealDeferFrame !== null) {
        cancelAnimationFrame(revealDeferFrame);
        revealDeferFrame = null;
      }
      edits?.disconnect();
      observer.disconnect();
      if (pending !== null) cancelAnimationFrame(pending);
    } };
  });
  useEffect(() => () => {
    detachedByCleanupRef.current = true;
    observed.current?.stop();
    observed.current = null;
    moving.current?.animation.cancel();
    moving.current = null;
  }, []);
}

/**
 * Runs `fold` once the focus has left `box` for good, TEXT_BOX_FOLD_DELAY_MS after a blur. While something of the box
 * drawn outside it is open (`TEXT_BOX_OUTSIDE_PARTS`, or `keep`), it waits and looks again, so a box whose menu or
 * picker closed without giving it the focus back still folds. `timer` holds the pending look; a focus that returns
 * clears it. The focus is read through shadow roots, so a box inside a comment pane counts its own field.
 */
export function foldOnceFocusLeft(timer: { current: ReturnType<typeof setTimeout> | null }, box: () => HTMLElement | null,
  fold: () => void, keep?: () => boolean): void {
  if (timer.current) clearTimeout(timer.current);
  const look = () => {
    timer.current = null;
    const element = box();
    if (element && element.contains(deepActiveElement(element.ownerDocument))) return;
    if (keep?.() || document.querySelector(TEXT_BOX_OUTSIDE_PARTS)) { timer.current = setTimeout(look, TEXT_BOX_FOLD_DELAY_MS); return; }
    fold();
  };
  timer.current = setTimeout(look, TEXT_BOX_FOLD_DELAY_MS);
}

export interface TextBoxTwoStateOptions {
  /** The box takes the two states here. False: one state, no attribute, and nothing is read from the page. */
  enabled: boolean;
  /** The two states on a phone only: from 1024px up the box keeps its one state. */
  phoneOnly?: boolean;
  hasDraft: boolean;
  /** Something keeps the box open without the focus (a voice message being recorded). */
  busy?: boolean;
  /** A message is being sent, or the box says why it could not: it stays in the state it was in. */
  hold?: boolean;
  /** Something of the box drawn outside it is open (a dialog it started): a blur toward it is no blur. */
  keepOpen?: () => boolean;
  /** The element whose height follows the state, when it is not the holder's first element. */
  surfaceOf?: (holder: HTMLElement) => HTMLElement | null;
  /**
   * The box can lose the focus without hearing of it: a browser sends no blur when the focused field or button is
   * switched off or taken away (Send once the message is sent, the field while a voice message is recorded). With
   * this on, the box looks again each time what holds it changes, and folds when the focus is no longer in it.
   */
  looksAgain?: boolean;
}

export interface TextBoxTwoState<T extends HTMLElement = HTMLDivElement> {
  /** False where the box has one state: no attribute is set. */
  on: boolean;
  open: boolean;
  state: 'rest' | 'open' | null;
  /** Spread on the element that wraps the box's surface. */
  bind: {
    ref: RefObject<T | null>;
    onFocusCapture(): void;
    onBlurCapture(): void;
    'data-composer-state'?: 'rest' | 'open';
  };
}

/** The two states of one box: open with the focus, folded TEXT_BOX_FOLD_DELAY_MS after it left, its height following. */
export function useTextBoxTwoState<T extends HTMLElement = HTMLDivElement>({ enabled: asked, phoneOnly = false, hasDraft,
  busy = false, hold = false, keepOpen, surfaceOf, looksAgain = false }: TextBoxTwoStateOptions): TextBoxTwoState<T> {
  const [focused, setFocused] = useState(false);
  const wide = useWideScreen();
  const enabled = asked && !(phoneOnly && wide);
  const ref = useRef<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keep = useRef(keepOpen);
  keep.current = keepOpen;
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // A box that comes and goes (the quick box closes; a window crosses 1024px) reads where the focus is each time it
  // takes the two states: a field taken off the page never said it lost the focus.
  useEffect(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const element = ref.current;
    setFocused(Boolean(enabled && element && element.contains(deepActiveElement(element.ownerDocument))));
  }, [enabled]);
  const onFocusCapture = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setFocused(true);
  }, []);
  const onBlurCapture = useCallback(() => {
    foldOnceFocusLeft(timer, () => ref.current, () => setFocused(false), () => Boolean(keep.current?.()));
  }, []);
  // `looksAgain`: each time what holds the box changes, it looks once more, TEXT_BOX_FOLD_DELAY_MS later, and folds
  // when the focus is no longer in it (no blur said so).
  useEffect(() => {
    if (!looksAgain || !enabled || !focused || hold) return;
    foldOnceFocusLeft(timer, () => ref.current, () => setFocused(false), () => Boolean(keep.current?.()));
  }, [looksAgain, enabled, focused, hold, busy, hasDraft]);
  const natural = textBoxOpen({ focused, busy, hasDraft });
  const kept = useRef(natural);
  if (!hold) kept.current = natural;
  const open = enabled && (hold ? kept.current : natural);
  const state = enabled ? (open ? 'open' : 'rest') : null;
  useHeightFollowsState(ref, state, surfaceOf);
  return {
    on: enabled, open, state,
    bind: { ref, onFocusCapture, onBlurCapture, ...(state ? { 'data-composer-state': state } : {}) },
  };
}
