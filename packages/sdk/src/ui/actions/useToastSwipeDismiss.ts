import { useCallback, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { useIsoLayoutEffect } from '../util';

/** Minimum pointer travel before locking into a swipe gesture. */
export const TOAST_SWIPE_LOCK_PX = 6;
/** Travel that always dismisses the toast regardless of release speed. */
export const TOAST_SWIPE_DISMISS_PX = 36;
/** Shorter drag that dismisses when flicked quickly downward or right. */
export const TOAST_SWIPE_FLING_PX = 14;
/** Minimum release velocity (px/ms) for a short flick to dismiss. */
export const TOAST_SWIPE_VELOCITY_PX_MS = 0.25;
/** Duration of the slide-out transition before calling `onDismiss`. */
export const TOAST_SWIPE_EXIT_MS = 160;
/** Duration of the spring-back transition when a drag does not dismiss. */
const TOAST_SWIPE_SNAP_MS = 180;
/** Upper bound for suppressing a compatibility click synthesized after a drag. */
const CLICK_SUPPRESS_MAX_MS = 120;
/** Max distance (px) between drag release and a browser-synthesized compatibility click. */
const CLICK_SUPPRESS_RADIUS_PX = 24;

const INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="button"]';

type SwipeAxis = 'x' | 'y';
type SwipeDirection = 'bottom' | 'right' | 'left';

type SwipeVisual = {
  phase: 'idle' | 'dragging' | 'snapping' | 'exiting';
  axis: SwipeAxis | null;
  direction: SwipeDirection | null;
  offset: number;
};

const IDLE_VISUAL: SwipeVisual = { phase: 'idle', axis: null, direction: null, offset: 0 };

type ActiveGesture = {
  pointerId: number;
  sawButtons: boolean;
  startX: number;
  startY: number;
  startTime: number;
  horizontalDir: 'right' | 'left';
  axis: SwipeAxis | null;
  dragging: boolean;
  captured: boolean;
  element: HTMLElement;
  cleanupDocListeners: () => void;
};

export interface ToastSwipeDismissOptions {
  /** Whether swipe-to-dismiss is currently active on this toast. */
  enabled: boolean;
  /** Media query where right-edge swipe-right dismissal is allowed (wider screens allow swipe-left). */
  phoneQuery: string;
  /** Called once the swipe-out finishes (or immediately with reduced motion), receiving the dismissed toast id when numeric. */
  onDismiss?: (expectedId?: number) => void;
  /** Changing this key cancels any pending exit/snap state for a previous toast. */
  resetKey?: string | number | null;
}

export interface ToastSwipeDismissProps {
  'data-swipe-dismiss'?: 'true';
  'data-swiping'?: 'true';
  'data-swipe-out'?: 'true';
  'data-swipe-direction'?: SwipeDirection;
  style?: CSSProperties;
  onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove?: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel?: (event: ReactPointerEvent<HTMLElement>) => void;
  onLostPointerCapture?: (event: ReactPointerEvent<HTMLElement>) => void;
}

function dampenOpposite(delta: number): number {
  return delta / (1 + Math.abs(delta) / 14);
}

/** Realm- and ShadowRoot-safe check so iframe-hosted buttons stay clickable across realms. */
function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const candidate = target as {
    closest?: (selector: string) => unknown;
    parentElement?: { closest?: (selector: string) => unknown } | null;
  };
  if (typeof candidate.closest === 'function') {
    return Boolean(candidate.closest(INTERACTIVE_SELECTOR));
  }
  if (candidate.parentElement && typeof candidate.parentElement.closest === 'function') {
    return Boolean(candidate.parentElement.closest(INTERACTIVE_SELECTOR));
  }
  return false;
}

function prefersReducedMotion(view: (Window & typeof globalThis) | null | undefined): boolean {
  return Boolean(view?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

function nowMs(view: (Window & typeof globalThis) | null | undefined): number {
  return view?.performance?.now ? view.performance.now() : Date.now();
}

function releaseCapture(element: HTMLElement, pointerId: number): void {
  try {
    if (element.hasPointerCapture?.(pointerId)) {
      element.releasePointerCapture(pointerId);
    }
  } catch {
    // Ignore already-released capture.
  }
}

/**
 * Suppresses only the single compatibility click synthesized at the finished
 * drag's release point (even when Chrome retargets it onto a control underneath
 * the toast), preserving assistive/programmatic clicks (`detail === 0`),
 * clicks elsewhere, and any subsequent pointer or keyboard input.
 */
function armDocumentClickSuppression(doc: Document, releaseX: number, releaseY: number): void {
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cleanup = () => {
    if (!active) return;
    active = false;
    try {
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('pointerdown', disarm, true);
      doc.removeEventListener('keydown', disarm, true);
    } catch {
      // Ignore closed-window cleanup.
    }
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const onClick = (event: MouseEvent) => {
    // Preserve assistive, keyboard, and programmatic clicks (detail === 0) as
    // well as clicks unrelated to this drag's release point.
    if (event.detail === 0) return;
    if (Math.hypot(event.clientX - releaseX, event.clientY - releaseY) > CLICK_SUPPRESS_RADIUS_PX) {
      cleanup();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    cleanup();
  };

  const disarm = () => {
    cleanup();
  };

  doc.addEventListener('click', onClick, true);
  doc.addEventListener('pointerdown', disarm, true);
  doc.addEventListener('keydown', disarm, true);
  timer = setTimeout(cleanup, CLICK_SUPPRESS_MAX_MS);
}

/**
 * ShadowRoot- and iframe-safe swipe-to-dismiss for SDK ActionToast: swipe down
 * at any width (plus swipe right on phone right-edge tabs and swipe left on
 * desktop bottom-left toasts) while keeping Undo and Dismiss button taps intact.
 */
export function useToastSwipeDismiss({
  enabled,
  phoneQuery,
  onDismiss,
  resetKey,
}: ToastSwipeDismissOptions): ToastSwipeDismissProps {
  const [visual, setVisual] = useState<SwipeVisual>(IDLE_VISUAL);
  const gestureRef = useRef<ActiveGesture | null>(null);
  const dismissingRef = useRef(false);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const snapTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const activeKeyRef = useRef<string | number | null>(resetKey ?? null);
  activeKeyRef.current = resetKey ?? null;

  const clearTimers = useCallback(() => {
    if (exitTimerRef.current !== undefined) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = undefined;
    }
    if (snapTimerRef.current !== undefined) {
      clearTimeout(snapTimerRef.current);
      snapTimerRef.current = undefined;
    }
  }, []);

  const clearGesture = useCallback(() => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    gestureRef.current = null;
    gesture.cleanupDocListeners();
    if (gesture.captured) {
      releaseCapture(gesture.element, gesture.pointerId);
    }
  }, []);

  const reset = useCallback(() => {
    clearTimers();
    clearGesture();
    dismissingRef.current = false;
    setVisual((current) => (current.phase === 'idle' ? current : IDLE_VISUAL));
  }, [clearGesture, clearTimers]);

  useIsoLayoutEffect(() => {
    reset();
    return reset;
  }, [enabled, resetKey, reset]);

  const snapBack = useCallback((axis: SwipeAxis | null, direction: SwipeDirection | null, reducedMotion: boolean) => {
    clearTimers();
    if (!axis || !direction || reducedMotion) {
      setVisual(IDLE_VISUAL);
      return;
    }
    setVisual({ phase: 'snapping', axis, direction, offset: 0 });
    snapTimerRef.current = setTimeout(() => {
      snapTimerRef.current = undefined;
      setVisual(IDLE_VISUAL);
    }, TOAST_SWIPE_SNAP_MS);
  }, [clearTimers]);

  const concludeGesture = useCallback((
    element: HTMLElement,
    pointerId: number,
    clientX: number,
    clientY: number,
    cancelled: boolean,
  ) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== pointerId) return;
    gestureRef.current = null;
    gesture.cleanupDocListeners();
    if (gesture.captured) {
      releaseCapture(element, pointerId);
    }

    if (!gesture.dragging || !gesture.axis) return;

    const doc = element.ownerDocument;
    const view = doc.defaultView;
    const reducedMotion = prefersReducedMotion(view);
    const direction: SwipeDirection = gesture.axis === 'y' ? 'bottom' : gesture.horizontalDir;

    if (cancelled) {
      snapBack(gesture.axis, direction, reducedMotion);
      return;
    }

    armDocumentClickSuppression(doc, clientX, clientY);

    const dx = clientX - gesture.startX;
    const dy = clientY - gesture.startY;
    const primary = gesture.axis === 'y' ? dy : gesture.horizontalDir === 'right' ? dx : -dx;
    const elapsedMs = Math.max(1, nowMs(view) - gesture.startTime);
    const velocity = primary / elapsedMs;
    const shouldDismiss =
      primary >= TOAST_SWIPE_DISMISS_PX ||
      (primary >= TOAST_SWIPE_FLING_PX && velocity >= TOAST_SWIPE_VELOCITY_PX_MS);

    if (!shouldDismiss) {
      snapBack(gesture.axis, direction, reducedMotion);
      return;
    }

    dismissingRef.current = true;
    clearTimers();
    const capturedKey = activeKeyRef.current;
    const expectedId = typeof capturedKey === 'number' ? capturedKey : undefined;
    if (reducedMotion) {
      setVisual(IDLE_VISUAL);
      if (activeKeyRef.current === capturedKey) {
        onDismissRef.current?.(expectedId);
      }
      return;
    }

    const rect = element.getBoundingClientRect?.();
    const size = gesture.axis === 'y' ? (rect?.height || 0) : (rect?.width || 0);
    const exitDistance = Math.max(size + 32, primary + 48);
    const exitOffset = direction === 'left' ? -exitDistance : exitDistance;

    setVisual({ phase: 'exiting', axis: gesture.axis, direction, offset: exitOffset });
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = undefined;
      if (activeKeyRef.current !== capturedKey) return;
      onDismissRef.current?.(expectedId);
    }, TOAST_SWIPE_EXIT_MS);
  }, [clearTimers, snapBack]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!enabled || dismissingRef.current || !onDismissRef.current || gestureRef.current !== null) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (isInteractiveTarget(event.target)) return;

    clearTimers();
    const element = event.currentTarget;
    const doc = element.ownerDocument;
    const view = doc.defaultView;
    const horizontalDir: 'right' | 'left' = Boolean(view?.matchMedia?.(phoneQuery)?.matches) ? 'right' : 'left';

    let captured = false;
    try {
      element.setPointerCapture?.(event.pointerId);
      captured = true;
    } catch {
      captured = false;
    }

    const eventTarget: EventTarget = view ?? doc;
    const onDocPointerUp = (nativeEvent: Event) => {
      const pointer = nativeEvent as PointerEvent;
      if (pointer.pointerId !== event.pointerId) return;
      concludeGesture(element, pointer.pointerId, pointer.clientX, pointer.clientY, false);
    };
    const onDocPointerCancel = (nativeEvent: Event) => {
      const pointer = nativeEvent as PointerEvent;
      if (pointer.pointerId !== event.pointerId) return;
      concludeGesture(element, pointer.pointerId, pointer.clientX, pointer.clientY, true);
    };
    const onDocSelectStart = (nativeEvent: Event) => {
      nativeEvent.preventDefault();
    };
    eventTarget.addEventListener('pointerup', onDocPointerUp, true);
    eventTarget.addEventListener('pointercancel', onDocPointerCancel, true);
    doc.addEventListener('selectstart', onDocSelectStart, true);

    gestureRef.current = {
      pointerId: event.pointerId,
      sawButtons: Boolean(event.buttons & 1),
      startX: event.clientX,
      startY: event.clientY,
      startTime: nowMs(view),
      horizontalDir,
      axis: null,
      dragging: false,
      captured,
      element,
      cleanupDocListeners: () => {
        try {
          eventTarget.removeEventListener('pointerup', onDocPointerUp, true);
          eventTarget.removeEventListener('pointercancel', onDocPointerCancel, true);
          doc.removeEventListener('selectstart', onDocSelectStart, true);
        } catch {
          // Ignore closed-window cleanup.
        }
      },
    };
  }, [clearTimers, concludeGesture, enabled, phoneQuery]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId || dismissingRef.current) return;

    if (event.pointerType === 'mouse') {
      if (event.buttons & 1) {
        gesture.sawButtons = true;
      } else if (gesture.sawButtons) {
        const axis = gesture.dragging ? gesture.axis : null;
        const direction = axis === 'y' ? 'bottom' : axis === 'x' ? gesture.horizontalDir : null;
        clearGesture();
        if (axis && direction) snapBack(axis, direction, prefersReducedMotion(event.currentTarget.ownerDocument.defaultView));
        return;
      }
    }

    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;

    if (!gesture.dragging) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < TOAST_SWIPE_LOCK_PX) return;
      gesture.axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
      gesture.dragging = true;
    }

    const direction: SwipeDirection = gesture.axis === 'y' ? 'bottom' : gesture.horizontalDir;
    const primary = gesture.axis === 'y' ? dy : gesture.horizontalDir === 'right' ? dx : -dx;
    const magnitude = primary >= 0 ? primary : dampenOpposite(primary);
    const offset = direction === 'left' ? -magnitude : magnitude;
    setVisual({ phase: 'dragging', axis: gesture.axis, direction, offset });
  }, [clearGesture, snapBack]);

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    concludeGesture(event.currentTarget, event.pointerId, event.clientX, event.clientY, false);
  }, [concludeGesture]);

  const onPointerCancel = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    concludeGesture(event.currentTarget, event.pointerId, event.clientX, event.clientY, true);
  }, [concludeGesture]);

  const onLostPointerCapture = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    // Ignore bubbling lostpointercapture from child text/icon elements when
    // implicit touch capture transfers to the toast container.
    if (event.target !== event.currentTarget) return;
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId || dismissingRef.current) return;
    const axis = gesture.dragging ? gesture.axis : null;
    const direction = axis === 'y' ? 'bottom' : axis === 'x' ? gesture.horizontalDir : null;
    clearGesture();
    if (axis && direction) snapBack(axis, direction, prefersReducedMotion(event.currentTarget.ownerDocument.defaultView));
  }, [clearGesture, snapBack]);

  if (!enabled) return {};

  let style: CSSProperties | undefined;
  if (visual.phase === 'dragging' && visual.axis && visual.direction) {
    const forward = visual.direction === 'left' ? -visual.offset : visual.offset;
    const progress = Math.max(0, Math.min(1, forward / 90));
    style = {
      transform: visual.axis === 'y' ? `translateY(${visual.offset}px)` : `translateX(${visual.offset}px)`,
      opacity: Math.max(0.25, 1 - progress * 0.7),
      transition: 'none',
    };
  } else if (visual.phase === 'snapping') {
    style = {
      transform: 'translate3d(0, 0, 0)',
      opacity: 1,
      transition: `transform ${TOAST_SWIPE_SNAP_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${TOAST_SWIPE_SNAP_MS}ms ease-out`,
    };
  } else if (visual.phase === 'exiting' && visual.axis) {
    style = {
      transform: visual.axis === 'y' ? `translateY(${visual.offset}px)` : `translateX(${visual.offset}px)`,
      opacity: 0,
      transition: `transform ${TOAST_SWIPE_EXIT_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${TOAST_SWIPE_EXIT_MS}ms ease-out`,
    };
  }

  return {
    'data-swipe-dismiss': 'true',
    'data-swiping': visual.phase === 'dragging' ? 'true' : undefined,
    'data-swipe-out': visual.phase === 'exiting' ? 'true' : undefined,
    'data-swipe-direction': visual.direction ?? undefined,
    style,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onLostPointerCapture,
  };
}
