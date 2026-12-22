import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { gpuBudget, HIDDEN_DRAW_GRACE_MS, installGpuGuard, RELEASE_AFTER_MS, type GpuBudget } from './gpuGuard';

const MB = 1024 * 1024;

// A guard looks after its page with a timer while it has canvases: every test ends its own.
let installed: Array<{ uninstall: () => void }> = [];
afterEach(() => { for (const guard of installed) guard.uninstall(); installed = []; });

/** A page with just enough canvas, WebGL and IntersectionObserver to watch what the guard does to them. */
function page(budget?: GpuBudget) {
  let clock = 0;
  const late = { loss: 0 };
  let notify: (records: Array<{ target: unknown; isIntersecting: boolean }>) => void = () => {};
  // Both events come in a later task, as in a browser.
  class Gl {
    lost = false;
    draws = 0;
    constructor(readonly canvas: Canvas) {}
    getExtension() {
      const { canvas } = this;
      return { loseContext: () => { this.lost = true; canvas.events.push('lost'); setTimeout(() => canvas.tell('webglcontextlost'), late.loss); },
        restoreContext: () => { assert.ok(canvas.kept, 'a context whose loss was not prevented can never be restored');
          setTimeout(() => { this.lost = false; canvas.events.push('restored'); canvas.tell('webglcontextrestored'); }, 0); } };
    }
    getContextAttributes() { return { antialias: true }; }
    isContextLost() { return this.lost; }
    drawArrays() { this.draws += 1; }
    clear() { this.draws += 1; }
  }
  class Canvas {
    width = 1000; height = 1000; isConnected = true; kept = false; gl: Gl | null = null;
    /** Where it sits on the page; null is `display: none`. */
    top: number | null = 5000;
    events: string[] = []; listeners: Array<[string, (event: { preventDefault: () => void }) => void]> = [];
    getContext(type: string) { return type.includes('webgl') ? (this.gl ??= new Gl(this)) : { kind: type }; }
    addEventListener(type: string, run: (event: { preventDefault: () => void }) => void, _how?: unknown) { this.listeners.push([type, run]); }
    removeEventListener(type: string, run: unknown) { this.listeners = this.listeners.filter(([name, own]) => name !== type || own !== run); }
    tell(type: string) { for (const [name, run] of this.listeners) if (name === type) run({ preventDefault: () => { this.kept = true; } }); }
    getClientRects() { return this.top === null || !this.isConnected ? [] : [this.getBoundingClientRect()]; }
    getBoundingClientRect() { const top = this.top ?? 0, size = this.top === null || !this.isConnected ? 0 : 500; return { top, left: 0, width: size, height: size, bottom: top + size, right: size }; }
  }
  const win = { HTMLCanvasElement: Canvas, WeakRef, navigator: {}, performance: { now: () => clock }, innerWidth: 1000, innerHeight: 800,
    IntersectionObserver: class { constructor(run: typeof notify) { notify = run; } observe() {} disconnect() {} } };
  const guard = installGpuGuard(win as never, { budget })!;
  installed.push(guard);
  return { win, guard, Canvas, late,
    /** What three.js does: it asks to be told when its context is back, then opens it. */
    open(top: number | null = 5000, { redraws = true, attached = true } = {}) {
      const canvas = new Canvas(); canvas.top = top; canvas.isConnected = attached;
      if (redraws) canvas.addEventListener('webglcontextrestored', () => undefined);
      canvas.getContext('webgl2'); return canvas; },
    see(canvas: Canvas, isIntersecting: boolean) { clock += 1; if (canvas.top !== null) canvas.top = isIntersecting ? 100 : 5000; notify([{ target: canvas, isIntersecting }]); },
    pass(ms: number) { clock += ms; } };
}

test('a phone and a small computer get a smaller 3D budget than a desktop', () => {
  const at = (deviceMemory: number | undefined, coarse: boolean) => gpuBudget({ navigator: { deviceMemory }, matchMedia: () => ({ matches: coarse }) } as never);
  assert.deepEqual(at(undefined, true), { contexts: 4, bytes: 128 * MB });
  assert.deepEqual(at(4, false), { contexts: 4, bytes: 128 * MB });
  assert.deepEqual(at(8, false), { contexts: 8, bytes: 512 * MB });
});

test('past its budget a page lets go of the 3D canvas seen longest ago, never one on screen, and brings it back when it shows', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { guard, open, see } = page({ contexts: 2, bytes: 1000 * MB });
    const [first, second, third] = [open(100), open(100), open(100)];
    see(first, true); see(second, true); see(third, true);
    assert.deepEqual(first.events, [], 'three canvases on screen all stay, over the budget or not');
    see(second, false); see(first, false);
    assert.deepEqual([first.events, second.events, third.events], [[], ['lost'], []], 'the one seen longest ago goes');
    assert.equal(guard.stats().contexts, 2);
    see(second, true);
    for (let at = 0; at < 3; at += 1) mock.timers.tick(1);
    assert.deepEqual(second.events, ['lost', 'restored']);
    assert.equal(guard.stats().contexts, 2);
    assert.deepEqual(first.events, ['lost'], 'the other hidden one makes room for it');
  } finally { mock.timers.reset(); }
});

test('large drawing buffers count against the budget, not only the number of canvases', () => {
  const { open, see } = page({ contexts: 8, bytes: 60 * MB });
  const [first, second] = [open(100), open(100)];
  see(first, true); see(first, false); see(second, true);
  assert.deepEqual(first.events, ['lost'], 'two 1000 x 1000 multisampled canvases take 92 MB');
  assert.deepEqual(second.events, []);
});

test('a canvas taken out of the page gives its GPU memory back, on screen or not, and one only moved keeps it', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { guard, open, see, pass } = page();
    const wait = (ms: number) => { for (let at = 0; at < ms; at += 500) { pass(500); mock.timers.tick(500); } };
    const [removed, scrolledAway, moved, detached] = [open(), open(), open(), open(5000, { attached: false })];
    for (const canvas of [removed, scrolledAway, moved]) see(canvas, true);
    see(scrolledAway, false);
    wait(0);
    removed.isConnected = false; scrolledAway.isConnected = false; moved.isConnected = false;
    wait(RELEASE_AFTER_MS / 2);
    moved.isConnected = true;
    wait(RELEASE_AFTER_MS * 2);
    assert.deepEqual([removed.events, scrolledAway.events, moved.events], [['lost'], ['lost'], []]);
    assert.deepEqual(detached.events, [], 'the view\'s own offscreen canvas was never in the page');
    assert.equal(guard.stats().released, 2);
  } finally { mock.timers.reset(); }
});

test('a loop that keeps drawing out of sight stops reaching the GPU until it shows again; separate renders go through', () => {
  const { open, see, pass } = page();
  const canvas = open();
  const gl = canvas.gl!;
  see(canvas, true); see(canvas, false);
  const frames = (ms: number) => { for (let at = 0; at < ms; at += 100) { pass(100); gl.drawArrays(); } };
  frames(HIDDEN_DRAW_GRACE_MS + 1000);
  const drawn = gl.draws;
  frames(2000);
  assert.equal(gl.draws, drawn, 'the loop no longer draws');
  pass(2000); gl.drawArrays();
  assert.equal(gl.draws, drawn + 1, 'one later render is not a loop');
  frames(HIDDEN_DRAW_GRACE_MS + 1000);
  see(canvas, true);
  const back = gl.draws; gl.drawArrays();
  assert.equal(gl.draws, back + 1, 'on screen every draw goes through');
  assert.equal(Object.hasOwn(gl, 'drawArrays'), false, 'the context is left as the browser made it');
});

test('canvases opened below the fold make room before the browser has to: the one on screen is never the one to go', () => {
  const { guard, open, see } = page({ contexts: 4, bytes: 1000 * MB });
  const shown = open(100);
  see(shown, true);
  const below = Array.from({ length: 8 }, () => { const canvas = open(); assert.ok(guard.stats().contexts <= 4); return canvas; });
  assert.deepEqual(shown.events, []);
  assert.deepEqual(below.map(canvas => canvas.events.length), [1, 1, 1, 1, 1, 0, 0, 0], 'the oldest unseen ones go first');
});

test('a canvas already on the screen is kept before the page was told that it shows', () => {
  const { open } = page({ contexts: 1, bytes: 1000 * MB });
  const [first, second] = [open(100), open(300)];
  assert.deepEqual([first.events, second.events], [[], []]);
});

test('a canvas scrolled into view is kept before the observer said so, and a new one is never handed over lost', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { open, see, pass } = page({ contexts: 2, bytes: 1000 * MB });
    const [first, second] = [open(100), open(100)];
    see(first, true); see(second, true); see(second, false);
    for (let at = 0; at < 3; at += 1) { pass(1000); mock.timers.tick(1000); }
    assert.deepEqual(second.events, []);
    second.top = 100;
    const third = open();
    assert.deepEqual([first.events, second.events, third.events], [[], [], []], 'over the budget, but nothing here can be spared yet');
    assert.equal(third.gl!.lost, false);
  } finally { mock.timers.reset(); }
});

test('a canvas on the screen by its box but cut off by a scroll container can be let go once it rests there', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { open, see, pass } = page({ contexts: 1, bytes: 1000 * MB });
    const [shown, cutOff] = [open(100), open(300)];
    see(shown, true); see(cutOff, false); cutOff.top = 300;
    for (let at = 0; at < 3; at += 1) { pass(1000); mock.timers.tick(1000); }
    assert.deepEqual([shown.events, cutOff.events], [[], ['lost']]);
  } finally { mock.timers.reset(); }
});

test('a canvas moved within the page while its context was on the way back still gets it back', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { open, see, pass } = page({ contexts: 1, bytes: 1000 * MB });
    const [first, second] = [open(100), open(100)];
    see(first, true); see(second, true); see(first, false);
    mock.timers.tick(1);
    see(first, true); first.isConnected = false;
    mock.timers.tick(1);
    first.isConnected = true;
    for (let at = 0; at < 3; at += 1) { pass(1000); mock.timers.tick(1000); }
    assert.deepEqual(first.events, ['lost', 'restored']);
  } finally { mock.timers.reset(); }
});

test('room for a large drawing buffer is made before it is allocated', () => {
  const { Canvas, open, see } = page({ contexts: 8, bytes: 60 * MB });
  const hidden = open(100);
  see(hidden, true); see(hidden, false);
  const make = Canvas.prototype.getContext;
  const next = new Canvas(); next.top = 100;
  let atAllocation: string[] = [];
  Object.defineProperty(next, 'gl', { get() { atAllocation = [...hidden.events]; return null; }, set() {} });
  make.call(next, 'webgl2');
  assert.deepEqual(atAllocation, ['lost']);
});

test('a context is asked back only after the browser reported its loss, however late, and asked again if it did not come', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { guard, late, open, see, pass } = page({ contexts: 1, bytes: 1000 * MB });
    late.loss = 300;
    const [first, second] = [open(100), open(100)];
    see(first, true); see(second, true); see(first, false);
    assert.deepEqual(first.events, ['lost']);
    see(first, true);
    mock.timers.tick(100);
    assert.deepEqual(first.events, ['lost'], 'the page does not know of the loss yet');
    for (let at = 0; at < 4; at += 1) { pass(100); mock.timers.tick(100); }
    assert.deepEqual(first.events, ['lost', 'restored']);
    assert.equal(guard.stats().contexts, 2, 'both are on screen');
  } finally { mock.timers.reset(); }
});

test('a canvas whose view stopped listening for the return is left alone in the page, and released once out of it', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { Canvas, open, see, pass } = page({ contexts: 1, bytes: 1000 * MB });
    const canvas = new Canvas(), again = () => undefined, once = new Canvas();
    canvas.addEventListener('webglcontextrestored', again); canvas.getContext('webgl2');
    canvas.removeEventListener('webglcontextrestored', again);
    once.addEventListener('webglcontextrestored', again, { once: true }); once.getContext('webgl2');
    see(open(100), true);
    assert.deepEqual([canvas.events, once.events], [[], []]);
    canvas.isConnected = once.isConnected = false;
    for (let at = 0; at < 4; at += 1) { pass(1000); mock.timers.tick(1000); }
    assert.deepEqual([canvas.events, once.events], [['lost'], ['lost']], 'their renderers were disposed of');
  } finally { mock.timers.reset(); }
});

test('a drawing buffer that grows, or a loop that never showed, is found without an event', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { open, see, pass } = page({ contexts: 8, bytes: 128 * MB });
    const [shown, hidden] = [open(100), open()];
    see(shown, true);
    const beat = (ms: number) => { for (let at = 0; at < ms; at += 100) { pass(100); hidden.gl!.drawArrays(); mock.timers.tick(100); } };
    beat(HIDDEN_DRAW_GRACE_MS + 2000);
    const drawn = hidden.gl!.draws;
    beat(2000);
    assert.equal(hidden.gl!.draws, drawn, 'the loop below the fold is paused');
    shown.width = 3000;
    mock.timers.tick(RELEASE_AFTER_MS);
    assert.deepEqual([shown.events, hidden.events], [[], ['lost']]);
  } finally { mock.timers.reset(); }
});

test('the view\'s own offscreen canvases, and those that could not draw themselves again, are never paused or let go', () => {
  const { open, see, pass } = page({ contexts: 1, bytes: 1 });
  const hidden = open(null), detached = open(5000, { attached: false }), plain = open(5000, { redraws: false }), shown = open(100);
  see(hidden, false); see(plain, true); see(plain, false); see(shown, true);
  for (let at = 0; at < HIDDEN_DRAW_GRACE_MS * 2; at += 100) { pass(100); hidden.gl!.drawArrays(); detached.gl!.drawArrays(); }
  assert.deepEqual([hidden.gl!.draws, detached.gl!.draws], [HIDDEN_DRAW_GRACE_MS * 2 / 100, HIDDEN_DRAW_GRACE_MS * 2 / 100]);
  assert.deepEqual([hidden.events, detached.events, plain.events], [[], [], []]);
});

test('a hidden canvas its view disposed of is not kept alive', async () => {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  const { guard, open, see } = page();
  const gone = (() => {
    const canvas = open();
    see(canvas, true); see(canvas, false);
    assert.equal(guard.stats().paused, 1);
    canvas.gl!.lost = true;
    canvas.isConnected = false;
    return new WeakRef(canvas);
  })();
  for (let at = 0; at < 10 && gone.deref(); at += 1) { await new Promise(resolve => setTimeout(resolve, 5)); collect(); }
  assert.equal(gone.deref(), undefined);
});

test('the guard is installed once, leaves 2D canvases alone and gives the browser\'s own getContext back', () => {
  const { win, guard, Canvas } = page();
  const guarded = Canvas.prototype.getContext, listen = Canvas.prototype.addEventListener;
  assert.equal(installGpuGuard(win as never), guard);
  assert.equal(Canvas.prototype.getContext, guarded);
  assert.deepEqual(new Canvas().getContext('2d'), { kind: '2d' });
  assert.equal(guard.stats().contexts, 0);
  guard.uninstall();
  assert.notEqual(Canvas.prototype.getContext, guarded);
  assert.notEqual(Canvas.prototype.addEventListener, listen);
});
