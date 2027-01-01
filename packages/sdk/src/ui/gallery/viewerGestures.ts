/**
 * The hands on the image viewer: one finger or the mouse pans a zoomed picture, one finger at fit swipes to the next
 * picture (or down to close), two fingers pinch at the point between them, and a trackpad pinches, pans and swipes.
 */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { useLatest } from '../util';

/** The picture's zoom from fit, and how far its centre is from the stage's centre. */
export interface ViewerView { scale: number; x: number; y: number }
interface Size { width: number; height: number }
interface Point { x: number; y: number }

export const FIT: ViewerView = Object.freeze({ scale: 1, x: 0, y: 0 });
export const isFit = (view: ViewerView) => view.scale <= 1.001;

/** Zooms so the point under the hand (from the stage's centre) stays under it. */
export function zoomAt(view: ViewerView, scale: number, at: Point): ViewerView {
  const by = scale / view.scale;
  return { scale, x: at.x - (at.x - view.x) * by, y: at.y - (at.y - view.y) * by };
}

/** Keeps the picture's edges outside the stage's: it can be moved around, never lost. */
export function clampView(view: ViewerView, picture: Size, stage: Size): ViewerView {
  if (isFit(view)) return FIT;
  const reach = (drawn: number, room: number) => Math.max(0, (drawn * view.scale - room) / 2);
  const keep = (value: number, most: number) => Math.min(Math.max(value, -most), most) + 0;
  return { scale: view.scale, x: keep(view.x, reach(picture.width, stage.width)), y: keep(view.y, reach(picture.height, stage.height)) };
}

/** Past this many pixels a press is a drag, never a click. */
const DRAG_PX = 3;
/** Past this many a finger's direction is known. */
const AXIS_PX = 8;
/** How far, or how fast (px per ms), a swipe must go to count. */
const SWIPE_SHARE = 0.2;
const SWIPE_SPEED = 0.4;
const CLOSE_PX = 110;
const CLOSE_SPEED = 0.7;
/** The height of a player's own controls: a finger there seeks. */
const PLAYER_CONTROLS_PX = 72;
const WHEEL_STEP_PX = 60;
const WHEEL_REST_MS = 120;

export function useViewerGestures(options: {
  stageRef: RefObject<HTMLDivElement | null>; view: ViewerView; setView: (view: ViewerView) => void; maxZoom: number; zoomable: boolean;
  place: number; count: number; step: (by: number) => void; close: () => void;
}) {
  const now = useLatest(options);
  const { stageRef } = options;
  const [drag, setDrag] = useState<Point>({ x: 0, y: 0 });
  const [moving, setMoving] = useState(false);
  const pointers = useRef(new Map<number, Point>());
  const start = useRef<{ at: Point; view: ViewerView; spread: number; time: number; axis: 'x' | 'y' | null } | null>(null);
  const moved = useRef(false);
  const touch = useRef(false);

  const centred = (point: Point): Point => {
    const box = stageRef.current?.getBoundingClientRect();
    return box ? { x: point.x - box.left - box.width / 2, y: point.y - box.top - box.height / 2 } : point;
  };
  /** The point between the fingers, and how far apart they are. */
  const hand = () => {
    const [a, b] = [...pointers.current.values()];
    if (!a) return { at: { x: 0, y: 0 }, spread: 0 };
    return b ? { at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.hypot(a.x - b.x, a.y - b.y) } : { at: a, spread: 0 };
  };
  const begin = (time: number) => {
    start.current = pointers.current.size ? { ...hand(), view: now.current.view, time, axis: null } : null;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (target.closest('button') || (event.pointerType !== 'touch' && event.button !== 0)) return;
    touch.current = event.pointerType === 'touch';
    const player = target.closest('video');
    if (player && (!touch.current || event.clientY > player.getBoundingClientRect().bottom - PLAYER_CONTROLS_PX)) return;
    if (!pointers.current.size) moved.current = false;
    if (pointers.current.size >= 2) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    // A second finger turns a swipe into a pinch.
    if (pointers.current.size === 2) { moved.current = true; setDrag({ x: 0, y: 0 }); }
    begin(event.timeStamp);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const from = start.current;
    if (!from || !pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const { at, spread } = hand();
    const dx = at.x - from.at.x;
    const dy = at.y - from.at.y;
    if (!moved.current && (Math.abs(dx) > DRAG_PX || Math.abs(dy) > DRAG_PX)) {
      moved.current = true;
      // Only a drag holds the pointer: a plain press keeps its click on what was pressed.
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the pointer is already gone */ }
    }
    const { view, setView, maxZoom, zoomable, place, count } = now.current;
    if (from.spread && spread) {
      if (!zoomable) return;
      setMoving(true);
      const scale = Math.min(Math.max(1, from.view.scale * (spread / from.spread)), maxZoom);
      const next = zoomAt(from.view, scale, centred(from.at));
      setView({ scale, x: next.x + dx, y: next.y + dy });
      return;
    }
    if (!moved.current) return;
    if (!isFit(view)) { setMoving(true); setView({ scale: view.scale, x: from.view.x + dx, y: from.view.y + dy }); return; }
    if (!touch.current) return;
    if (!from.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_PX) return;
      from.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    setMoving(true);
    // Past the first and the last picture, and upwards, the picture resists.
    const ends = (dx > 0 && place === 0) || (dx < 0 && place === count - 1);
    setDrag(from.axis === 'x' ? { x: ends ? dx * 0.25 : dx, y: 0 } : { x: 0, y: dy > 0 ? dy : dy * 0.1 });
  };

  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    const from = start.current;
    const { at } = hand();
    pointers.current.delete(event.pointerId);
    begin(event.timeStamp);
    if (pointers.current.size) return;
    setMoving(false);
    setDrag({ x: 0, y: 0 });
    if (!from?.axis || event.type !== 'pointerup') return;
    const { step, close } = now.current;
    const dx = at.x - from.at.x;
    const dy = at.y - from.at.y;
    const time = Math.max(1, event.timeStamp - from.time);
    const far = (stageRef.current?.clientWidth || 300) * SWIPE_SHARE;
    if (from.axis === 'x' && (Math.abs(dx) >= far || (Math.abs(dx) > 24 && Math.abs(dx) / time > SWIPE_SPEED))) step(dx < 0 ? 1 : -1);
    if (from.axis === 'y' && (dy >= CLOSE_PX || (dy > 40 && dy / time > CLOSE_SPEED))) close();
  };

  // Listened to by hand: a browser lets only a listener that is not passive keep a pinch from zooming the page.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    let sum = 0;
    let last = { time: -Infinity, size: 0 };
    let spent = false;
    const onWheel = (event: WheelEvent) => {
      const { view, setView, maxZoom, zoomable, step } = now.current;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : 1;
      if (event.ctrlKey || event.metaKey) {
        if (!zoomable) return;
        const by = Math.exp(-Math.min(Math.max(event.deltaY * unit, -50), 50) * 0.01);
        setView(zoomAt(view, Math.min(Math.max(1, view.scale * by), maxZoom), centred({ x: event.clientX, y: event.clientY })));
        return;
      }
      if (!isFit(view)) { setView({ scale: view.scale, x: view.x - event.deltaX * unit, y: view.y - event.deltaY * unit }); return; }
      // Two fingers sideways change the picture, once per swipe: a trackpad keeps sending for a while after it.
      const size = Math.abs(event.deltaX * unit);
      if (event.timeStamp - last.time > WHEEL_REST_MS || (spent && size > 20 && size > last.size * 1.6)) { sum = 0; spent = false; }
      last = { time: event.timeStamp, size };
      if (spent || size <= Math.abs(event.deltaY * unit)) return;
      sum += event.deltaX * unit;
      if (Math.abs(sum) < WHEEL_STEP_PX) return;
      spent = true;
      step(sum > 0 ? 1 : -1);
    };
    // Safari on a Mac reports a trackpad pinch as its own gesture, not as a wheel.
    let pinched = 1;
    const onGesture = (event: Event) => {
      event.preventDefault();
      if (pointers.current.size) return;
      const { scale = 1, clientX = 0, clientY = 0 } = event as Event & { scale?: number; clientX?: number; clientY?: number };
      const { view, setView, maxZoom, zoomable } = now.current;
      if (event.type === 'gesturestart') pinched = view.scale;
      else if (zoomable) setView(zoomAt(view, Math.min(Math.max(1, pinched * scale), maxZoom), centred({ x: clientX, y: clientY })));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    stage.addEventListener('gesturestart', onGesture);
    stage.addEventListener('gesturechange', onGesture);
    return () => {
      stage.removeEventListener('wheel', onWheel);
      stage.removeEventListener('gesturestart', onGesture);
      stage.removeEventListener('gesturechange', onGesture);
    };
    // `now` and the refs are stable; the stage lives as long as the viewer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    drag, moving,
    /** The last press was a drag, so its click means nothing. */
    moved: () => moved.current,
    touch: () => touch.current,
    /** Lets go of the picture: what is under the hand has changed. */
    end: () => { pointers.current.clear(); start.current = null; setMoving(false); setDrag((was) => (was.x || was.y ? { x: 0, y: 0 } : was)); },
    handlers: { onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd,
      // A finger is first held by what it touched: the stage taking it over is not the end of the gesture.
      onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => { if (event.target === event.currentTarget) onPointerEnd(event); } },
  };
}
