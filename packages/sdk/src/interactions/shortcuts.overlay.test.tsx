import { dom } from '../ui/testDom';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ShortcutProvider } from './shortcuts';
import { useCollectionInteractions } from '../hooks/useCollectionInteractions';

const doc = dom.window.document;
const items = ['first', 'second'];

for (const provider of [true, false]) {
  test(`overlay keys reach their own handler without moving the background collection (${provider ? 'provider' : 'fallback'})`, async () => {
    const mount = doc.body.appendChild(doc.createElement('div'));
    const host = doc.body.appendChild(doc.createElement('div'));
    const shadow = host.attachShadow({ mode: 'open' });
    const moves: string[] = [];
    function Collection() {
      const collection = useCollectionInteractions({
        items, getId: id => id, defaultActiveId: 'first', enableDragSelect: false,
        onActiveIdChange: id => { if (id) moves.push(id); },
      });
      return <div {...collection.getContainerProps()}>{items.map(id =>
        <div key={id} {...collection.getItemProps(id)}>{id}</div>)}</div>;
    }
    const root = createRoot(mount);
    const press = async (target: HTMLElement, key: string) => {
      await act(async () => {
        target.focus();
        target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true }));
      });
    };
    try {
      await act(async () => root.render(provider ? <ShortcutProvider><Collection /></ShortcutProvider> : <Collection />));
      for (const parent of [doc.body, shadow]) {
        for (const variant of [
          { label: 'menu', setup: (el: HTMLElement) => el.setAttribute('role', 'menu') },
          { label: 'menubar', setup: (el: HTMLElement) => el.setAttribute('role', 'menubar') },
          { label: 'data-notis-keys="off"', setup: (el: HTMLElement) => { el.setAttribute('role', 'dialog'); el.setAttribute('data-notis-keys', 'off'); } },
        ]) {
          const overlay = parent.appendChild(doc.createElement('div'));
          variant.setup(overlay);
          overlay.tabIndex = -1;
          const received: string[] = [];
          overlay.addEventListener('keydown', event => {
            received.push(event.key);
            event.preventDefault();
          });
          // A pointer-opened menu or dialog initially focuses its container, before an item or field has focus.
          for (const key of ['ArrowDown', 'ArrowUp', 'j', 'k', 'Enter', 'Escape']) await press(overlay, key);
          assert.deepEqual(moves, [], `${variant.label} in ${parent === shadow ? 'shadow root' : 'document'} keeps the Manager selection`);
          assert.deepEqual(received, ['ArrowDown', 'ArrowUp', 'j', 'k', 'Enter', 'Escape']);
          overlay.remove();
        }
      }
      await press(mount.querySelector<HTMLElement>('[data-notis-collection-item-id]')!, 'ArrowDown');
      assert.deepEqual(moves, ['second'], 'ordinary collection navigation still works after the overlay closes');
    } finally {
      await act(async () => root.unmount());
      mount.remove();
      host.remove();
    }
  });
}
