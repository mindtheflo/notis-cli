import { useSyncExternalStore, type TouchEvent as ReactTouchEvent } from 'react';

const TOUCH_DRAG_HOLD_MS = 260;
const TOUCH_DRAG_CANCEL_SLOP_PX = 8;
const TOUCH_DRAG_LIFT_PX = 6;
const EDGE_SCROLL_ZONE_PX = 48;
const EDGE_SCROLL_STEP_PX = 12;

export { TOUCH_DRAG_HOLD_MS, TOUCH_DRAG_CANCEL_SLOP_PX, TOUCH_DRAG_LIFT_PX };

/**
 * Persistent non-passive touchmove bridge per window.
 * On iOS/iPadOS Safari (WebKit Bug #184250), adding a `{ passive: false }` `touchmove` listener
 * dynamically inside a React synthetic `onTouchStart` happens after WebKit's compositor has already
 * decided whether the touch sequence can scroll natively, so `preventDefault()` is ignored and the
 * list scrolls instead of dragging. Registering one lightweight capture dispatcher ahead of time
 * guarantees WebKit honors `preventDefault()` once a hold-drag arms, while leaving normal scrolling
 * untouched when no drag handler is active.
 */
type TouchMoveBridge = {
  handler: ((event: TouchEvent) => void) | null;
  cancelActive: (() => void) | null;
};
const touchMoveBridges = new WeakMap<Window, TouchMoveBridge>();

function ensureTouchMoveBridge(win: Window): TouchMoveBridge {
  let bridge = touchMoveBridges.get(win);
  if (bridge) return bridge;
  bridge = { handler: null, cancelActive: null };
  touchMoveBridges.set(win, bridge);
  const current = bridge;
  // Non-passive touchstart ensures iOS/iPadOS WebKit does not fast-path touches to compositor scrolling.
  win.addEventListener('touchstart', () => {}, { capture: true, passive: false });
  win.addEventListener('touchmove', (event: TouchEvent) => {
    current.handler?.(event);
  }, { capture: true, passive: false });
  return bridge;
}

if (typeof window !== 'undefined' && ('ontouchstart' in window || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0))) {
  ensureTouchMoveBridge(window);
}

const fineListeners = new Set<() => void>();
let finePointerOverride: boolean | null = null;
let fineWatchInstalled = false;

function primaryFinePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  if (window.matchMedia('(pointer: fine)').matches) return true;
  // Keep HTML5 draggable enabled in jsdom/headless tests where matchMedia returns false for every query,
  // while disabling it on touch-primary devices (`(pointer: coarse)` without `(pointer: fine)`) until mouse input arrives.
  return !window.matchMedia('(pointer: coarse)').matches;
}

function getFinePointerDrag(): boolean {
  return finePointerOverride ?? primaryFinePointer();
}

function installFinePointerWatch() {
  if (fineWatchInstalled || typeof window === 'undefined') return;
  fineWatchInstalled = true;
  const emit = () => { for (const fn of fineListeners) fn(); };
  const onPointer = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && getFinePointerDrag() !== true) {
      finePointerOverride = true;
      emit();
    } else if (event.pointerType === 'touch' && !primaryFinePointer() && getFinePointerDrag() !== false) {
      finePointerOverride = false;
      emit();
    }
  };
  window.addEventListener('pointermove', onPointer, { capture: true, passive: true });
  window.addEventListener('pointerdown', onPointer, { capture: true, passive: true });
}

/**
 * True when HTML5 `draggable="true"` should be attached (desktop, or iPad once a mouse/trackpad moves).
 * False during finger touch on coarse-primary devices so iPadOS native `UIDragInteraction` never hijacks touch drags.
 */
export function useFinePointerDrag(): boolean {
  installFinePointerWatch();
  return useSyncExternalStore(
    (cb) => { fineListeners.add(cb); return () => { fineListeners.delete(cb); }; },
    getFinePointerDrag,
    () => true,
  );
}

/** Returns elements under (clientX, clientY), piercing the element's ShadowRoot when inside one. */
export function elementsAtPoint(root: Document | ShadowRoot, clientX: number, clientY: number): Element[] {
  const fromRoot = typeof root.elementsFromPoint === 'function'
    ? root.elementsFromPoint(clientX, clientY)
    : typeof root.elementFromPoint === 'function'
      ? [root.elementFromPoint(clientX, clientY)].filter((el): el is Element => el !== null)
      : [];
  if (fromRoot.length > 0) return fromRoot;
  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  if (!doc || doc === root) return [];
  return typeof doc.elementsFromPoint === 'function' ? doc.elementsFromPoint(clientX, clientY) : [];
}

function isInteractiveNestedTarget(target: EventTarget | null, boundary: HTMLElement): boolean {
  if (!(target instanceof Element) || target === boundary) return false;
  const interactive = target.closest('button, a, input, textarea, select, [contenteditable="true"], [contenteditable=""]');
  return Boolean(interactive && interactive !== boundary && boundary.contains(interactive));
}

function findTouch(list: TouchList, identifier: number): Touch | null {
  for (let i = 0; i < list.length; i += 1) {
    const item = list.item(i);
    if (item && item.identifier === identifier) return item;
  }
  return null;
}

function createGhost(doc: Document, label: string, x: number, y: number): HTMLDivElement {
  const ghost = doc.createElement('div');
  ghost.setAttribute('data-notis-touch-drag-ghost', '');
  ghost.textContent = label;
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${x}px`,
    top: `${y}px`,
    transform: 'translate(-50%, -120%)',
    pointerEvents: 'none',
    zIndex: '2147483647',
    maxWidth: '240px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    borderRadius: '8px',
    background: '#111111',
    color: '#ffffff',
    padding: '6px 10px',
    fontSize: '12px',
    fontWeight: '500',
    lineHeight: '1.3',
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(255, 255, 255, 0.14)',
  });
  doc.body.appendChild(ghost);
  return ghost;
}

function autoScrollContainer(container: HTMLElement | null | undefined, clientX: number, clientY: number) {
  if (!container) return;
  const rect = container.getBoundingClientRect();
  if (clientY < rect.top + EDGE_SCROLL_ZONE_PX && container.scrollTop > 0) {
    container.scrollTop -= EDGE_SCROLL_STEP_PX;
  } else if (clientY > rect.bottom - EDGE_SCROLL_ZONE_PX) {
    container.scrollTop += EDGE_SCROLL_STEP_PX;
  }
  if (clientX < rect.left + EDGE_SCROLL_ZONE_PX && container.scrollLeft > 0) {
    container.scrollLeft -= EDGE_SCROLL_STEP_PX;
  } else if (clientX > rect.right - EDGE_SCROLL_ZONE_PX) {
    container.scrollLeft += EDGE_SCROLL_STEP_PX;
  }
}

export interface TouchDragOptions {
  /** Hold duration before arming drag (default 260ms so scrolls, swipes, and hold-in-place select stay intact). */
  holdMs?: number;
  /** Optional scroll container to auto-scroll near its edges during drag. */
  scrollContainer?: (clientX: number, clientY: number) => HTMLElement | null;
  /** Called once the armed drag actually lifts on movement. Return the ghost label string, or false to abort. */
  onStart: (clientX: number, clientY: number) => string | false;
  /** Called on every touch move once dragging has engaged. */
  onMove: (clientX: number, clientY: number) => void;
  /** Called when the finger lifts after dragging engaged. */
  onDrop: (clientX: number, clientY: number) => void;
  /** Called when the drag is cancelled after engaging. */
  onCancel?: () => void;
}

/**
 * Two-stage touch drag recognizer for iPad/iOS where HTML5 Drag and Drop does not fire on touch:
 * 1. Moving > 8px before `holdMs` cancels immediately so native vertical scroll, horizontal board
 *    scroll, and swipe-to-archive gestures work untouched.
 * 2. Holding still for `holdMs` arms the drag; holding still and releasing without moving keeps
 *    press-and-hold multi-selection intact, while moving >= 6px after arming lifts and drags.
 */
export function startTouchDrag(event: TouchEvent | ReactTouchEvent<HTMLElement>, options: TouchDragOptions): () => void {
  const noop = () => {};
  const native = 'nativeEvent' in event ? event.nativeEvent : event;
  const target = event.currentTarget as HTMLElement | null;
  if (!target || native.touches.length !== 1) return noop;
  if (isInteractiveNestedTarget(native.target, target)) return noop;

  const doc = target.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win) return noop;

  const first = native.touches.item(0);
  if (!first) return noop;
  // Keep a direct reference to the touch target so detached-DOM eviction mid-drag still delivers touchend/touchcancel.
  const touchTarget: EventTarget | null = native.target instanceof EventTarget && native.target !== win ? native.target : null;
  const touchId = first.identifier;
  const startX = first.clientX;
  const startY = first.clientY;
  let lastX = startX;
  let lastY = startY;
  let armed = false;
  let active = false;
  let finished = false;
  let ghost: HTMLDivElement | null = null;
  let holdTimer: number | null = null;

  const suppressNextClick = () => {
    const stop = () => {
      win.removeEventListener('click', swallow, true);
      win.removeEventListener('pointerdown', stop, true);
      win.clearTimeout(timer);
    };
    const swallow = (clickEvent: MouseEvent) => {
      clickEvent.preventDefault();
      clickEvent.stopPropagation();
      stop();
    };
    win.addEventListener('click', swallow, true);
    win.addEventListener('pointerdown', stop, true);
    const timer = win.setTimeout(stop, 400);
  };

  const blockSelectionOrMenu = (ev: Event) => {
    if (!active) return;
    ev.preventDefault();
  };

  const bridge = ensureTouchMoveBridge(win);
  // Cancel any superseded or orphaned touch drag session on this window before starting a new one.
  bridge.cancelActive?.();

  const prevDraggable = target.getAttribute('draggable');
  if (prevDraggable === 'true') target.setAttribute('draggable', 'false');

  const cleanup = () => {
    if (finished) return;
    finished = true;
    // Only restore `draggable="true"` when fine-pointer drag is still active and React has not already removed it.
    if (prevDraggable === 'true' && getFinePointerDrag() && target.getAttribute('draggable') === 'false') {
      target.setAttribute('draggable', 'true');
    }
    if (holdTimer !== null) {
      win.clearTimeout(holdTimer);
      holdTimer = null;
    }
    ghost?.remove();
    ghost = null;
    if (bridge.handler === onTouchMove) bridge.handler = null;
    if (bridge.cancelActive === onTouchCancel) bridge.cancelActive = null;
    win.removeEventListener('touchend', onTouchEnd, true);
    win.removeEventListener('touchcancel', onTouchCancel, true);
    touchTarget?.removeEventListener('touchend', onTouchEnd as EventListener);
    touchTarget?.removeEventListener('touchcancel', onTouchCancel as EventListener);
    win.removeEventListener('selectstart', blockSelectionOrMenu, true);
    win.removeEventListener('contextmenu', blockSelectionOrMenu, true);
    win.removeEventListener('blur', onTouchCancel);
    win.removeEventListener('pagehide', onTouchCancel);
    win.removeEventListener('keydown', onKeyDown, true);
    doc.removeEventListener('visibilitychange', onVisibilityChange);
  };

  const engage = () => {
    const label = options.onStart(lastX, lastY);
    if (label === false) {
      cleanup();
      return false;
    }
    active = true;
    try {
      win.getSelection()?.removeAllRanges();
    } catch { /* ignore selection errors */ }
    try {
      (win as Window & { notisNative?: { haptics?: { impact?: (style?: string) => void } } }).notisNative?.haptics?.impact?.('medium');
    } catch { /* haptics are best effort */ }
    ghost = createGhost(doc, label || '…', lastX, lastY);
    return true;
  };

  const onTouchMove = (moveEvent: TouchEvent) => {
    if (finished) return;
    if (moveEvent.touches.length > 1) {
      onTouchCancel();
      return;
    }
    const touch = findTouch(moveEvent.touches, touchId);
    if (!touch) return;
    lastX = touch.clientX;
    lastY = touch.clientY;
    const distance = Math.hypot(lastX - startX, lastY - startY);
    if (!armed) {
      if (distance > TOUCH_DRAG_CANCEL_SLOP_PX) cleanup();
      return;
    }
    // Once armed, lock out native scrolling immediately so iOS WebKit does not
    // seize the gesture on a tiny 2–5px move before `TOUCH_DRAG_LIFT_PX` is reached.
    if (moveEvent.cancelable) moveEvent.preventDefault();
    if (!active) {
      // If a lifted touch hold menu (e.g. ThreadHoldMenu) opened while the finger stayed still, abort drag cleanly.
      if (doc.querySelector('.nui-menu[data-nui-lift], [data-nui-lifted]')) {
        onTouchCancel();
        return;
      }
      if (distance < TOUCH_DRAG_LIFT_PX) return;
      if (!engage()) return;
    }
    if (ghost) {
      ghost.style.left = `${lastX}px`;
      ghost.style.top = `${lastY}px`;
    }
    autoScrollContainer(options.scrollContainer?.(lastX, lastY), lastX, lastY);
    options.onMove(lastX, lastY);
  };

  const onTouchEnd = (endEvent: TouchEvent) => {
    if (finished) return;
    const ended = findTouch(endEvent.changedTouches, touchId);
    if (!ended) return;
    lastX = ended.clientX;
    lastY = ended.clientY;
    const wasActive = active;
    cleanup();
    if (wasActive) {
      suppressNextClick();
      options.onDrop(lastX, lastY);
    }
  };

  const onTouchCancel = () => {
    if (finished) return;
    const wasActive = active;
    cleanup();
    if (wasActive) options.onCancel?.();
  };

  const onVisibilityChange = () => {
    if (doc.visibilityState === 'hidden') onTouchCancel();
  };

  const onKeyDown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key === 'Escape') {
      if (active) keyEvent.preventDefault();
      onTouchCancel();
    }
  };

  bridge.handler = onTouchMove;
  bridge.cancelActive = onTouchCancel;
  win.addEventListener('touchend', onTouchEnd, true);
  win.addEventListener('touchcancel', onTouchCancel, true);
  touchTarget?.addEventListener('touchend', onTouchEnd as EventListener);
  touchTarget?.addEventListener('touchcancel', onTouchCancel as EventListener);
  win.addEventListener('selectstart', blockSelectionOrMenu, true);
  win.addEventListener('contextmenu', blockSelectionOrMenu, true);
  win.addEventListener('blur', onTouchCancel);
  win.addEventListener('pagehide', onTouchCancel);
  win.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('visibilitychange', onVisibilityChange);

  holdTimer = win.setTimeout(() => {
    holdTimer = null;
    if (finished) return;
    if (!target.isConnected) {
      onTouchCancel();
      return;
    }
    armed = true;
  }, options.holdMs ?? TOUCH_DRAG_HOLD_MS);

  return onTouchCancel;
}
