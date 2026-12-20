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

async function tap(id: string) {
  const title = row(id).querySelector<HTMLElement>('.nui-row-title')!;
  await act(async () => { pointer(title, 'pointerdown'); pointer(title, 'pointerup'); title.click(); });
}

test('holding a row starts selection and subsequent taps toggle whole rows until the last one is cleared', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { selectable: true, holdAction: 'select' }));
  await act(async () => { pointer(row('a'), 'pointerdown'); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 550)); });
  // WebKit can end a hold without a synthetic click. The next tap must still count.
  await act(async () => { pointer(row('a'), 'pointerup'); });
  assert.equal(row('a').getAttribute('aria-selected'), 'true');
  await tap('b');
  assert.equal(row('b').getAttribute('aria-selected'), 'true');
  assert.equal(row('a').getAttribute('aria-selected'), 'true');
  await tap('a');
  await tap('b');
  assert.deepEqual(runs, []);
  assert.equal(doc.querySelector('[data-has-selection]'), null);
  await tap('a');
  assert.deepEqual(runs, ['open:a']);
});

async function hold(id: string) {
  const title = row(id).querySelector<HTMLElement>('.nui-row-title')!;
  await act(async () => { pointer(title, 'pointerdown'); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 550)); });
  await act(async () => { pointer(title, 'pointerup'); title.click(); });
}

test('phone rows have no dots, one hold selects and a mouse still opens during selection', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { selectable: true, holdAction: 'select' }));
  assert.ok(!doc.querySelector('.nui-row-more'), 'no visible More button or reserved slot');
  await hold('a');
  assert.equal(row('a').getAttribute('aria-selected'), 'true');
  assert.ok(!doc.querySelector('[role="menu"]'));
  assert.ok(!doc.querySelector('.nui-row-more'), 'no visible More button or reserved slot');
  await swipe(row('a'), 310, 5);
  assert.deepEqual(runs, [], 'selecting disarms swipe actions');
  await tap('b');
  assert.equal(row('b').getAttribute('aria-selected'), 'true');
  await act(async () => {
    row('a').dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }));
    row('a').click();
  });
  assert.deepEqual(runs, ['open:a']);
  assert.equal(doc.querySelector('[data-has-selection]'), null);
});

test('a selected row keeps its own actions on a second hold, with no row dots', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { selectable: true, holdAction: 'select' }));
  await hold('b');
  await hold('b');
  const menu = [...doc.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const resume = menu.find((entry) => entry.textContent?.trim() === 'Resume');
  assert.ok(resume);
  assert.ok(menu.some((entry) => entry.textContent?.trim() === 'Deselect'));
  assert.ok(!menu.some((entry) => entry.textContent?.trim() === 'Pause'));
  assert.deepEqual(runs, []);
  await act(async () => { resume.click(); });
  assert.deepEqual(runs, ['resume:b']);
});

test('a single hold replaces the visible More button and includes Select on a normal phone list', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { selectable: true }));
  assert.ok(!doc.querySelector('.nui-row-more'), 'no visible More button or reserved slot');
  await hold('b');
  const menu = [...doc.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  assert.ok(menu.some(entry => entry.textContent?.trim() === 'Resume'));
  assert.ok(!menu.some(entry => entry.textContent?.trim() === 'Pause'));
  const select = menu.find(entry => entry.textContent?.trim() === 'Select');
  assert.ok(select);
  await act(async () => { select.click(); });
  assert.equal(row('b').getAttribute('aria-selected'), 'true');
  await tap('a');
  assert.equal(row('a').getAttribute('aria-selected'), 'true');
  assert.deepEqual(runs, []);
});

test('a nonselectable phone row opens its actions on hold and keeps keyboard and assistive access', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { selectable: false }));
  await hold('a');
  assert.ok(row('a').hasAttribute('data-held'));
  assert.ok(!doc.querySelector('.nui-row-more'), 'no visible More button or reserved slot');
  assert.deepEqual(runs, []);
  await mount(setup(runs, { selectable: true }));
  await act(async () => {
    row('a').dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'F10', shiftKey: true }));
  });
  assert.ok(row('a').hasAttribute('data-held'));
  await mount(setup(runs, { selectable: true }));
  await act(async () => { row('b').querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click(); });
  assert.ok(row('b').hasAttribute('data-held'));
  assert.deepEqual(runs, []);
});

test('a scroll, cancellation, disabled row or nested control cannot start a phone selection', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { selectable: true, isDisabled: item => item.id === 'b',
    row: item => <Row title={item.title} trailing={<button type="button" onClick={() => runs.push('button')}>Play</button>} /> }));
  await act(async () => {
    pointer(row('a'), 'pointerdown');
    pointer(row('a'), 'pointermove', 40, 26);
    pointer(row('a'), 'pointerup');
    pointer(row('a'), 'pointerdown');
    pointer(row('a'), 'pointercancel');
  });
  const button = row('a').querySelector<HTMLButtonElement>('.nui-row-trail button')!;
  await act(async () => { pointer(button, 'pointerdown'); await new Promise((resolve) => setTimeout(resolve, 550)); });
  await act(async () => { pointer(button, 'pointerup'); button.click(); });
  await hold('b');
  assert.ok(!doc.querySelector('[data-has-selection], [role="menu"]'));
  assert.deepEqual(runs, ['button']);
});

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
  const item = (label: string) => [...doc.querySelectorAll('[role="menuitem"]')].find((entry) => entry.textContent?.trim() === label) as HTMLElement;
  assert.ok(item('Pause'), 'the held row’s menu is open');
  // The menu can rise under the finger: the click of its lift lands on an item.
  await act(async () => { pointer(item('Pause'), 'pointerup'); item('Pause').click(); });
  assert.deepEqual(runs, [], 'the lift ran nothing');
  assert.ok(item('Pause'), 'and the menu is still open');
  // A new tap on the item is an ordinary one.
  await act(async () => { pointer(item('Pause'), 'pointerdown'); pointer(item('Pause'), 'pointerup'); item('Pause').click(); });
  assert.deepEqual(runs, ['pause:a'], 'a fresh tap on an item runs it');
});

test('a held row opens an iOS context menu: the list blurs around the raised row, a Liquid Glass card starts at Select', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { selectable: true }));
  await hold('a');
  const menu = doc.querySelector<HTMLElement>('.nui-menu[data-nui-lift]');
  assert.ok(menu, 'the menu is the lifted glass card');
  assert.equal(menu.getAttribute('data-nui-phone'), 'menu', 'a card at the row, never a sheet');
  assert.equal(doc.querySelectorAll('.nui-phone-veil[data-nui-phone-veil="lift"] .nui-lift-pane').length, 4,
    'four blurred panes leave the held row sharp');
  assert.ok(doc.querySelector('.nui-lift-ring'), 'a ring raises the row');
  assert.ok(row('a').hasAttribute('data-nui-lifted'));
  const labels = [...menu.querySelectorAll('[role="menuitem"]')].map((entry) => entry.textContent?.trim());
  assert.equal(labels[0], 'Select', 'Select comes first');
  assert.ok(!labels.includes('Open'), 'a tap opens the row: the held menu does not repeat Open');
  assert.equal(row('a').getAttribute('aria-selected'), 'false', 'a hold alone selects nothing');
  assert.deepEqual(runs, []);
});

test('a held row that moves or leaves closes its menu, and a row with nothing to offer leaves the hold to the tap', async () => {
  const runs: string[] = [];
  await mount(setup(runs, { selectable: true }));
  await hold('a');
  assert.ok(doc.querySelector('.nui-menu[data-nui-lift]'), 'the menu is open');
  // The list reorders or loads under the veil: the raised row is no longer where its window is.
  const moved = { top: 120, left: 0, right: 390, bottom: 164, width: 390, height: 44, x: 0, y: 120, toJSON() {} };
  row('a').getBoundingClientRect = () => moved as DOMRect;
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  assert.equal(doc.querySelector('.nui-menu[data-nui-lift]'), null, 'the menu closed rather than lift another row');
  assert.equal(row('a').hasAttribute('data-nui-lifted'), false);

  // No selection and no action that applies: a hold opens nothing and the next tap still opens the row.
  await mount(setup(runs, { selectable: false, actions: [{ id: 'resume', appliesTo: (item: Item) => Boolean(item.paused),
    run: (items: Item[]) => { runs.push(`resume:${items[0]!.id}`); } }] }));
  await hold('a');
  assert.equal(doc.querySelector('[role="menu"]'), null, 'nothing to offer, no menu');
  assert.equal(row('a').hasAttribute('data-held'), false);
  // The keyboard's menu key holds nothing either.
  await act(async () => {
    row('a').dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'F10', shiftKey: true }));
  });
  assert.equal(row('a').hasAttribute('data-held'), false, 'Shift+F10 on a row with nothing to offer holds nothing');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 750)); });
  await tap('a');
  assert.deepEqual(runs, ['open:a'], 'the next tap opens the row');
});

test('with a mouse or on a wider screen rows never swipe', async () => {
  const runs: string[] = [];
  phone = false;
  try {
    await mount(setup(runs));
    assert.ok(row('a').querySelector('button.nui-row-more'), 'desktop keeps its action button');
    await swipe(row('a'), 300, 100);
    assert.equal(row('a').hasAttribute('data-swiped'), false);
  } finally { phone = true; }
});

test('explicit touchDraggable and onTouchDragStart stay active alongside holdAction=menu on touch iPads', async () => {
  const runs: string[] = [];
  const touchDrags: string[] = [];
  await mount(
    <ListReader
      items={ITEMS}
      getId={(item) => item.id}
      label="Skills"
      listId="skills-drag"
      swipeActions={['pause', 'delete']}
      holdAction="menu"
      touchDraggable={() => true}
      onTouchDragStart={(dragged) => { touchDrags.push(dragged.map((item) => item.id).join(',')); }}
      actions={[
        { id: 'pause', label: 'Pause', run: (items) => { runs.push(`pause:${items[0]!.id}`); } },
        { id: 'delete', label: 'Delete', tone: 'danger', run: (items) => { runs.push(`delete:${items[0]!.id}`); } },
      ]}
      row={(item) => <Row title={item.title} />}
      onOpen={(item) => { if (item) runs.push(`open:${item.id}`); }}
    />,
  );
  await act(async () => { touch(row('a'), 'touchstart', 100, 10); });
  assert.deepEqual(touchDrags, ['a'], 'touch drag handler fires even when holdAction=menu is active');
});

test('on a hybrid iPad (fine primary pointer + coarse touch), rows keep swipe actions and the hover More button', async () => {
  const runs: string[] = [];
  const prevMatchMedia = dom.window.matchMedia;
  Object.defineProperty(dom.window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query === '(any-pointer: coarse)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  try {
    await mount(setup(runs));
    assert.ok(row('a').querySelector('button.nui-row-more'), 'trackpad/mouse keeps the row More button');
    await swipe(row('a'), 300, 180);
    assert.equal(row('a').hasAttribute('data-swiped'), true, 'finger swipe still opens trailing buttons');
  } finally {
    Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: prevMatchMedia });
  }
});

test('the lifted row veil (.nui-lift-pane) dims softly without backdrop-filter blur', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../toolkit.css', import.meta.url), 'utf8');
  const paneRule = css.match(/\.nui-lift-pane\s*\{[^}]*\}/)?.[0] ?? '';
  assert.ok(paneRule.includes('background: rgb(0 0 0 / .12)'), '.nui-lift-pane softly dims around the held row');
  assert.doesNotMatch(paneRule, /backdrop-filter\s*:\s*blur/i, '.nui-lift-pane omits backdrop-filter blur');
});
