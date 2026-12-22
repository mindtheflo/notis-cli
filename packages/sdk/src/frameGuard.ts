/**
 * Stops a runaway animation loop in a Space view from taking the page down.
 *
 * A Space runs in the page's own JS realm. The usual mistake in a hand-written render loop is booking its next frame
 * twice (once from a change event raised inside the frame, once at its end): the pending callbacks then double every
 * frame, and a few seconds later the browser's GPU process is out of memory. Two shapes of that loop are held:
 *
 * - the same function booked again and again: at most SAME_FRAME_MAX bookings for one frame, and once it hit that in
 *   RUNAWAY_FRAMES frames, one per frame, as its author meant;
 * - new closures each time (`requestAnimationFrame(() => tick())`), alone or calling each other: when everything that
 *   descends from one booking kept growing (GROWTH_STEPS new highs, each half as much again) and GROWTH_MAX callbacks
 *   wait, that line is a runaway, and from then on books each kind of callback once per frame.
 *
 * Different callbacks, any number of steady loops, a burst of bookings in one frame, and a callback cancelled and
 * booked again (a debounce) are never held back.
 */

/** How many times the same function may wait for the same frame. Real code books one, now and then a few. */
export const SAME_FRAME_MAX = 16;
/** A callback held back in this many frames is a runaway loop: one booking per frame is all it gets. */
export const RUNAWAY_FRAMES = 10;
/** So many callbacks of one line wait for one frame, after reaching a new high, half as much again, in so many frames. */
export const GROWTH_MAX = 1024;
export const GROWTH_STEPS = 4;
/** With so many waiting, one earlier step is enough: only a loop that multiplies by dozens gets here. */
export const GROWTH_CEILING = 16384;
/** Ids of dropped bookings: far from the browser's own, so cancelling one never cancels a callback that does run. */
const DROPPED_IDS = 2 ** 40;

export type FrameGuard = { held: () => number; uninstall: () => void };

type Target = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'>;

/** Everything booked, directly or not, by one callback that was itself booked outside a frame. */
type Line = { frame: number; waiting: number; high: number; steps: number; kinds: Set<string> | null };

const INSTALLED = Symbol.for('notis.frameGuard');

const kindOf = (callback: FrameRequestCallback) => `${callback.name}\n${Function.prototype.toString.call(callback)}`;

export function installFrameGuard(win: Target, warn: (message: string) => void = message => console.warn(message)): FrameGuard | null {
  const holder = win as unknown as Record<symbol, FrameGuard | undefined>;
  if (holder[INSTALLED]) return holder[INSTALLED]!;
  const book = win.requestAnimationFrame, cancel = win.cancelAnimationFrame;
  if (typeof book !== 'function' || typeof cancel !== 'function') return null;

  // Frames are told apart by what runs, not by a clock (a clock can stand still): callbacks run in the order they were
  // booked, and one booked during a frame runs in the next.
  let frame = 0;
  let booked = 0;
  let bookedBeforeFrame = 0;
  let held = 0;
  // Per function: what waits for the next frame, and in how many frames it was held back. Never keeps a callback alive.
  const waiting = new WeakMap<FrameRequestCallback, { frame: number; ids: Set<number> }>();
  const runaway = new WeakMap<FrameRequestCallback, { frames: number; last: number }>();
  const owners = new Map<number, () => void>();
  let running: { line: Line | null } | null = null;

  const drop = (): number => {
    if (held === 0) warn('[notis] A view books the same animation frame callback again and again; the extra ones are dropped.');
    held += 1;
    return DROPPED_IDS + held;
  };

  /** The line a booking made inside a frame belongs to, brought up to this frame; null outside a frame. */
  const lineNow = (): Line | null => {
    if (!running) return null;
    const line = running.line ??= { frame, waiting: 0, high: 1, steps: 0, kinds: null };
    if (line.frame !== frame) {
      if (line.waiting >= line.high * 1.5) { line.steps += 1; line.high = line.waiting; }
      line.waiting = 0;
      line.frame = frame;
      line.kinds?.clear();
    }
    return line;
  };

  const guardedBook = function requestAnimationFrame(callback: FrameRequestCallback): number {
    // The browser's own error for a missing callback.
    if (typeof callback !== 'function') return book.call(win, callback);
    let own = waiting.get(callback);
    if (!own || own.frame !== frame) { own = { frame, ids: new Set() }; waiting.set(callback, own); }
    const past = runaway.get(callback);
    if (own.ids.size >= (past && past.frames >= RUNAWAY_FRAMES ? 1 : SAME_FRAME_MAX)) {
      if (!past) runaway.set(callback, { frames: 1, last: frame });
      else if (past.last !== frame) { past.frames += 1; past.last = frame; }
      return drop();
    }
    const line = lineNow();
    if (line) {
      if (!line.kinds && line.waiting >= GROWTH_MAX && (line.steps >= GROWTH_STEPS || (line.steps > 0 && line.waiting >= GROWTH_CEILING))) line.kinds = new Set([kindOf(callback)]);
      else if (line.kinds) {
        const kind = kindOf(callback);
        if (line.kinds.has(kind)) return drop();
        line.kinds.add(kind);
      }
      line.waiting += 1;
    }
    const order = booked += 1;
    const ids = own.ids;
    let id = 0;
    let done = false;
    const settle = () => { done = true; ids.delete(id); owners.delete(id); };
    id = book.call(win, time => {
      settle();
      if (order > bookedBeforeFrame) { frame += 1; bookedBeforeFrame = booked; }
      const outer = running;
      running = { line };
      try { callback(time); } finally { running = outer; }
    });
    // A page that replaced the browser's function (a test, a polyfill) may have run it already.
    if (done) return id;
    const bookedIn = frame;
    ids.add(id);
    owners.set(id, () => { settle(); if (line && line.frame === bookedIn) line.waiting -= 1; });
    return id;
  };
  const guardedCancel = function cancelAnimationFrame(id: number): void {
    owners.get(id)?.();
    if (id > DROPPED_IDS) return;
    cancel.call(win, id);
  };
  win.requestAnimationFrame = guardedBook;
  win.cancelAnimationFrame = guardedCancel;

  const guard: FrameGuard = {
    held: () => held,
    uninstall() {
      if (win.requestAnimationFrame === guardedBook) win.requestAnimationFrame = book;
      if (win.cancelAnimationFrame === guardedCancel) win.cancelAnimationFrame = cancel;
      delete holder[INSTALLED];
    },
  };
  holder[INSTALLED] = guard;
  return guard;
}
