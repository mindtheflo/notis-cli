import { dom } from '../ui/testDom';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useCollectionInteractions } from './useCollectionInteractions';

const doc = dom.window.document;
const items = ['first', 'second'];
const OWNER_STATE = Symbol.for('notis.sdk.shortcut_collection_state');
const activeOwner = () => (globalThis as unknown as Record<symbol, { activeOwnerId: string | null } | undefined>)[OWNER_STATE]?.activeOwnerId ?? null;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('an ancestor restyled on every frame is checked once after the frame, never while the page writes', async () => {
  const shell = doc.body.appendChild(doc.createElement('div'));
  const mount = shell.appendChild(doc.createElement('div'));
  function Collection() {
    const collection = useCollectionInteractions({ items, getId: (id) => id, defaultActiveId: 'first', enableDragSelect: false });
    return <div {...collection.getContainerProps()}>{items.map((id) => <div key={id} {...collection.getItemProps(id)}>{id}</div>)}</div>;
  }
  const root = createRoot(mount);
  const computed = dom.window.getComputedStyle.bind(dom.window);
  let reads = 0;
  dom.window.getComputedStyle = ((element: Element, pseudo?: string | null) => { reads += 1; return computed(element, pseudo); }) as typeof dom.window.getComputedStyle;
  // A browser's frames: the check waits for one, then for the task after it is drawn.
  const frameApi = { request: dom.window.requestAnimationFrame, cancel: dom.window.cancelAnimationFrame };
  let frames = 0;
  dom.window.requestAnimationFrame = ((callback: FrameRequestCallback) => { frames += 1; return dom.window.setTimeout(() => callback(0), 4) as unknown as number; }) as typeof dom.window.requestAnimationFrame;
  dom.window.cancelAnimationFrame = ((id: number) => dom.window.clearTimeout(id)) as typeof dom.window.cancelAnimationFrame;
  try {
    await act(async () => root.render(<Collection />));
    const container = mount.firstElementChild as HTMLElement;
    await act(async () => { container.focus(); container.dispatchEvent(new dom.window.FocusEvent('focus')); container.dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })); });
    await settle();
    const owner = activeOwner();
    assert.ok(owner, 'the focused collection owns the keys');

    // A keyboard's move: the root's variables are written again and again within one frame.
    reads = 0;
    frames = 0;
    for (let index = 0; index < 12; index += 1) {
      doc.documentElement.style.setProperty('--notis-viewport-height', `${600 + index}px`);
      await Promise.resolve();
    }
    assert.equal(reads, 0, 'no computed style is read while the page is writing');
    await settle();
    assert.ok(reads > 0 && reads <= 8, `one check after the frame (${reads} ancestor reads)`);
    assert.equal(frames, 1, 'one frame asked for the twelve writes');
    assert.equal(activeOwner(), owner, 'a visible collection keeps the keys');

    // Hidden by an ancestor: released once the frame is drawn.
    shell.style.display = 'none';
    await settle();
    assert.equal(activeOwner(), null, 'a hidden collection gives the keys up');
  } finally {
    dom.window.getComputedStyle = computed as typeof dom.window.getComputedStyle;
    dom.window.requestAnimationFrame = frameApi.request;
    dom.window.cancelAnimationFrame = frameApi.cancel;
    await act(async () => root.unmount());
    shell.remove();
    doc.documentElement.style.removeProperty('--notis-viewport-height');
  }
});
