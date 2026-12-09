import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { KeyboardEngine, KeyboardEngineCore } from '../engine';
import type { ActionRef } from '../../words';
import { ListReader } from './ListReader';
import { Row } from './Row';
import { SWIPE_BUTTON_PX } from './rowSwipe';

const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'http://localhost/list' });
class FakeResizeObserver { observe() {} disconnect() {} }
const globals: Record<string, unknown> = {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  ShadowRoot: dom.window.ShadowRoot, Document: dom.window.Document, KeyboardEvent: dom.window.KeyboardEvent,
  MouseEvent: dom.window.MouseEvent, ResizeObserver: FakeResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
  Event: dom.window.Event, PopStateEvent: dom.window.PopStateEvent,
  requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0) as unknown as number,
  cancelAnimationFrame: (id: number) => clearTimeout(id),
};
// A touch phone: swipe actions and the hold menu only exist there (PHONE_TOUCH_QUERY).
let phone = true;
Object.defineProperty(dom.window, 'matchMedia', {
  configurable: true,
  value: (query: string) => ({ matches: phone && query.includes('pointer: coarse'), media: query,
    addEventListener() {}, removeEventListener() {} }),
});
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const doc = dom.window.document;

interface Item { id: string; title: string; paused: boolean }
const ITEMS: Item[] = [
  { id: 'a', title: 'Morning brief', paused: false },
  { id: 'b', title: 'Weekly report', paused: true },
];

let root: Root | null = null;
async function mount(node: ReactNode) {
  if (root) await act(async () => { root!.unmount(); });
  doc.body.innerHTML = '<div id="root"></div>';
  dom.window.history.replaceState(null, '', '/list');
  root = createRoot(doc.getElementById('root')!);
  await act(async () => {
    root!.render(<KeyboardEngine host="preview" locale="en" platform="mac" engine={new KeyboardEngineCore()} document={doc} strict>
      {node}</KeyboardEngine>);
  });
}

function touch(target: Element, type: string, x: number, y = 10) {
  const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
  const point = { clientX: x, clientY: y, identifier: 1, target };
  Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [point] });
  target.dispatchEvent(event);
  return event;
}

async function swipe(target: Element, from: number, to: number) {
  await act(async () => {
    touch(target, 'touchstart', from);
    for (let x = from; x >= to; x -= 20) touch(target, 'touchmove', x);
    touch(target, 'touchmove', to);
  });
  await act(async () => { touch(target, 'touchend', to); });
}

function setup(runs: string[], extra: Partial<Parameters<typeof ListReader<Item>>[0]> = {}) {
  const actions: ActionRef<Item>[] = [
    { id: 'pause', appliesTo: (item) => !item.paused, run: (items) => { runs.push(`pause:${items[0]!.id}`); } },
    { id: 'resume', appliesTo: (item) => item.paused, run: (items) => { runs.push(`resume:${items[0]!.id}`); } },
    { id: 'delete', run: (items) => { runs.push(`delete:${items[0]!.id}`); } },
  ];
  return (
    <ListReader<Item> items={ITEMS} openInUrl={false} actions={actions} swipeActions={['pause', 'resume', 'delete']}
      row={(item) => <Row title={item.title} />} onOpen={(item) => { if (item) runs.push(`open:${item.id}`); }} {...extra} />
  );
}

const row = (id: string) => doc.querySelector<HTMLElement>(`.nui-row[data-nui-item="${id}"]`)!;

test('a swipe left opens the row on the buttons that apply to it, delete last', async () => {
  const runs: string[] = [];
  await mount(setup(runs));
  await swipe(row('a'), 300, 200);
  assert.equal(row('a').getAttribute('data-swiped'), '');
  const labels = [...row('a').querySelectorAll('.nui-row-swipe-btn')].map((button) => button.textContent);
  assert.deepEqual(labels, ['Pause', 'Delete']);
  assert.equal(row('a').style.transform, `translate3d(${-2 * SWIPE_BUTTON_PX}px, 0, 0)`);
  // A touch on another row only closes the open one; the next swipe opens it. The paused row offers Resume instead.
  await act(async () => { touch(row('b'), 'touchstart', 300); touch(row('b'), 'touchend', 300); });
  assert.equal(row('a').style.transform, '');
  await swipe(row('b'), 300, 200);
  const other = [...row('b').querySelectorAll('.nui-row-swipe-btn')].map((button) => button.textContent);
  assert.deepEqual(other, ['Resume', 'Delete']);
});

test('a tap on a revealed button runs it on that row and closes the row', async () => {
  const runs: string[] = [];
  await mount(setup(runs));
  await swipe(row('a'), 300, 200);
  const del = row('a').querySelector<HTMLButtonElement>('.nui-row-swipe-btn[data-last]')!;
  await act(async () => { touch(del, 'touchstart', 350); touch(del, 'touchend', 350); del.click(); });
  assert.deepEqual(runs, ['delete:a']);
  assert.equal(row('a').style.transform, '');
});

test('a short slow swipe springs back and opens nothing; a swipe right is left to the page', async () => {
  const runs: string[] = [];
  await mount(setup(runs));
  // A slow finger: each move lands 80ms after the last, so no flick opens the row.
  const realNow = performance.now.bind(performance);
  let clock = realNow();
  performance.now = () => (clock += 80);
  try { await swipe(row('a'), 300, 270); } finally { performance.now = realNow; }
  assert.equal(row('a').style.transform, '');
  await act(async () => {
    touch(row('a'), 'touchstart', 100);
    touch(row('a'), 'touchmove', 200);
    touch(row('a'), 'touchend', 200);
  });
  assert.equal(row('a').style.transform, '');
  // A closing row keeps its buttons under it while it slides back (320 ms), then lets them go.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 360)); });
  assert.equal(row('a').hasAttribute('data-swiped'), false);
  assert.deepEqual(runs, []);
});

test('without swipeActions rows never move', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { swipeActions: undefined }));
  await swipe(row('a'), 300, 100);
  assert.equal(row('a').hasAttribute('data-swiped'), false);
  assert.equal(row('a').querySelector('.nui-row-swipe'), null);
});

test('rows swipe once the list arrives after loading, also from a button in the row', async () => {
  const runs: string[] = [];
  let show: (items: Item[]) => void = () => {};
  function Late() {
    const [items, setItems] = useState<Item[]>([]);
    show = setItems;
    return setup(runs, { items, loading: items.length === 0 });
  }
  await mount(<Late />);
  await act(async () => { show(ITEMS); });
  const more = row('a').querySelector('.nui-row-more') ?? row('a');
  await swipe(more, 300, 200);
  assert.equal(row('a').getAttribute('data-swiped'), '');
  assert.equal(row('a').style.transform, `translate3d(${-2 * SWIPE_BUTTON_PX}px, 0, 0)`);
});

function pointer(target: Element, type: string, x = 40, y = 10) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(event, 'pointerType', { value: 'touch' });
  target.dispatchEvent(event);
}

test('press and hold opens the row menu with Select; the next tap still opens a row', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { holdAction: 'menu', selectable: true }));
  const title = row('a').querySelector('.nui-row-title') ?? row('a');
  await act(async () => { pointer(title, 'pointerdown'); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
  const items = [...doc.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim());
  assert.ok(items.includes('Select'), `the held row's menu offers Select (got ${items.join(', ')})`);
  assert.ok(row('a').hasAttribute('data-held'), 'the held row stays lit while its menu is open');
  assert.equal(row('a').hasAttribute('data-cursor'), false, 'a hold puts no keyboard cursor on the row');
  await act(async () => { pointer(title, 'pointerup'); (title as HTMLElement).click(); });
  assert.deepEqual(runs.filter((entry) => entry.startsWith('open:')), [], 'the click that ends the hold opens nothing');
  // A tap on the held row while its menu is open only closes the menu.
  await act(async () => { pointer(title, 'pointerdown'); pointer(title, 'pointerup'); (title as HTMLElement).click(); });
  assert.deepEqual(runs.filter((entry) => entry.startsWith('open:')), [], 'a tap on the held row opens nothing');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
  assert.equal(doc.querySelectorAll('[role="menuitem"]').length, 0, 'that tap closed the menu');
  assert.equal(row('a').hasAttribute('data-held'), false, 'the row is no longer lit once its menu closed');
  const other = row('b').querySelector('.nui-row-title') ?? row('b');
  await act(async () => { pointer(other, 'pointerdown'); pointer(other, 'pointerup'); (other as HTMLElement).click(); });
  assert.deepEqual(runs.filter((entry) => entry.startsWith('open:')), ['open:b']);
});

test('the lift that ends a press and hold picks nothing in the menu it opened, even an item under the finger', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { holdAction: 'menu', selectable: true }));
  const title = row('a').querySelector('.nui-row-title') ?? row('a');
  await act(async () => { pointer(title, 'pointerdown'); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
  const openItem = () => [...doc.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent?.trim() === 'Open') as HTMLElement;
  assert.ok(openItem(), 'the held row’s menu is open');
  // On a phone the menu rises under the finger: the click of its lift lands on an item.
  await act(async () => { pointer(openItem(), 'pointerup'); openItem().click(); });
  assert.deepEqual(runs.filter((entry) => entry.startsWith('open:')), [], 'the lift opened nothing');
  assert.ok(openItem(), 'and the menu is still open');
  // A new tap on the item is an ordinary one.
  await act(async () => { pointer(openItem(), 'pointerdown'); pointer(openItem(), 'pointerup'); openItem().click(); });
  assert.deepEqual(runs.filter((entry) => entry.startsWith('open:')), ['open:a'], 'a fresh tap on Open opens the row');
});

test('with a mouse or on a wider screen rows never swipe', async () => {
  const runs: string[] = [];
  phone = false;
  try {
    await mount(setup(runs));
    await swipe(row('a'), 300, 100);
    assert.equal(row('a').hasAttribute('data-swiped'), false);
  } finally { phone = true; }
});
