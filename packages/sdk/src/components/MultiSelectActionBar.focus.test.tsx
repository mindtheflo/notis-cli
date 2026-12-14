import { dom } from '../ui/testDom';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { MultiSelectActionBar, type MultiSelectAction } from './MultiSelectActionBar';

const win = dom.window as unknown as Window & typeof globalThis;
const doc = win.document;
Object.defineProperty(globalThis, 'HTMLButtonElement', { configurable: true, writable: true, value: win.HTMLButtonElement });
Object.defineProperty(globalThis, 'PointerEvent', { configurable: true, writable: true, value: win.MouseEvent });
win.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof win.matchMedia;

const actions: MultiSelectAction[] = [{ id: 'archive', label: 'Archive', shortcut: 'E', onRun: () => {} }];

/** A row to come back to and a bar for one selection, cleared by its own button or Escape. */
function mount() {
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  let select: (n: number) => void = () => {};
  function Harness() {
    const [count, setCount] = useState(2);
    select = setCount;
    return (
      <>
        <button type="button" data-row="">Row</button>
        <MultiSelectActionBar selectedCount={count} actions={actions} shortcutsEnabled
          onClearSelection={() => setCount(0)} clearLabel="Clear selection" />
      </>
    );
  }
  const root = createRoot(host);
  act(() => root.render(<Harness />));
  const row = doc.querySelector('[data-row]') as HTMLButtonElement;
  const clear = () => doc.querySelector('[data-notis-bulk-clear]') as HTMLButtonElement | null;
  return { row, clear, select: (n: number) => act(() => select(n)), unmount: () => { act(() => root.unmount()); host.remove(); } };
}

test('Escape in the bar clears the selection and puts focus back on the row it came from', () => {
  const view = mount();
  view.row.focus();
  act(() => view.clear()!.focus());
  assert.equal(doc.activeElement, view.clear());
  act(() => { view.clear()!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  assert.equal(view.clear(), null, 'the bar is gone');
  assert.equal(doc.activeElement, view.row);
  view.unmount();
});

test('a click on Clear that never focuses it (Safari) returns to where focus was, never a row from an earlier selection', () => {
  const view = mount();
  view.row.focus();
  act(() => { view.clear()!.dispatchEvent(new win.MouseEvent('pointerdown', { bubbles: true })); view.clear()!.click(); });
  assert.equal(doc.activeElement, view.row);
  // A later selection made with the focus nowhere does not send focus back to that old row.
  view.row.blur();
  view.select(3);
  act(() => { view.clear()!.dispatchEvent(new win.MouseEvent('pointerdown', { bubbles: true })); view.clear()!.click(); });
  assert.notEqual(doc.activeElement, view.row);
  view.unmount();
});

test('clicking Clear while a menu field holds focus (the Later menu) keeps the row from before it', () => {
  const view = mount();
  const menu = doc.createElement('div');
  menu.setAttribute('role', 'dialog');
  const field = doc.createElement('input');
  menu.appendChild(field);
  doc.body.appendChild(menu);
  // Focus went row -> bar -> the menu's field, as H then the Later menu does.
  view.row.focus();
  act(() => view.clear()!.focus());
  field.focus();
  act(() => { view.clear()!.dispatchEvent(new win.MouseEvent('pointerdown', { bubbles: true })); view.clear()!.click(); });
  assert.equal(doc.activeElement, view.row);
  menu.remove();
  view.unmount();
});
