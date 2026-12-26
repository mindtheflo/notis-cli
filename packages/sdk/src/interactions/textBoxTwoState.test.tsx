import { dom } from '../ui/testDom';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { TEXT_BOX_FOLD_DELAY_MS, TEXT_BOX_SHRINKS_EVENT, TEXT_BOX_STATE_MS, textBoxOpen, useHeightFollowsState, useTextBoxTwoState } from './textBoxTwoState';

const doc = dom.window.document;
let wide = false;
let reduceMotion = false;
Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: (query: string) => ({
  matches: query.includes('1024px') ? wide : query.includes('prefers-reduced-motion') && reduceMotion,
  media: query, addEventListener: () => {}, removeEventListener: () => {} }) });

const later = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

test('a text box is open with the focus, while busy or while it holds a draft, at every width', () => {
  const rest = { focused: false, busy: false, hasDraft: false };
  assert.equal(textBoxOpen(rest), false, 'empty and without the focus: one line');
  assert.equal(textBoxOpen({ ...rest, focused: true }), true, 'the keyboard up');
  // Flo, 2026-12-04: "When there is a text in a reply field (chat or comment) don't collapse the field when it's not
  // selected (mobile and desktop)".
  assert.equal(textBoxOpen({ ...rest, hasDraft: true }), true, 'a draft never folds');
  assert.equal(textBoxOpen({ ...rest, busy: true }), true);
  // Every box waits and moves alike.
  assert.equal(TEXT_BOX_FOLD_DELAY_MS, 160);
  assert.equal(TEXT_BOX_STATE_MS, 200);
});

test('a field inside a comment pane (a shadow root) opens with the focus, stays open on its own buttons and folds after the focus left', async () => {
  wide = false;
  const host = doc.body.appendChild(doc.createElement('div'));
  const shadow = host.attachShadow({ mode: 'open' });
  const mount = shadow.appendChild(doc.createElement('div'));
  const outside = doc.body.appendChild(doc.createElement('button'));
  function Field({ hasDraft = false, hold = false, phoneOnly = true, send = 1 }: { hasDraft?: boolean; hold?: boolean; phoneOnly?: boolean; send?: number }) {
    const box = useTextBoxTwoState<HTMLDivElement>({ enabled: true, phoneOnly, hasDraft, hold, looksAgain: true,
      surfaceOf: holder => holder.querySelector<HTMLElement>('.pill') });
    return <div id="frame" {...box.bind}><div className="pill"><textarea id="field" /><button id="send" key={send} type="button">Send</button></div></div>;
  }
  const root = createRoot(mount);
  const state = () => shadow.getElementById('frame')!.getAttribute('data-composer-state');
  try {
    await act(async () => { root.render(<Field />); });
    assert.equal(state(), 'rest');
    await act(async () => { (shadow.getElementById('field') as HTMLElement).focus(); });
    assert.equal(state(), 'open', 'the focus is in the field: the page only sees the pane, the box sees its field');
    // A press on the box's own button moves the focus inside the box: no fold.
    await act(async () => { (shadow.getElementById('send') as HTMLElement).focus(); });
    await later(TEXT_BOX_FOLD_DELAY_MS + 40);
    assert.equal(state(), 'open');
    // The focus leaves the pane: one line again, a moment later.
    await act(async () => { outside.focus(); });
    assert.equal(state(), 'open', 'not before the delay');
    await later(TEXT_BOX_FOLD_DELAY_MS + 40);
    assert.equal(state(), 'rest');
    // A draft keeps the box open on a phone too, the focus gone; held (being sent) the box stays as it was.
    await act(async () => { root.render(<Field hasDraft />); });
    assert.equal(state(), 'open', 'a draft never folds');
    await act(async () => { root.render(<Field />); });
    assert.equal(state(), 'rest');
    await act(async () => { root.render(<Field hold />); });
    await act(async () => { (shadow.getElementById('field') as HTMLElement).focus(); });
    assert.equal(state(), 'rest', 'held while it sends');
    await act(async () => { root.render(<Field />); });
    assert.equal(state(), 'open');
    // The focus can go without a blur: the pressed Send button is taken away (or switched off) once the reply is
    // sent. The box looks again when the send ends and what it held changed, and folds.
    await act(async () => { (shadow.getElementById('send') as HTMLElement).focus(); });
    let blurs = 0;
    shadow.getElementById('frame')!.addEventListener('focusout', () => { blurs += 1; });
    await act(async () => { root.render(<Field hasDraft hold send={1} />); });
    await act(async () => { root.render(<Field hold send={2} />); });
    assert.equal(blurs, 0, 'the page said nothing');
    assert.notEqual(shadow.activeElement, shadow.getElementById('send'), 'and the focus is gone');
    assert.equal(state(), 'open', 'held while it sends');
    await act(async () => { root.render(<Field send={2} />); });
    await later(TEXT_BOX_FOLD_DELAY_MS + 40);
    assert.equal(state(), 'rest', 'sent: one line again, though no blur came');
    await act(async () => { root.unmount(); });
    // A computer: a phone-only box has one state and no attribute.
    wide = true;
    const computer = createRoot(mount);
    await act(async () => { computer.render(<Field hasDraft />); });
    assert.equal(state(), null);
    await act(async () => { (shadow.getElementById('field') as HTMLElement).focus(); });
    assert.equal(state(), null);
    await act(async () => { computer.unmount(); });
  } finally {
    wide = false;
    host.remove();
    outside.remove();
  }
});

test('the comment pane\'s own one-line fields take the two states on a phone, drawn from the attribute', () => {
  const pane = readFileSync(new URL('../ui/comments/CommentPane.tsx', import.meta.url), 'utf8');
  assert.match(pane, /useTextBoxTwoState<HTMLDivElement>\(\{ enabled: true, phoneOnly: true, hasDraft, looksAgain: true, surfaceOf: composeOf \}\)/);
  assert.match(pane, /<OwnTextBox className="nui-comment-compose-box"/, 'a reply where the host draws no box');
  assert.doesNotMatch(pane, /nui-comment-ask-answer/, 'a question has no field of its own: the reply box answers it');
  assert.match(pane, /data-swipe-dismiss="" \{\.\.\.box\.bind\}/, 'a swipe down puts the keyboard away there too');
  const css = readFileSync(new URL('../ui/toolkit.css', import.meta.url), 'utf8');
  const phone = css.slice(css.indexOf('/* Phone sizing (docs/portal-design-system.md, "Phone sizing")'));
  const block = phone.slice(phone.indexOf('@media (max-width: 1023px) {'), phone.indexOf('/* == section: calendar heatmap'));
  // At rest: 7px around a 36px line (50px), one line of text.
  assert.match(block, /\[data-composer-state\] > \.nui-comment-compose \{[^}]*padding: 7px 6px;[^}]*border-radius: 25px;/);
  // The height's move is given in the frame's whole measure: without border-box the padding would be added on top,
  // and the field would overshoot by 14px then snap.
  assert.match(block, /\[data-composer-state\] > \.nui-comment-compose \{ box-sizing: border-box;/);
  assert.match(block, /\[data-composer-state\] > \.nui-comment-compose > \.nui-comment-input:hover \{ min-height: 36px;/);
  assert.match(block, /\[data-composer-state="rest"\] > \.nui-comment-compose > \.nui-comment-input \{ height: 36px; max-height: 36px; overflow: hidden;\s+white-space: nowrap; \}/);
  // Open: the text takes the line, the buttons the next one, Send at its end.
  assert.match(block, /\[data-composer-state="open"\] > \.nui-comment-compose \{ flex-wrap: wrap; \}/);
  assert.match(block, /\[data-composer-state="open"\] > \.nui-comment-compose > \.nui-comment-input:hover \{ flex: 1 0 100%;/);
  assert.match(block, /\[data-composer-state="open"\] > \.nui-comment-compose > \.nui-comment-icon-btn:last-child \{ margin-inline-start: auto; \}/);
  assert.match(block, /\[data-composer-state\] > \.nui-comment-compose > \.nui-comment-icon-btn \{ width: 36px; min-width: 36px; height: 36px; \}/);
  // Nothing of it outside the phone block: a computer's fields are as before.
  assert.equal(css.split('[data-composer-state').length - 1, block.split('[data-composer-state').length - 1);
});

test('the height follows every change: a change of state, what the box holds growing, and a change while it moves', async () => {
  // The surface's natural height is `natural`; while an animation runs it shows `shown` instead, as a browser would.
  let natural = 44;
  let shown: number | null = null;
  const moves: { from: number; to: number; duration: number; cancelled: boolean; finish: () => void }[] = [];
  let observerCallback: ((entries: unknown[]) => void) | null = null;
  const saved = (globalThis as Record<string, unknown>).ResizeObserver;
  (globalThis as Record<string, unknown>).ResizeObserver = class {
    constructor(callback: (entries: unknown[]) => void) { observerCallback = callback; }
    observe() {}
    disconnect() {}
  };
  const mount = doc.body.appendChild(doc.createElement('div'));
  function Box({ state, photos = 0 }: { state: 'rest' | 'open' | null; photos?: number }) {
    const holder = React.useRef<HTMLDivElement>(null);
    useHeightFollowsState(holder, state);
    return <div ref={holder}><div id="surface">
      <span>text {Array.from({ length: photos }, (_, i) => <i key={i} />)}</span>
    </div></div>;
  }
  const root = createRoot(mount);
  const surface = () => doc.getElementById('surface') as HTMLElement;
  // What a list above the box hears, and the height the box shows as it hears it.
  const shrinks: { by: number; shown: number | null }[] = [];
  const onShrink = (event: Event) => { shrinks.push({ by: (event as CustomEvent<{ by: number }>).detail.by, shown }); };
  doc.addEventListener(TEXT_BOX_SHRINKS_EVENT, onShrink);
  // What the observer reports: the surface's one part, `part` px tall (or only wider, with the same height).
  let part = 20;
  const resized = (height: number) => { part = height; observerCallback?.([{ target: surface().firstElementChild, contentRect: { height } }]); };
  const proto = dom.window.HTMLElement.prototype;
  const measure = proto.getBoundingClientRect;
  let animated: HTMLElement | null = null;
  proto.getBoundingClientRect = function rect(this: HTMLElement) {
    if (this.parentElement?.id === 'surface') return { height: part } as DOMRect;
    if (this.id === 'surface') return { height: this === animated ? shown ?? natural : natural } as DOMRect;
    return measure.call(this);
  };
  const wire = () => {
    const element = surface();
    element.animate = ((frames: Keyframe[], options: KeyframeAnimationOptions) => {
      animated = element;
      const animation = { currentTime: 0, onfinish: null as null | (() => void), oncancel: null as null | (() => void),
        cancel() { move.cancelled = true; shown = null; animation.oncancel?.(); } };
      const move = { from: parseFloat(String(frames[0].height)), to: parseFloat(String(frames[1].height)),
        duration: Number(options.duration), cancelled: false, finish: () => { shown = null; animation.onfinish?.(); } };
      moves.push(move);
      shown = move.from;
      return animation as unknown as Animation;
    }) as HTMLElement['animate'];
  };
  try {
    await act(async () => { root.render(<Box state="rest" />); });
    wire();
    assert.equal(moves.length, 0, 'the first height is only remembered');
    // Rest to open: 44 to 92, from the height it had.
    natural = 92;
    await act(async () => { root.render(<Box state="open" />); });
    assert.deepEqual(moves.map(({ from, to }) => ({ from, to })), [{ from: 44, to: 92 }]);
    // The To pill (or a file) adds a line while it moves, shown at 60: the new move starts at 60, never at 44 or 92.
    shown = 60;
    natural = 116;
    resized(42);
    resized(44);
    assert.equal(moves[0].cancelled, false, 'a resize notification cannot change the measured layout during delivery');
    await later(12);
    assert.equal(moves.length, 2, 'coalesce both notifications in one frame');
    assert.equal(moves[0].cancelled, true);
    assert.deepEqual({ from: moves[1].from, to: moves[1].to }, { from: 60, to: 116 }, 'from the height on screen');
    assert.equal(moves[1].duration, TEXT_BOX_STATE_MS, 'a new end takes the whole time');
    // Settled, a file is added with no change of state: it moves too, from where it stood.
    moves[1].finish();
    natural = 140;
    resized(68);
    assert.equal(moves.length, 2, 'no synchronous animation from ResizeObserver');
    await later(12);
    assert.equal(moves.length, 3, 'a change of what it holds moves');
    assert.deepEqual({ from: moves[2].from, to: moves[2].to }, { from: 116, to: 140 });
    // A render or an observer call with nothing changed does not move it.
    moves[2].finish();
    await act(async () => { root.render(<Box state="open" />); });
    resized(68);
    assert.equal(moves.length, 3, 'nothing changed: no move');
    // ResizeObserver runs after the frame's animation callbacks. At that point the old
    // height must already be on screen, even though the box stayed open throughout.
    assert.deepEqual(shrinks, [], 'a box that grows pulls no list back');
    for (const [photos, from, to] of [[2, 140, 190], [1, 190, 165], [0, 165, 140]]) {
      shrinks.length = 0;
      natural = to;
      part = to - 72;
      const count: number = moves.length;
      act(() => { root.render(<Box state="open" photos={photos} />); });
      assert.equal(shown, from, 'the first paint starts at the previous height');
      assert.deepEqual(shrinks, to < from ? [{ by: from - to, shown: from }] : [], 'told before the paint, at the old height');
      const move: (typeof moves)[number] = moves[count];
      assert.equal(move.to, to);
      assert.equal(move.duration, TEXT_BOX_STATE_MS);
      resized(part);
      assert.equal(move.cancelled, false, 'no layout change during observer delivery');
      await later(12);
      assert.equal(moves.length, count + 1, 'a resize already measured in layout is not replayed next frame');
      move.finish();
    }
    // Editing a contenteditable can wrap a line without rendering its React owner.
    natural = 165;
    part = 93;
    surface().firstElementChild!.append('more text');
    await Promise.resolve();
    assert.equal(shown, 140, 'a DOM-only edit also starts before the first paint');
    moves.at(-1)!.finish();
    // A second edit just as the first move is ending must not reveal the new natural height for a frame.
    natural = 215;
    part = 143;
    act(() => { root.render(<Box state="open" photos={2} />); });
    shown = 209;
    natural = 190;
    part = 118;
    act(() => { root.render(<Box state="open" photos={1} />); });
    assert.equal(moves.at(-1)!.from, 209, 'retarget immediately from what the user sees');
    assert.equal(moves.at(-1)!.to, 190);
    moves.at(-1)!.finish();
    const beforeReduced = moves.length;
    reduceMotion = true;
    natural = 165;
    part = 93;
    act(() => { root.render(<Box state="open" />); });
    resized(part);
    await later(12);
    assert.equal(moves.length, beforeReduced, 'reduced motion goes straight to the new height');
    reduceMotion = false;
    // Focus can arrive before the keyboard announcement. Catch that in-flight
    // animation as well as observer and state changes while the dock is moving.
    natural = 120;
    act(() => { root.render(<Box state="rest" />); });
    const beforeRide = moves.length;
    doc.documentElement.setAttribute('data-keyboard-riding', '');
    doc.dispatchEvent(new dom.window.Event('notis-keyboard-ride'));
    assert.equal(moves.at(-1)?.cancelled, true);
    natural = 165;
    act(() => { root.render(<Box state="open" />); });
    resized(95);
    await later(12);
    assert.equal(moves.length, beforeRide, 'the viewport alone moves the composer');
    doc.documentElement.removeAttribute('data-keyboard-riding');
    // While it moves, a part that is only wider or narrower (the padding moving between the states) never restarts it.
    natural = 92;
    await act(async () => { root.render(<Box state="rest" />); });
    const moved = moves.length;
    resized(part);
    resized(part);
    assert.equal(moves.length, moved, 'a width change alone leaves the move alone');
    assert.equal(moves[moved - 1].cancelled, false);
    resized(84);
    await act(async () => { root.render(<Box state="rest" key="replacement" />); });
    await later(12);
    assert.equal(moves.length, moved, 'a queued entry from a detached box cannot animate its replacement');
    wire();
    natural = 50;
    part = 20;
    (surface().firstElementChild as HTMLElement).hidden = true;
    await Promise.resolve();
    assert.equal(shown, 92, 'hiding a control is measured before paint');
    act(() => { root.render(<Box state={null} key="replacement" />); });
    assert.equal(shown, null, 'switching to a one-state layout cancels its pending move');
    const disabled = moves.length;
    surface().firstElementChild!.append('more text');
    await Promise.resolve();
    assert.equal(moves.length, disabled, 'the disabled box no longer watches edits');
  } finally {
    await act(async () => { root.unmount(); });
    mount.remove();
    reduceMotion = false;
    (globalThis as Record<string, unknown>).ResizeObserver = saved;
    proto.getBoundingClientRect = measure;
  }
});

test('a focused phone dock exposes its second row before the keyboard announcement', async () => {
  const mount = doc.body.appendChild(doc.createElement('div'));
  mount.setAttribute('data-composer-dock', '');
  function Dock() {
    const box = useTextBoxTwoState({ enabled: true, hasDraft: false });
    return <div {...box.bind}><div><textarea /><button>Send</button></div></div>;
  }
  const root = createRoot(mount);
  try {
    await act(async () => root.render(<Dock />));
    const surface = mount.querySelector('div > div > textarea')!.parentElement!;
    surface.animate = () => { throw new Error('the resting height would clip Send'); };
    surface.getBoundingClientRect = () => ({ height: 92 } as DOMRect);
    await act(async () => mount.querySelector('textarea')!.focus());
    assert.equal(surface.parentElement!.dataset.composerState, 'open');
  } finally {
    await act(async () => root.unmount());
    mount.remove();
  }
});

test('revealing an unchanged box from React Activity skips synchronous layout measurement', async () => {
  const savedRO = (globalThis as Record<string, unknown>).ResizeObserver;
  (globalThis as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  const mount = doc.body.appendChild(doc.createElement('div'));
  let rectCalls = 0;
  const proto = dom.window.HTMLElement.prototype;
  const origMeasure = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function rect(this: HTMLElement) {
    if (this.id === 'act-surface' || this.parentElement?.id === 'act-surface') {
      rectCalls += 1;
      return { height: 44 } as DOMRect;
    }
    return origMeasure.call(this);
  };
  function Box() {
    const holder = React.useRef<HTMLDivElement>(null);
    useHeightFollowsState(holder, 'rest');
    return <div ref={holder}><div id="act-surface"><span>text</span></div></div>;
  }
  const root = createRoot(mount);
  try {
    await act(async () => { root.render(<React.Activity mode="visible"><Box /></React.Activity>); });
    assert.ok(rectCalls > 0, 'initial mount measures the surface');
    await act(async () => { root.render(<React.Activity mode="hidden"><Box /></React.Activity>); });
    rectCalls = 0;
    await act(async () => { root.render(<React.Activity mode="visible"><Box /></React.Activity>); });
    assert.equal(rectCalls, 0, 'Activity reveal with unchanged state and surface performs zero synchronous getBoundingClientRect reads');
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    (globalThis as Record<string, unknown>).ResizeObserver = savedRO;
    proto.getBoundingClientRect = origMeasure;
  }
});
