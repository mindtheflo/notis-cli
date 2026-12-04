import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { elementsAtPoint, startTouchDrag } from './touchDrag';
import { useReorder, type ReorderChange } from './useReorder';

const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'http://localhost/' });
const globals: Record<string, unknown> = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  ShadowRoot: dom.window.ShadowRoot,
  Document: dom.window.Document,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const doc = dom.window.document;

function makeTouchList(touches: Array<{ identifier: number; clientX: number; clientY: number }>): TouchList {
  return {
    length: touches.length,
    item: (index: number) => touches[index] ?? null,
  } as unknown as TouchList;
}

function dispatchWindowTouch(type: 'touchmove' | 'touchend' | 'touchcancel', id: number, x: number, y: number): Event {
  const ev = new dom.window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'touches', {
    value: type === 'touchmove' ? makeTouchList([{ identifier: id, clientX: x, clientY: y }]) : makeTouchList([]),
  });
  Object.defineProperty(ev, 'changedTouches', {
    value: makeTouchList([{ identifier: id, clientX: x, clientY: y }]),
  });
  dom.window.dispatchEvent(ev);
  return ev;
}

test('startTouchDrag cancels on immediate scroll swipe, stays inert on hold-without-move, and drags after hold+move', async () => {
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const events: string[] = [];

  // 1. Immediate swipe before holdMs cancels immediately (preserves scroll/swipe).
  startTouchDrag(
    { currentTarget: host, nativeEvent: { target: host, touches: makeTouchList([{ identifier: 1, clientX: 50, clientY: 50 }]) } } as never,
    {
      holdMs: 30,
      onStart: () => { events.push('start-1'); return 'Card A'; },
      onMove: () => { events.push('move-1'); },
      onDrop: () => { events.push('drop-1'); },
    },
  );
  const swipeEv = dispatchWindowTouch('touchmove', 1, 50, 75);
  assert.equal(swipeEv.defaultPrevented, false, 'early scroll move is never preventDefault-ed');
  dispatchWindowTouch('touchend', 1, 50, 75);
  assert.equal(events.length, 0);

  // 2. Hold still past holdMs and release without moving does not engage drag (preserves multi-select hold).
  startTouchDrag(
    { currentTarget: host, nativeEvent: { target: host, touches: makeTouchList([{ identifier: 2, clientX: 50, clientY: 50 }]) } } as never,
    {
      holdMs: 30,
      onStart: () => { events.push('start-2'); return 'Card A'; },
      onMove: () => { events.push('move-2'); },
      onDrop: () => { events.push('drop-2'); },
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 45));
  dispatchWindowTouch('touchend', 2, 50, 50);
  assert.equal(events.length, 0);

  // 3. Hold still past holdMs, then move >= 6px lifts ghost, prevents native scroll, and drops on release.
  startTouchDrag(
    { currentTarget: host, nativeEvent: { target: host, touches: makeTouchList([{ identifier: 3, clientX: 50, clientY: 50 }]) } } as never,
    {
      holdMs: 30,
      onStart: () => { events.push('start-3'); return 'Card A'; },
      onMove: (x, y) => { events.push(`move-3:${x},${y}`); },
      onDrop: (x, y) => { events.push(`drop-3:${x},${y}`); },
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 45));
  const smallEv = dispatchWindowTouch('touchmove', 3, 52, 50);
  assert.equal(smallEv.defaultPrevented, true, 'armed touch locks out native scroll immediately');
  assert.equal(doc.querySelector('[data-notis-touch-drag-ghost]'), null, 'tiny jitter does not lift yet');

  const liftEv = dispatchWindowTouch('touchmove', 3, 50, 120);
  assert.equal(liftEv.defaultPrevented, true);
  assert.equal(doc.querySelector('[data-notis-touch-drag-ghost]')?.textContent, 'Card A');

  dispatchWindowTouch('touchend', 3, 50, 140);
  assert.equal(doc.querySelector('[data-notis-touch-drag-ghost]'), null, 'ghost cleaned up on drop');
  assert.deepEqual(events, ['start-3', 'move-3:50,120', 'drop-3:50,140']);

  host.remove();
});

test('elementsAtPoint uses ShadowRoot.elementsFromPoint when queried inside Shadow DOM', () => {
  const host = doc.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  const inner = doc.createElement('div');
  shadow.appendChild(inner);
  doc.body.appendChild(host);

  (shadow as ShadowRoot & { elementsFromPoint: (x: number, y: number) => Element[] }).elementsFromPoint = () => [inner];
  assert.deepEqual(elementsAtPoint(shadow, 10, 10), [inner]);
  host.remove();
});

test('useReorder reorders items via touch hold+drag inside a ShadowRoot', async () => {
  const host = doc.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  const mountNode = doc.createElement('div');
  shadow.appendChild(mountNode);
  doc.body.appendChild(host);

  const changes: Array<ReorderChange<{ id: string; title: string }>> = [];
  function List() {
    const [items, setItems] = useState([
      { id: 'a', title: 'Alpha' },
      { id: 'b', title: 'Beta' },
      { id: 'c', title: 'Gamma' },
    ]);
    const reorder = useReorder({
      items,
      getId: (item) => item.id,
      onReorder: (change) => {
        changes.push(change);
        setItems(change.ids.map((id) => items.find((it) => it.id === id)!));
      },
    });
    return (
      <div>
        {reorder.items.map((item) => (
          <div key={item.id} data-nui-item={item.id} {...reorder.getItemProps(item.id)} data-test-row={item.id}>
            {item.title}
          </div>
        ))}
      </div>
    );
  }

  let root: Root | null = createRoot(mountNode);
  await act(async () => { root!.render(<List />); });

  const rowA = shadow.querySelector<HTMLElement>('[data-test-row="a"]')!;
  const rowC = shadow.querySelector<HTMLElement>('[data-test-row="c"]')!;
  rowC.getBoundingClientRect = () => ({
    top: 100, bottom: 140, left: 0, right: 200, width: 200, height: 40, x: 0, y: 100, toJSON() {},
  });
  (shadow as ShadowRoot & { elementsFromPoint: (x: number, y: number) => Element[] }).elementsFromPoint =
    (_x, y) => (y >= 100 && y <= 140 ? [rowC] : [rowA]);

  try {
    await act(async () => {
      const start = new dom.window.Event('touchstart', { bubbles: true, cancelable: true });
      Object.defineProperty(start, 'touches', { value: makeTouchList([{ identifier: 7, clientX: 50, clientY: 20 }]) });
      rowA.dispatchEvent(start);
    });
    await new Promise((resolve) => setTimeout(resolve, 290));
    await act(async () => {
      dispatchWindowTouch('touchmove', 7, 50, 130);
    });
    await act(async () => {
      dispatchWindowTouch('touchend', 7, 50, 130);
    });

    assert.equal(changes.length, 1);
    assert.deepEqual(changes[0]!.ids, ['b', 'c', 'a']);
  } finally {
    await act(async () => { root?.unmount(); root = null; });
    host.remove();
  }
});
