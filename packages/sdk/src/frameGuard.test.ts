import assert from 'node:assert/strict';
import test from 'node:test';

import { GROWTH_MAX, installFrameGuard, RUNAWAY_FRAMES, SAME_FRAME_MAX } from './frameGuard';

/** A window that runs its booked callbacks one frame at a time, with a clock that stands still. */
function page() {
  let next = 1;
  let pending = new Map<number, FrameRequestCallback>();
  const win = {
    requestAnimationFrame(callback: FrameRequestCallback) { const id = next++; pending.set(id, callback); return id; },
    cancelAnimationFrame(id: number) { if (!pending.delete(id)) gone.add(id); } };
  const warnings: string[] = [];
  const gone = new Set<number>();
  const guard = installFrameGuard(win as never, message => warnings.push(message))!;
  return { win, guard, warnings, waiting: () => pending.size,
    frame() { const run = pending; pending = new Map(); for (const [id, callback] of run) { if (gone.delete(id)) continue; callback(0); } } };
}

test('a loop that books itself twice per frame never doubles past the limit, then runs once per frame', () => {
  const { win, guard, warnings, waiting, frame } = page();
  let runs = 0;
  const tick = () => { runs += 1; win.requestAnimationFrame(tick); win.requestAnimationFrame(tick); };
  win.requestAnimationFrame(tick);
  let most = 0;
  for (let at = 0; at < 60; at += 1) { frame(); most = Math.max(most, waiting()); }
  assert.equal(most, SAME_FRAME_MAX, 'it would be 2^60 without the guard');
  assert.ok(runs < SAME_FRAME_MAX * (RUNAWAY_FRAMES + 10));
  const before = runs;
  for (let at = 0; at < 10; at += 1) frame();
  assert.equal(runs, before + 10, 'the runaway loop now runs once per frame');
  assert.ok(guard.held() > 0);
  assert.equal(warnings.length, 1, 'said once');
});

test('ordinary loops, many different callbacks and a debounce are never held back', () => {
  const { win, guard, waiting, frame } = page();
  let loops = 0;
  const loop = () => { loops += 1; win.requestAnimationFrame(loop); };
  loop();
  for (let at = 0; at < 100; at += 1) win.requestAnimationFrame(() => undefined);
  let synced = 0, id = 0;
  const sync = () => { synced += 1; };
  for (let at = 0; at < 100; at += 1) { win.cancelAnimationFrame(id); id = win.requestAnimationFrame(sync); }
  assert.equal(waiting(), 102);
  frame();
  assert.equal(synced, 1, 'the last booking of the debounce runs');
  frame(); frame();
  assert.equal(loops, 4);
  assert.equal(guard.held(), 0);
});

test('a loop of new closures that multiplies collapses too, whatever they look like and whoever calls whom', () => {
  type Win = ReturnType<typeof page>['win'];
  const loops: Array<[string, number, (win: Win, ran: () => void) => () => void]> = [
    ['one closure, twice', 1, (win, ran) => { const tick = () => { ran(); win.requestAnimationFrame(() => tick()); win.requestAnimationFrame(() => tick()); }; return tick; }],
    ['two closures written differently', 2, (win, ran) => { const tick = (_: number) => { ran(); win.requestAnimationFrame(t => tick(t)); win.requestAnimationFrame(time => tick(time)); }; return () => tick(0); }],
    ['two callbacks that call each other', 1, (win, ran) => { const a = () => { ran(); win.requestAnimationFrame(() => b()); win.requestAnimationFrame(() => b()); };
      const b = () => { ran(); win.requestAnimationFrame(() => a()); win.requestAnimationFrame(() => a()); }; return a; }],
    ['one closure, four times', 1, (win, ran) => { const tick = () => { ran(); for (let at = 0; at < 4; at += 1) win.requestAnimationFrame(() => tick()); }; return tick; }],
    ['twice, but only every other frame', 1, (win, ran) => { const tick = (n: number) => { ran(); for (let at = 0; at <= n % 2; at += 1) win.requestAnimationFrame(() => tick(n + 1)); }; return () => tick(0); }],
  ];
  for (const [name, perFrame, make] of loops) {
    const { win, guard, waiting, frame } = page();
    let runs = 0;
    win.requestAnimationFrame(make(win, () => { runs += 1; }));
    let most = 0;
    for (let at = 0; at < 40; at += 1) { frame(); most = Math.max(most, waiting()); }
    assert.ok(most <= GROWTH_MAX + 2, `${name}: ${most} waited at once; it would be 2^40 without the guard`);
    const before = runs;
    for (let at = 0; at < 10; at += 1) frame();
    assert.equal(runs, before + 10 * perFrame, name);
    assert.ok(guard.held() > 0);
  }
});

test('steady loops with one origin, a debounce among them, and a component tree that spreads over frames all run', () => {
  const { win, guard, frame } = page();
  let runs = 0, leaves = 0;
  win.requestAnimationFrame(() => {
    for (let at = 0; at < 150; at += 1) {
      const step = () => { runs += 1; if (at === 0) win.cancelAnimationFrame(win.requestAnimationFrame(() => step())); win.requestAnimationFrame(() => step()); };
      win.requestAnimationFrame(() => step());
    }
  });
  const mount = (depth: number) => { if (depth === 0) leaves += 1; else for (const _ of [0, 1]) win.requestAnimationFrame(() => mount(depth - 1)); };
  win.requestAnimationFrame(() => mount(8));
  for (let at = 0; at < 31; at += 1) frame();
  assert.equal(runs, 150 * 30);
  assert.equal(leaves, 256);
  assert.equal(guard.held(), 0);
});

test('hundreds of small loops written alike, and one frame that books hundreds of closures, all run', () => {
  const { win, guard, frame } = page();
  let runs = 0, measured = 0;
  const particle = () => { const step = () => { runs += 1; win.requestAnimationFrame(() => step()); }; step(); };
  for (let at = 0; at < 300; at += 1) particle();
  win.requestAnimationFrame(() => { for (let at = 0; at < 300; at += 1) win.requestAnimationFrame(() => { measured += 1; }); });
  for (let at = 0; at < 30; at += 1) frame();
  assert.equal(runs, 300 * 31);
  assert.equal(measured, 300);
  assert.equal(guard.held(), 0);
});

test('cancelling a dropped booking leaves the callbacks that do run alone, and every id is its own', () => {
  const { win, waiting } = page();
  const draw = () => undefined;
  const ids = Array.from({ length: SAME_FRAME_MAX + 2 }, () => win.requestAnimationFrame(draw));
  assert.equal(new Set(ids).size, ids.length);
  win.cancelAnimationFrame(ids[SAME_FRAME_MAX]!);
  assert.equal(waiting(), SAME_FRAME_MAX);
  win.cancelAnimationFrame(ids[0]!);
  assert.equal(waiting(), SAME_FRAME_MAX - 1);
});

test('a page whose animation frames run at once still works', () => {
  let runs = 0;
  const win = { requestAnimationFrame(callback: FrameRequestCallback) { callback(0); return 1; }, cancelAnimationFrame() {} };
  installFrameGuard(win as never, () => undefined);
  for (let at = 0; at < 40; at += 1) win.requestAnimationFrame(() => { runs += 1; });
  assert.equal(runs, 40);
});

test('it is installed once and gives the browser\'s own functions back', () => {
  const { win, guard } = page();
  const guarded = win.requestAnimationFrame;
  assert.equal(installFrameGuard(win as never), guard);
  assert.equal(win.requestAnimationFrame, guarded);
  guard.uninstall();
  assert.notEqual(win.requestAnimationFrame, guarded);
});
