/**
 * Keeps the 3D canvases of Space views inside what the device can hold, whatever the view's own code does.
 *
 * A Space runs in the page's own JS realm, so one view that opens a WebGL context per item can take the whole page
 * down: each context holds a multisampled drawing buffer (200 MB and more for a large one at 2x), browsers drop the
 * OLDEST context past 16 even when it is on screen, and a removed canvas keeps its memory until garbage collection.
 * The host therefore watches every WebGL canvas made after `installGpuGuard`:
 *
 * - a canvas taken out of the page gives its GPU memory back after RELEASE_AFTER_MS;
 * - past the device's budget (contexts, and drawing buffer bytes) the canvases seen longest ago are let go, never one
 *   on screen, and come back when they are about to show (the standard `webglcontextlost` / `webglcontextrestored`
 *   events). Room is made before a new context opens, so the browser never has to pick one itself;
 * - a canvas that keeps drawing out of sight (another tab of the page, a Space kept mounted but hidden, scrolled
 *   away) stops reaching the GPU until it shows again.
 *
 * Only a canvas whose code listens for `webglcontextrestored` (three.js, Babylon and PixiJS do) is ever let go: one
 * that could not draw itself again is left as the browser would leave it. A canvas without a place on the page (never
 * attached, or `display: none` from the start) is the view's own offscreen work and is left alone too.
 *
 * It holds canvases weakly and does nothing at all on a page without WebGL.
 */

/** A canvas out of the page this long gives its context back. A move within the page takes far less. */
export const RELEASE_AFTER_MS = 2_000;
/** A hidden canvas that draws this long without a pause is a loop: its draws are skipped until it shows again. */
export const HIDDEN_DRAW_GRACE_MS = 5_000;
/** Draws further apart than this are separate renders, not a loop. */
export const HIDDEN_DRAW_PAUSE_MS = 500;
/** How close to the screen a canvas counts as about to show. */
export const NEAR_SCREEN = '200px';

export type GpuBudget = { contexts: number; bytes: number };

const MB = 1024 * 1024;

/**
 * What the WebGL canvases of one page may hold. A phone browser closes a page near 1 to 1.5 GB in all, so its canvases
 * get a small part of it; browsers themselves allow 16 contexts, 8 on some phones.
 */
export function gpuBudget(win: Pick<Window, 'navigator' | 'matchMedia'>): GpuBudget {
  const memory = (win.navigator as { deviceMemory?: unknown }).deviceMemory;
  const touch = win.matchMedia?.('(pointer: coarse)').matches === true;
  if (touch || (typeof memory === 'number' && memory > 0 && memory <= 4)) return { contexts: 4, bytes: 128 * MB };
  return { contexts: 8, bytes: 512 * MB };
}

type Gl = WebGLRenderingContext | WebGL2RenderingContext;

type Entry = {
  canvas: WeakRef<HTMLCanvasElement>;
  gl: WeakRef<Gl>;
  samples: number;
  onScreen: boolean;
  /** It was in the page at least once: taken out, it is released. One never attached is the view's own offscreen work. */
  attached: boolean;
  /** It was on screen at least once. */
  shown: boolean;
  /** The observer spoke while it was in the page, so `onScreen` can be trusted. */
  observed: boolean;
  seenAt: number;
  /** Where its box was at the last sweep while the observer called it out of sight; null once the observer spoke. */
  restingAt: { top: number; left: number } | null;
  /**
   * live -> leaving (the host asked for the loss) -> released (the browser reported it: only now can it come back) ->
   * restoring (asked back; it counts as held) -> live.
   */
  state: 'live' | 'leaving' | 'released' | 'restoring';
  askedAt: number;
  /** When it was first found out of the page. */
  goneAt: number | null;
  /** Undoes the draw watch of a hidden canvas. */
  unwatch: (() => void) | null;
};

/** The calls that make the GPU work; skipped while a hidden canvas loops. */
const DRAW_CALLS = ['clear', 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements',
  'blitFramebuffer'] as const;

export type GpuGuardStats = { contexts: number; bytes: number; released: number; paused: number };
export type GpuGuard = { stats: () => GpuGuardStats; uninstall: () => void };

const INSTALLED = Symbol.for('notis.gpuGuard');

const samplesOf = (attributes: { antialias?: boolean } | null | undefined) => (attributes?.antialias === false ? 1 : 4);
/** Color and depth per sample, plus the resolved picture and the ones on their way to the screen. Textures come on top. */
const bufferBytes = (canvas: HTMLCanvasElement, samples: number) => canvas.width * canvas.height * (samples * 8 + 16);
function bytesOf(entry: Entry): number {
  const canvas = entry.canvas.deref();
  return canvas ? bufferBytes(canvas, entry.samples) : 0;
}

export function installGpuGuard(win: Window & typeof globalThis, options: { budget?: GpuBudget; now?: () => number } = {}): GpuGuard | null {
  const holder = win as unknown as Record<symbol, GpuGuard | undefined>;
  if (holder[INSTALLED]) return holder[INSTALLED]!;
  const prototype = win.HTMLCanvasElement?.prototype;
  if (!prototype?.getContext || typeof win.IntersectionObserver !== 'function' || typeof win.WeakRef !== 'function') return null;
  const now = options.now ?? (() => win.performance.now());
  const budget = options.budget ?? gpuBudget(win);
  const native = prototype.getContext;
  const entries = new Set<Entry>();
  const known = new WeakMap<HTMLCanvasElement, Entry>();
  // Kept from the start, as a lost context answers no extension; by context, so that it never keeps one alive.
  const losers = new WeakMap<Gl, WEBGL_lose_context>();
  // Who listens for `webglcontextrestored` now, and who ever did (a disposed renderer takes its listener back).
  const redraws = new WeakMap<HTMLCanvasElement, Set<unknown>>();
  let sweeping: ReturnType<typeof setInterval> | null = null;

  const forget = (entry: Entry) => {
    entries.delete(entry);
    if (!entries.size && sweeping) { clearInterval(sweeping); sweeping = null; }
  };

  const release = (entry: Entry): boolean => {
    const gl = entry.gl.deref();
    const canvas = entry.canvas.deref();
    if (!gl || !canvas) { forget(entry); return false; }
    const lose = losers.get(gl);
    const listeners = redraws.get(canvas);
    // In the page it must be able to draw itself again; out of the page, a renderer that let go of it is enough.
    if (entry.state !== 'live' || !lose || !listeners || (canvas.isConnected && !listeners.size) || gl.isContextLost()) return false;
    entry.unwatch?.();
    entry.state = 'leaving';
    lose.loseContext();
    return true;
  };

  const restore = (entry: Entry) => {
    const gl = entry.gl.deref();
    if (!gl || entry.state !== 'released') return;
    entry.state = 'restoring';
    entry.askedAt = now();
    enforce();
    losers.get(gl)?.restoreContext();
  };
  const shows = (entry: Entry) => entry.onScreen && entry.canvas.deref()?.isConnected === true;
  /** The browser allows a restoration only once the lost event is over, hence the later task. */
  const restoreSoon = (entry: Entry) => { setTimeout(() => { if (shows(entry)) restore(entry); }, 0); };

  /**
   * Whether the page may be showing this canvas now. The observer speaks once per frame, so a box on the screen counts
   * as shown, unless it stood right there at the last sweep without a word from it (a scroll container cuts it off).
   */
  const inSight = (entry: Entry, canvas: HTMLCanvasElement): boolean => {
    if (entry.onScreen) return true;
    const box = canvas.getBoundingClientRect();
    if (entry.restingAt?.top === box.top && entry.restingAt.left === box.left) return false;
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < win.innerHeight && box.left < win.innerWidth;
  };
  /** Out of sight, with a place on the page to come back to. */
  const isIdle = (entry: Entry, canvas: HTMLCanvasElement): boolean =>
    canvas.isConnected && !inSight(entry, canvas) && (entry.shown || canvas.getClientRects().length > 0);

  /**
   * Lets go of the canvases seen longest ago until the page fits its budget, with room for the one about to open.
   * `opened` stays: its view has not even received the context yet.
   */
  function enforce({ opening, opened }: { opening?: number; opened?: Entry } = {}) {
    let contexts = opening === undefined ? 0 : 1;
    let bytes = opening ?? 0;
    const live: Array<[Entry, HTMLCanvasElement]> = [];
    for (const entry of [...entries]) {
      const gl = entry.gl.deref();
      const canvas = entry.canvas.deref();
      if (!gl || !canvas) { forget(entry); continue; }
      if (entry.state !== 'restoring' && (entry.state !== 'live' || gl.isContextLost())) continue;
      contexts += 1;
      bytes += bytesOf(entry);
      if (entry.state === 'live' && entry !== opened) live.push([entry, canvas]);
    }
    if (contexts <= budget.contexts && bytes <= budget.bytes) return;
    live.sort((a, b) => a[0].seenAt - b[0].seenAt);
    for (const [entry, canvas] of live) {
      if (contexts <= budget.contexts && bytes <= budget.bytes) return;
      if (!isIdle(entry, canvas)) continue;
      const size = bytesOf(entry);
      if (release(entry)) { contexts -= 1; bytes -= size; }
    }
  }

  /**
   * Releases what left the page and keeps the rest inside the budget: an observer says nothing when a canvas already
   * out of sight is added or removed, or when a drawing buffer grows, so the page is asked.
   */
  const sweep = () => {
    for (const entry of [...entries]) {
      const canvas = entry.canvas.deref();
      if (!canvas) { forget(entry); continue; }
      if (canvas.isConnected) {
        entry.attached = true;
        entry.goneAt = null;
        // One that shows and is not back (moved within the page meanwhile, or the browser did not honour it) is asked again.
        if (entry.state === 'restoring' && now() - entry.askedAt >= RELEASE_AFTER_MS) entry.state = 'released';
        if (entry.state === 'released' && entry.onScreen) restore(entry);
        if (!entry.unwatch && entry.state === 'live' && isIdle(entry, canvas)) watchHidden(entry);
        continue;
      }
      if (!entry.attached) continue;
      entry.goneAt ??= now();
      if (now() - entry.goneAt >= RELEASE_AFTER_MS) release(entry);
    }
    enforce();
    for (const entry of entries) {
      const canvas = entry.canvas.deref();
      if (!canvas?.isConnected || !entry.observed || entry.onScreen) { entry.restingAt = null; continue; }
      const { top, left } = canvas.getBoundingClientRect();
      entry.restingAt = { top, left };
    }
  };

  /**
   * Watches a hidden canvas: one that still draws after the grace is a loop, and its draws stop reaching the GPU.
   * No closure here may hold the context: `unwatch` is kept by the guard, and would keep a disposed canvas alive.
   */
  const watchHidden = (entry: Entry) => {
    if (entry.unwatch || entry.state !== 'live') return;
    const context = entry.gl;
    const replaced = guardDraws(context.deref());
    entry.unwatch = () => {
      const gl = context.deref() as Record<string, unknown> | undefined;
      if (gl) for (const name of replaced) delete gl[name];
      entry.unwatch = null;
    };
  };
  const guardDraws = (gl: Gl | undefined): string[] => {
    const calls = gl as unknown as Record<string, unknown> | undefined;
    const replaced: string[] = [];
    if (!calls) return replaced;
    let since = now();
    let last = since;
    let skipping = false;
    for (const name of DRAW_CALLS) {
      const draw = calls[name];
      if (typeof draw !== 'function') continue;
      const own = Object.prototype.hasOwnProperty.call(calls, name);
      // A view that wrapped the call itself (a profiler) keeps its own wrapper.
      if (own) continue;
      replaced.push(name);
      calls[name] = function guarded(this: unknown, ...args: unknown[]) {
        const at = now();
        if (at - last > HIDDEN_DRAW_PAUSE_MS) { since = at; skipping = false; }
        last = at;
        if (skipping || at - since > HIDDEN_DRAW_GRACE_MS) { skipping = true; return undefined; }
        return (draw as (...values: unknown[]) => unknown).apply(this, args);
      };
    }
    return replaced;
  };

  const observer = new win.IntersectionObserver((records) => {
    for (const record of records) {
      const canvas = record.target as HTMLCanvasElement;
      const entry = known.get(canvas);
      if (!entry) continue;
      if (canvas.isConnected) entry.attached = entry.observed = true;
      entry.onScreen = record.isIntersecting;
      entry.restingAt = null;
      if (record.isIntersecting) {
        entry.seenAt = now();
        entry.shown = true;
        entry.unwatch?.();
        if (entry.state === 'released') restoreSoon(entry);
        continue;
      }
      if (canvas.isConnected && entry.shown) watchHidden(entry);
    }
    enforce();
  }, { rootMargin: NEAR_SCREEN });

  const track = (canvas: HTMLCanvasElement, gl: Gl) => {
    const entry: Entry = {
      canvas: new win.WeakRef(canvas),
      gl: new win.WeakRef(gl),
      samples: samplesOf(gl.getContextAttributes()),
      onScreen: false, shown: false, observed: false, restingAt: null, attached: canvas.isConnected, seenAt: now(), state: 'live', askedAt: 0, goneAt: null, unwatch: null,
    };
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) losers.set(gl, lose);
    known.set(canvas, entry);
    entries.add(entry);
    sweeping ??= setInterval(sweep, RELEASE_AFTER_MS / 2);
    // Without this a lost context can never come back, whether the host or the browser took it.
    listen.call(canvas, 'webglcontextlost', event => {
      event.preventDefault();
      if (entry.state !== 'leaving') return;
      entry.state = 'released';
      if (shows(entry)) restoreSoon(entry);
    });
    listen.call(canvas, 'webglcontextrestored', () => { entry.state = 'live'; enforce(); });
    observer.observe(canvas);
    enforce({ opened: entry });
  };

  // Who can draw again after a loss is known only from who asks to be told about it.
  const listen = prototype.addEventListener, unlisten = prototype.removeEventListener;
  const own = (['addEventListener', 'removeEventListener'] as const).map(name => [name, Object.getOwnPropertyDescriptor(prototype, name)] as const);
  const guardedListen = function addEventListener(this: HTMLCanvasElement, ...args: Parameters<typeof listen>) {
    const [type, run, how] = args;
    if (type === 'webglcontextrestored' && run) {
      const listeners = redraws.get(this) ?? new Set();
      redraws.set(this, listeners);
      // One that hears it once, or until a signal, may be gone when it counts: it does not vouch for the canvas.
      if (!(typeof how === 'object' && how && (how.once || how.signal))) listeners.add(run);
    }
    return listen.apply(this, args);
  };
  const guardedUnlisten = function removeEventListener(this: HTMLCanvasElement, ...args: Parameters<typeof unlisten>) {
    if (args[0] === 'webglcontextrestored') redraws.get(this)?.delete(args[1]);
    return unlisten.apply(this, args);
  };
  prototype.addEventListener = guardedListen as typeof listen;
  prototype.removeEventListener = guardedUnlisten as typeof unlisten;

  const isWebgl = (type: string) => type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl';
  const guarded = function getContext(this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    // Room first: past its own limit the browser drops the oldest context, on screen or not.
    if (isWebgl(type) && !known.has(this)) { try { enforce({ opening: bufferBytes(this, samplesOf(rest[0] as WebGLContextAttributes | undefined)) }); } catch { /* the browser decides, as without the guard */ } }
    const context = (native as (...args: unknown[]) => RenderingContext | null).call(this, type, ...rest);
    if (context && !known.has(this) && isWebgl(type)) {
      // The guard is an aid: a surprise in it never costs the view its context.
      try { track(this, context as Gl); } catch { /* the canvas goes unwatched */ }
    }
    return context;
  };
  prototype.getContext = guarded as typeof prototype.getContext;

  const guard: GpuGuard = {
    stats() {
      const stats: GpuGuardStats = { contexts: 0, bytes: 0, released: 0, paused: 0 };
      for (const entry of entries) {
        if (entry.state === 'leaving' || entry.state === 'released') stats.released += 1;
        else if (entry.gl.deref()?.isContextLost() === false) {
          stats.contexts += 1;
          stats.bytes += bytesOf(entry);
          if (entry.unwatch) stats.paused += 1;
        }
      }
      return stats;
    },
    uninstall() {
      if (prototype.getContext === (guarded as unknown)) prototype.getContext = native;
      if (prototype.addEventListener === (guardedListen as unknown) && prototype.removeEventListener === (guardedUnlisten as unknown)) {
        for (const [name, before] of own) {
          if (before) Object.defineProperty(prototype, name, before);
          else delete (prototype as unknown as Record<string, unknown>)[name];
        }
      }
      observer.disconnect();
      for (const entry of [...entries]) { entry.unwatch?.(); forget(entry); }
      delete holder[INSTALLED];
    },
  };
  holder[INSTALLED] = guard;
  return guard;
}
