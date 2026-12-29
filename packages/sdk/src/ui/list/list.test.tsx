import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { KeyboardEngine, KeyboardEngineCore, ShortcutScope } from '../engine';
import { Pagination, Switch } from '../blocks/blocks';
import { Tabs, stepTab, type TabItem } from '../blocks/Tabs';
import { useShortcuts } from '../engine/hooks';
import { focusInside, keymapDef } from '../period/viewHelpers';
import { ActionError, w } from '../../words';
import { NotisProvider } from '../../provider';
import type { NotisRuntime } from '../../runtime';
import { ActionToast, PHONE_TOAST_QUERY } from '../actions/ActionToast';
import { ACTION_TOAST_MS, failedItemsWords } from '../actions/actionWords';
import { availableActions, resolveActions } from '../actions/useActions';
import { useToast, type ToastController } from '../actions/useToast';
import {
  FIRST_ROWS, LIST_DRAG_TYPE, LIST_READER_WORDS, ListReader, rankActions, successorOf, type ListReaderApi, type ListReaderProps, type OpenChangeReason, type OpenChangeVerdict,
  type ReaderCtx,
} from './ListReader';
import { Row, RowMore, STAR_WORDS, StarMark, StatusIcon, formatReaderAgo, formatRowAgo, formatRowTime, statusGroup } from './Row';
import { IDLE_ROW_STATE } from './rowState';
import { PhoneReaderContext, useReaderMenuItems } from './readerMenu';
import { chooseFit } from './SelectionBar';
import { EMPTY_SELECTION, rangeBetween, selectionReducer } from './useSelection';
import { READER_EDGE_PX, READER_SWIPE_PX, readerSwipe, swipeOwnedByContent } from './readerSwipe';
import { PHONE_WIDTH } from '../layout/phoneWidth';

const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'http://localhost/space' });
/** Every observer that watches something now, to say that a pane was folded or unfolded. */
const watching = new Set<() => void>();
class FakeResizeObserver {
  constructor(private readonly said: () => void) {}
  observe() { watching.add(this.said); }
  disconnect() { watching.delete(this.said); }
}
const globals: Record<string, unknown> = {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  ShadowRoot: dom.window.ShadowRoot, Document: dom.window.Document, KeyboardEvent: dom.window.KeyboardEvent,
  MouseEvent: dom.window.MouseEvent, ResizeObserver: FakeResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
  Event: dom.window.Event, PopStateEvent: dom.window.PopStateEvent,
  requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0) as unknown as number,
  cancelAnimationFrame: (id: number) => clearTimeout(id),
};
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const doc = dom.window.document;

function codeFor(key: string): string {
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  return key;
}

async function press(key: string, extra: { shift?: boolean; meta?: boolean; repeat?: boolean; up?: boolean } = {}) {
  const init = {
    key, code: codeFor(key), shiftKey: !!extra.shift, metaKey: !!extra.meta, repeat: !!extra.repeat,
    bubbles: true, cancelable: true, composed: true,
  };
  const target = doc.activeElement ?? doc.body;
  await act(async () => {
    target.dispatchEvent(new dom.window.KeyboardEvent('keydown', init));
    if (extra.up !== false) target.dispatchEvent(new dom.window.KeyboardEvent('keyup', init));
  });
}

async function click(element: Element, extra: { shift?: boolean; meta?: boolean } = {}) {
  const init = { bubbles: true, cancelable: true, button: 0, shiftKey: !!extra.shift, metaKey: !!extra.meta };
  await act(async () => {
    element.dispatchEvent(new dom.window.MouseEvent('mousedown', init));
    element.dispatchEvent(new dom.window.MouseEvent('mouseup', init));
    element.dispatchEvent(new dom.window.MouseEvent('click', init));
  });
}

interface Ticket { id: string; title: string; done?: boolean }
const TICKETS: Ticket[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: `Ticket ${id.toUpperCase()}` }));

let root: Root | null = null;
let engine: KeyboardEngineCore;

async function mount(node: ReactNode) {
  if (root) await act(async () => { root!.unmount(); });
  doc.body.innerHTML = '<div id="root"></div>';
  dom.window.localStorage.clear();
  // Outside a Space the open id lives in the page URL: start each test on a clean one.
  dom.window.history.replaceState(null, '', '/space');
  engine = new KeyboardEngineCore();
  root = createRoot(doc.getElementById('root')!);
  const render = async (next: ReactNode) => {
    await act(async () => {
      root!.render(<KeyboardEngine host="preview" locale="en" platform="mac" engine={engine} document={doc} strict>{next}</KeyboardEngine>);
    });
  };
  await render(node);
  return render;
}

function list(props: Partial<ListReaderProps<Ticket>> = {}) {
  return (
    <ListReader<Ticket>
      items={TICKETS}
      row={(ticket) => <Row title={ticket.title} />}
      reader={(ticket, ctx) => <article id="reader" data-mode={ctx.mode}>{ticket.title}</article>}
      {...props}
    />
  );
}

/** A reader that shows the item, then `extra` under it (controls that use the reader ctx). */
function readerWith(extra: (ticket: Ticket, ctx: ReaderCtx<Ticket>) => ReactNode): ListReaderProps<Ticket>['reader'] {
  return (ticket, ctx) => <><article id="reader" data-mode={ctx.mode}>{ticket.title}</article>{extra(ticket, ctx)}</>;
}

const q = (selector: string) => doc.querySelector<HTMLElement>(selector);
const cursorId = () => q('.nui-row[data-cursor]')?.getAttribute('data-nui-item') ?? null;
const selectedIds = () => [...doc.querySelectorAll('.nui-row[data-selected]')].map((row) => row.getAttribute('data-nui-item'));

// ---- pure ----

test('successorOf: the next remaining row, else the previous one, else none', () => {
  assert.equal(successorOf(['a', 'b', 'c'], ['a', 'c'], 'b'), 'c');
  assert.equal(successorOf(['a', 'b', 'c'], ['a'], 'b'), 'a');
  assert.equal(successorOf(['a', 'b', 'c'], ['a', 'b'], 'c'), 'b');
  assert.equal(successorOf(['a'], [], 'a'), null);
  assert.equal(successorOf(['a', 'b', 'c'], ['a', 'c'], 'b', 'previous'), 'a', 'travelling back: the previous row');
  assert.equal(successorOf(['a', 'b', 'c'], ['b', 'c'], 'a', 'previous'), 'b', 'at the top: the next one');
});

test('selection reducer: shift ranges grow and shrink from the anchor, select all, clear', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(rangeBetween(ids, 'd', 'b'), ['b', 'c', 'd']);
  let state = selectionReducer(EMPTY_SELECTION, { type: 'activate', id: 'b' });
  state = selectionReducer(state, { type: 'range', ids, cursor: 'b', id: 'd' });
  assert.deepEqual([...state.selected].sort(), ['b', 'c', 'd']);
  // Shift+J/K from the anchor: grows, then shrinks back.
  let step = selectionReducer(EMPTY_SELECTION, { type: 'navigate', id: 'b' });
  step = selectionReducer(step, { type: 'extendStep', ids, cursor: 'b', next: 'c' });
  step = selectionReducer(step, { type: 'extendStep', ids, cursor: 'c', next: 'd' });
  assert.deepEqual([...step.selected].sort(), ['b', 'c', 'd']);
  step = selectionReducer(step, { type: 'extendStep', ids, cursor: 'd', next: 'c' });
  assert.deepEqual([...step.selected].sort(), ['b', 'c']);
  // A range keeps what was selected outside it.
  let kept = selectionReducer(EMPTY_SELECTION, { type: 'toggle', id: 'e' });
  kept = selectionReducer(kept, { type: 'activate', id: 'a' });
  kept = selectionReducer(kept, { type: 'range', ids, cursor: 'a', id: 'b' });
  assert.deepEqual([...kept.selected].sort(), ['a', 'b', 'e']);
  const all = selectionReducer(kept, { type: 'selectAll', ids });
  assert.equal(all.selected.size, 5);
  assert.equal(selectionReducer(all, { type: 'clear' }).selected.size, 0);
  const pruned = selectionReducer(all, { type: 'prune', ids: ['a', 'b'] });
  assert.deepEqual([...pruned.selected].sort(), ['a', 'b']);
});

// ---- list keys ----

test('J/K: a fresh press wraps, a held key stops at the edge', async () => {
  await mount(list({ reader: undefined }));
  assert.equal(cursorId(), null);
  await press('j');
  assert.equal(cursorId(), 'a', 'J with no cursor lands on the first row');
  await press('k');
  assert.equal(cursorId(), 'd', 'a fresh K on the first row wraps to the last');
  await press('j');
  assert.equal(cursorId(), 'a', 'a fresh J on the last row wraps to the first');
  await press('j', { up: false });
  await press('j', { repeat: true, up: false });
  await press('j', { repeat: true, up: false });
  assert.equal(cursorId(), 'd');
  await press('j', { repeat: true, up: false });
  assert.equal(cursorId(), 'd', 'a held J stops on the last row');
  await press('j');
});

test('wrap={false}: J stops on the last row', async () => {
  await mount(list({ reader: undefined, wrap: false }));
  for (let i = 0; i < 6; i += 1) await press('j');
  assert.equal(cursorId(), 'd');
});

test('two lists on one page do not clash on J/K (one shortcut owner each)', async () => {
  await mount(
    <>
      <ListReader<Ticket> items={TICKETS} row={(t) => <Row title={t.title} />} listId="one" />
      <ListReader<Ticket> items={TICKETS} row={(t) => <Row title={t.title} />} listId="two" />
    </>,
  );
  assert.equal(doc.querySelectorAll('.nui-lr').length, 2);
});

// ---- row states ----

test('row states: cursor, open and selected land on the row element; a lone Row draws its own', async () => {
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} } }));
  await press('j');
  await press('Enter');
  const first = q('[data-nui-item="a"]')!;
  assert.ok(first.hasAttribute('data-cursor'));
  assert.ok(first.hasAttribute('data-open'));
  assert.equal(first.getAttribute('aria-selected'), 'false');
  await press('x');
  assert.ok(first.hasAttribute('data-selected'));
  assert.equal(first.getAttribute('aria-selected'), 'true');
  assert.equal(q('[data-nui-item="a"] .nui-row-check')!.getAttribute('aria-checked'), 'true');
  assert.ok(q('.nui-lr')!.hasAttribute('data-has-selection'));

  if (root) await act(async () => { root!.unmount(); });
  root = null;
  doc.body.innerHTML = '<div id="lone"></div>';
  const lone = createRoot(doc.getElementById('lone')!);
  await act(async () => {
    lone.render(<Row title="Alone" state={{ ...IDLE_ROW_STATE, cursor: true, selected: true }} />);
  });
  const row = q('#lone .nui-row')!;
  assert.ok(row.hasAttribute('data-cursor'));
  assert.ok(row.hasAttribute('data-selected'));
  assert.ok(!row.hasAttribute('data-open'));
  await act(async () => { lone.unmount(); });
});

test('row links: each row names the page it opens, for the desktop link menu; itemHref overrides, controlled lists opt in', async () => {
  const href = (id: string) => q(`[data-nui-item="${id}"]`)!.getAttribute('data-notis-href');
  await mount(list());
  assert.equal(href('b'), '/space?open=b');
  await mount(list({ itemHref: (ticket) => (ticket.id === 'c' ? null : `/tickets/${ticket.id}`) }));
  assert.equal(href('a'), '/tickets/a');
  assert.equal(href('c'), null);
  await mount(list({ open: null, onOpenChange: () => {} }));
  assert.equal(href('a'), null);
  await mount(list({ openInUrl: false }));
  assert.equal(href('a'), null);
});

// ---- selection ----

test('selection keys: X toggles, Shift+J extends, Mod+A selects all, Esc clears', async () => {
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} } }));
  await press('j');
  await press('x');
  assert.deepEqual(selectedIds(), ['a']);
  await press('j', { shift: true });
  await press('j', { shift: true });
  assert.deepEqual(selectedIds(), ['a', 'b', 'c']);
  await press('k', { shift: true });
  assert.deepEqual(selectedIds(), ['a', 'b']);
  await press('a', { meta: true });
  assert.deepEqual(selectedIds(), ['a', 'b', 'c', 'd']);
  assert.ok(q('.nui-selbar'), 'the bar shows while something is selected');
  assert.equal(q('.nui-sb-count')!.textContent, '4 selected');
  await press('Escape');
  assert.deepEqual(selectedIds(), []);
  assert.equal(q('.nui-selbar'), null);
});

test('clicks: Shift-click selects a range from the anchor, Mod-click toggles', async () => {
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} } }));
  await click(q('[data-nui-item="b"]')!, { meta: true });
  assert.deepEqual(selectedIds(), ['b']);
  await click(q('[data-nui-item="d"]')!, { shift: true });
  assert.deepEqual(selectedIds(), ['b', 'c', 'd']);
  await click(q('[data-nui-item="c"]')!, { meta: true });
  assert.deepEqual(selectedIds(), ['b', 'd']);
});

test('not selectable without a bulk action: X does nothing and rows have no checkbox', async () => {
  await mount(list());
  await press('j');
  await press('x');
  assert.deepEqual(selectedIds(), []);
  assert.equal(q('.nui-row-check'), null);
  assert.equal(q('[data-part="select-all"]'), null, 'no select-all either');
});

test('a list that cannot select keeps the checkbox room before its tabs, so they line up with one that can', async () => {
  const tabs = { role: 'filter' as const, items: [{ id: 'open', label: 'Open' }], value: 'open', onChange: () => {} };
  await mount(list({ tabs }));
  const slot = q('.nui-tabrow .nui-lr-check[data-reserved]');
  assert.ok(slot, 'the room is kept');
  assert.equal(slot!.getAttribute('aria-hidden'), 'true');
  await mount(list({ tabs, actions: ['complete'], handlers: { complete: () => {} } }));
  assert.equal(q('.nui-lr-check[data-reserved]'), null, 'a selectable list shows its checkbox there instead');
});

// ---- select all ----

const selectAll = () => q('[data-part="select-all"]')!;

test('select all: the toolbar checkbox (a toolbar of its own without a title) selects every row, then clears', async () => {
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} } }));
  assert.ok(q('.nui-lr-toolbar > [data-part="select-all"]'), 'a list with no title still gets the checkbox');
  assert.equal(selectAll().getAttribute('role'), 'checkbox');
  assert.equal(selectAll().getAttribute('aria-checked'), 'false');
  assert.equal(selectAll().getAttribute('data-state'), 'none');
  assert.equal(selectAll().getAttribute('aria-label'), 'Select all');
  await click(selectAll());
  assert.deepEqual(selectedIds(), ['a', 'b', 'c', 'd']);
  assert.equal(selectAll().getAttribute('aria-checked'), 'true');
  assert.equal(selectAll().getAttribute('aria-label'), 'Clear selection');
  assert.equal(q('.nui-sb-count')!.textContent, '4 selected', 'every row is loaded: nothing more to say');
  await click(selectAll());
  assert.deepEqual(selectedIds(), []);
  assert.equal(selectAll().getAttribute('aria-checked'), 'false');
});

test('select all: a partial selection shows mixed, and a click selects the rest', async () => {
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} } }));
  await press('j');
  await press('x');
  assert.equal(selectAll().getAttribute('aria-checked'), 'mixed');
  assert.equal(selectAll().getAttribute('data-state'), 'partial');
  await click(selectAll());
  assert.deepEqual(selectedIds(), ['a', 'b', 'c', 'd']);
  await press('a', { meta: true });
  assert.equal(selectAll().getAttribute('aria-checked'), 'true', 'Mod+A and the checkbox agree');
});

test('long lists: the first rows (through the open one) draw at once, the rest on the next frame, also when rows arrive later', async () => {
  const frames: FrameRequestCallback[] = [];
  const realFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (fn: FrameRequestCallback) => frames.push(fn);
  try {
    const many: Ticket[] = Array.from({ length: FIRST_ROWS * 3 }, (_, i) => ({ id: `t${i}`, title: `Ticket ${i}` }));
    const drawn = () => doc.querySelectorAll('.nui-row').length;
    const render = await mount(list({ items: many, open: `t${FIRST_ROWS + 9}` }));
    assert.equal(drawn(), FIRST_ROWS + 10);
    await act(async () => { frames.splice(0).forEach((fn) => fn(0)); });
    assert.equal(drawn(), many.length);

    await render(list({ items: [] }));
    await render(list({ items: many }));
    assert.equal(drawn(), FIRST_ROWS);
    await act(async () => { frames.splice(0).forEach((fn) => fn(0)); });
    assert.equal(drawn(), many.length);
  } finally {
    globalThis.requestAnimationFrame = realFrame;
  }
});

test('select all: pending and disabled rows stay out, and more rows to load are named', async () => {
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} }, isPending: (t) => t.id === 'b',
    isDisabled: (t) => t.id === 'c', hasMore: true, onLoadMore: () => {} }));
  await click(selectAll());
  assert.deepEqual(selectedIds(), ['a', 'd']);
  assert.equal(selectAll().getAttribute('aria-checked'), 'true');
  assert.equal(q('.nui-sb-count')!.textContent, '2 selected · more not loaded');
});

test('select all: only the rows a local search keeps; controlled selection goes through onSelectedChange', async () => {
  const changes: string[][] = [];
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} }, selected: [],
    onSelectedChange: (ids) => { changes.push([...ids]); } }));
  await click(selectAll());
  assert.deepEqual(changes.at(-1), ['a', 'b', 'c', 'd']);
  assert.deepEqual(selectedIds(), [], 'the page owns the selection');
});

test('select all: before the title or the tabs, in table and tiles too; disabled on an empty list', async () => {
  const props = { actions: ['complete'] as const, handlers: { complete: () => {} } };
  await mount(list({ ...props, title: { text: 'Inbox', count: 4 } }));
  assert.equal(selectAll().nextElementSibling?.className, 'nui-lr-title');
  await mount(list({ ...props, tabs: { role: 'filter', items: [{ id: 'open', label: 'Open' }], value: 'open', onChange: () => {} } }));
  assert.ok(q('.nui-tabrow [data-part="select-all"]'), 'it leads the tab row');
  await mount(list({ ...props, layout: 'table', row: (t) => <td>{t.title}</td> }));
  await click(selectAll());
  assert.equal(doc.querySelectorAll('[data-nui-item][data-selected]').length, 4);
  await mount(list({ ...props, layout: 'tiles', renderTile: (t) => ({ title: t.title }) }));
  await click(selectAll());
  assert.equal(doc.querySelectorAll('[data-nui-item][data-selected]').length, 4);
  await mount(list({ ...props, items: [] }));
  assert.ok(selectAll().hasAttribute('disabled'), 'it keeps its room while the list is empty');
});

// ---- selection bar actions ----

test('selection bar: E runs Complete on the selection, the toast counts, the cursor moves off removed rows', async () => {
  let items = [...TICKETS];
  const ran: string[][] = [];
  const props = () => list({
    items,
    actions: ['complete', 'archive'],
    handlers: {
      complete: (done: Ticket[]) => { ran.push(done.map((t) => t.id)); },
    },
  });
  const render = await mount(props());
  await press('j');
  await press('x');
  await press('j', { shift: true });
  assert.deepEqual(selectedIds(), ['a', 'b']);
  const buttons = [...doc.querySelectorAll('.nui-sb-btn')].map((b) => b.getAttribute('data-action'));
  assert.deepEqual(buttons, ['complete', 'clear'], 'archive has no handler, so it is hidden');
  await press('e');
  assert.deepEqual(ran, [['a', 'b']]);
  assert.equal(q('.nui-toast')!.textContent, '2 items completed.');
  assert.deepEqual(selectedIds(), [], 'an E action clears the selection');
  // The Space filters done items out: the cursor goes to the next remaining row.
  items = items.filter((t) => t.id !== 'a' && t.id !== 'b');
  await render(props());
  assert.equal(cursorId(), 'c');
});

test('selection bar: a click on an action runs it; with nothing selected E acts on the cursor row', async () => {
  const ran: string[][] = [];
  await mount(list({ actions: ['complete'], handlers: { complete: (done: Ticket[]) => { ran.push(done.map((t) => t.id)); } } }));
  await press('j');
  await press('j');
  await press('e');
  assert.deepEqual(ran, [['b']]);
  assert.equal(cursorId(), 'c', 'an E action on rows that stay moves on to the next row');
  await press('x');
  assert.deepEqual(selectedIds(), ['c'], `cursor ${cursorId()}`);
  await click(q('.nui-sb-btn[data-action="complete"]')!);
  assert.deepEqual(ran, [['b'], ['c']]);
  assert.equal(q('.nui-selbar'), null, 'an E action clears the selection, so the bar leaves');
  await press('x');
  await click(q('.nui-sb-btn[data-action="clear"]')!);
  assert.deepEqual(selectedIds(), []);
});

test('focus follows the cursor when an action moves on: E on rows that stay, a removed row, not out of the reader', async () => {
  let items = [...TICKETS];
  const focusedId = () => doc.activeElement?.getAttribute('data-nui-item') ?? null;
  const props = () => list({ items, actions: ['complete'], handlers: { complete: () => {} } });
  const render = await mount(props());
  await press('j');
  assert.equal(focusedId(), 'a');
  await press('e');
  assert.equal(cursorId(), 'b');
  assert.equal(focusedId(), 'b', 'the focus ring moves on with the cursor, not left on the done row');
  // The Space removes the cursor row (a delete): focus lands on the next row, not on the page body.
  items = items.filter((t) => t.id !== 'b');
  await render(props());
  assert.equal(cursorId(), 'c');
  assert.equal(focusedId(), 'c');
  // Focus inside the open reader stays there while E moves the reader on.
  await press('Enter');
  assert.equal(q('#reader')!.textContent, 'Ticket C');
  await act(async () => { q('.nui-lr-reader')!.focus(); });
  await press('e');
  assert.equal(q('#reader')!.textContent, 'Ticket D');
  assert.equal(cursorId(), 'd');
  assert.ok(doc.activeElement?.classList.contains('nui-lr-reader'), 'focus stays in the reader');
});

test('filtering a Shadow list preserves focus in the host search field', async () => {
  if (root) await act(async () => { root!.unmount(); root = null; });
  doc.body.innerHTML = '<input id="host-search" /><div id="shadow"></div>';
  const shadow = doc.getElementById('shadow')!.attachShadow({ mode: 'open' });
  const mountNode = doc.createElement('div'); shadow.appendChild(mountNode);
  root = createRoot(mountNode);
  engine = new KeyboardEngineCore();
  const api: { current: ListReaderApi | null } = { current: null };
  const search = doc.getElementById('host-search')!;
  const render = (items: Ticket[]) => act(async () => {
    root!.render(<KeyboardEngine host="portal" locale="en" platform="mac" engine={engine} document={doc} strict>
      {list({ items, apiRef: api, openInUrl: false })}
    </KeyboardEngine>);
  });
  try {
    await render([...TICKETS]);
    await act(async () => { api.current!.focus('a'); api.current!.open('a'); search.focus(); });
    await render(TICKETS.slice(1));
    assert.equal(doc.activeElement, search, 'the first filtered-out row must not take typing focus from the host');
    assert.equal(shadow.querySelector('.nui-row[data-cursor]')?.getAttribute('data-nui-item'), 'b');
    await render(TICKETS.slice(2));
    assert.equal(doc.activeElement, search, 'typing stays in search as further rows leave the list');
  } finally {
    await act(async () => { root!.unmount(); root = null; });
  }
});

test('undo: an action that returns an UndoFn offers Undo, and Z undoes it', async () => {
  let undone = 0;
  await mount(list({ actions: ['complete'], handlers: { complete: () => () => { undone += 1; } } }));
  await press('j');
  await press('e');
  assert.ok(q('.nui-toast-btn'), 'Undo is offered');
  await press('z');
  assert.equal(undone, 1);
});

test('toast: a reason line says why items failed or adds a note; a thrown ActionError says why', async () => {
  let reply: unknown = undefined;
  let error: unknown = null;
  await mount(list({
    actions: ['star', { id: 'pin', label: 'Pin', key: 'p', toast: null, run: () => reply as void }],
    handlers: { star: () => { if (error) throw error; return reply as void; } },
    afterAction: 'keep',
  }));
  const words = () => q('.nui-toast-words')?.textContent ?? null;
  const reason = () => q('.nui-toast-reason')?.textContent ?? null;
  await press('j');
  // Every item failed: the failure words, and why.
  reply = { failed: [TICKETS[0]], reason: 'The ticket is locked.' };
  await press('s');
  assert.equal(words(), 'That did not work. Try again.');
  assert.equal(reason(), 'The ticket is locked.');
  assert.equal(q('.nui-toast')!.getAttribute('data-tone'), 'danger');
  // A note on a run that worked sits under its words.
  reply = { reason: w('Synced to the calendar.', 'Synchronis\u00e9 avec le calendrier.') };
  await press('s');
  assert.equal(words(), '1 item starred.');
  assert.equal(reason(), 'Synced to the calendar.');
  assert.equal(q('.nui-toast')!.getAttribute('data-tone'), null);
  // With the toast turned off, a reason shows alone.
  reply = { reason: 'Pinned for everyone.' };
  await press('p');
  assert.equal(words(), 'Pinned for everyone.');
  assert.equal(reason(), null);
  // A thrown ActionError says why; any other throw shows the failure words alone.
  error = new ActionError(w('Starred items are full.', 'Les favoris sont pleins.'));
  await press('s');
  assert.equal(words(), 'That did not work. Try again.');
  assert.equal(reason(), 'Starred items are full.');
  error = new Error('socket closed');
  await press('s');
  assert.equal(words(), 'That did not work. Try again.');
  assert.equal(reason(), null, 'a plain error keeps its message out of the toast');
  // A write the provider rate limited may have gone through: check first, never "Try again".
  error = Object.assign(new Error('server words'), { name: 'SpaceActionError', code: 'rate_limited_unconfirmed', requestId: 'r' });
  await press('s');
  assert.equal(words(), 'We could not confirm the result. Check before trying again.');
  assert.equal(reason(), 'Too many requests right now, so this change may or may not have gone through.');
  // A rate-limited call that took no effect may be retried in a moment.
  error = Object.assign(new Error('server words'), { name: 'SpaceActionError', code: 'rate_limited', requestId: 'r' });
  await press('s');
  assert.equal(words(), 'That did not work. Try again.');
  assert.equal(reason(), 'Too many requests right now. Wait a few seconds, then retry.');
});

test('toast: Undo stays on screen, busy, while it runs and Z does nothing then; a failed Undo says why; Dismiss hides it', async () => {
  let undoCalls = 0;
  let finish: () => void = () => {};
  let undoError: unknown = null;
  await mount(list({
    actions: ['complete'],
    handlers: {
      complete: () => () => {
        undoCalls += 1;
        if (undoError) return Promise.reject(undoError);
        return new Promise<void>((resolve) => { finish = resolve; });
      },
    },
  }));
  const button = () => q('.nui-toast-btn');
  const words = () => q('.nui-toast-words')?.textContent ?? null;
  await press('j');
  await press('e');
  assert.equal(words(), '1 item completed.');
  assert.ok(q('.nui-toast-x'), 'the list toast has a Dismiss button');
  assert.equal(q('.nui-toast-x')!.getAttribute('aria-label'), 'Dismiss');
  await click(button()!);
  assert.equal(undoCalls, 1);
  assert.equal(words(), '1 item completed.', 'the toast stays while the Undo runs');
  assert.equal(button()!.textContent, 'Undoing\u2026');
  assert.equal(button()!.getAttribute('aria-disabled'), 'true');
  assert.equal(button()!.getAttribute('aria-busy'), 'true');
  assert.equal(q('.nui-toast-x'), null, 'no Dismiss while the Undo runs');
  await press('z');
  await click(button()!);
  assert.equal(undoCalls, 1, 'neither Z nor a second click undoes twice');
  await act(async () => { finish(); });
  assert.equal(words(), 'Undone.');
  assert.equal(button(), null);
  // An Undo that fails says so, with an ActionError's reason.
  undoError = new ActionError(w('The ticket was deleted meanwhile.', 'Le ticket a \u00e9t\u00e9 supprim\u00e9 entre-temps.'));
  await press('e');
  await press('z');
  assert.equal(undoCalls, 2);
  assert.equal(words(), 'Could not undo that.');
  assert.equal(q('.nui-toast-reason')!.textContent, 'The ticket was deleted meanwhile.');
  assert.equal(q('.nui-toast')!.getAttribute('data-tone'), 'danger');
  await click(q('.nui-toast-x')!);
  assert.equal(q('.nui-toast'), null, 'Dismiss hides the toast');
});

test('useToast: a page toast with words, a reason, Undo and Dismiss, in French too', async () => {
  const page: { toaster?: ToastController } = {};
  let undone = 0;
  function Page() {
    const toaster = useToast();
    page.toaster = toaster;
    return <ActionToast toast={toaster.toast} onUndo={() => { void toaster.undo(); }} onDismiss={toaster.dismiss} />;
  }
  await mount(<Page />);
  assert.equal(q('.nui-toast'), null);
  await act(async () => {
    page.toaster!.notify(w('Saved.', 'Enregistr\u00e9.'), { reason: 'Shared with the team.', undo: () => { undone += 1; } });
  });
  assert.equal(q('.nui-toast-words')!.textContent, 'Saved.');
  assert.equal(q('.nui-toast-reason')!.textContent, 'Shared with the team.');
  await press('z');
  assert.equal(undone, 1);
  assert.equal(q('.nui-toast-words')!.textContent, 'Undone.');
  // A newer toast replaces the one on screen.
  await act(async () => { page.toaster!.notify('Could not reach the server.', { tone: 'danger' }); });
  assert.equal(q('.nui-toast-words')!.textContent, 'Could not reach the server.');
  assert.equal(q('.nui-toast')!.getAttribute('data-tone'), 'danger');
  assert.equal(q('.nui-toast-btn'), null, 'no Undo without an UndoFn');
  await click(q('.nui-toast-x')!);
  assert.equal(q('.nui-toast'), null);
  // In French: the words, Undoing and Dismiss.
  await act(async () => {
    root!.render(<KeyboardEngine host="preview" locale="fr" platform="mac" engine={engine} document={doc} strict><Page /></KeyboardEngine>);
  });
  let finish: () => void = () => {};
  await act(async () => {
    page.toaster!.notify(w('Saved.', 'Enregistr\u00e9.'), { undo: () => new Promise<void>((resolve) => { finish = resolve; }) });
  });
  assert.equal(q('.nui-toast-words')!.textContent, 'Enregistr\u00e9.');
  assert.equal(q('.nui-toast-x')!.getAttribute('aria-label'), 'Fermer');
  await click(q('.nui-toast-btn')!);
  assert.equal(q('.nui-toast-btn')!.textContent, 'Annulation\u2026');
  await act(async () => { finish(); });
  assert.equal(q('.nui-toast-words')!.textContent, 'Annul\u00e9.');
});

test('useToast: undoable actions add up in one toast, each on its own timer, and Undo undoes them all, newest first (LAY-035)', async () => {
  const page: { toaster?: ToastController } = {};
  const log: string[] = [];
  const errors: unknown[] = [];
  function Page() {
    const toaster = useToast({ onError: (error) => { errors.push(error); } });
    page.toaster = toaster;
    return <ActionToast toast={toaster.toast} onUndo={() => { void toaster.undo(); }} onDismiss={toaster.dismiss} />;
  }
  const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
  const label = () => q('.nui-toast-btn')?.firstChild?.textContent ?? null;
  const words = () => q('.nui-toast-words')?.textContent ?? null;
  await mount(<Page />);
  await act(async () => { page.toaster!.notify('Archived A.', { undo: () => { log.push('A'); }, durationMs: 80 }); });
  assert.equal(label(), 'Undo', 'one action reads as today');
  await wait(20);
  await act(async () => {
    page.toaster!.notify('Archived B.', { undo: () => { log.push('B'); }, durationMs: 600 });
    page.toaster!.notify('Archived C.', { undo: () => { log.push('C'); }, durationMs: 600 });
  });
  assert.equal(document.querySelectorAll('.nui-toast').length, 1, 'one toast');
  assert.equal(words(), 'Archived C.', 'the newest action\'s words');
  assert.equal(label(), 'Undo (3)');
  await wait(120);
  assert.equal(label(), 'Undo (2)', 'A left on its own timer, not extended by B and C');
  assert.equal(words(), 'Archived C.');
  await press('z');
  assert.deepEqual(log, ['C', 'B'], 'Z undoes every action still within its timer, newest first, and never A');
  assert.equal(words(), 'Undone.');
  await wait(650);
  assert.deepEqual(log, ['C', 'B']);

  // One failing undo never stops the others; the toast says so.
  await act(async () => {
    page.toaster!.notify('Moved D.', { undo: () => { log.push('D'); } });
    page.toaster!.notify('Moved E.', { undo: () => { throw new Error('E failed'); } });
    page.toaster!.notify('Moved F.', { undo: () => { log.push('F'); } });
  });
  await click(q('.nui-toast-btn')!);
  assert.deepEqual(log.slice(2), ['F', 'D']);
  assert.equal(words(), 'Could not undo that.');
  assert.equal((errors[0] as Error).message, 'E failed');

  // A toast without Undo replaces the undoable ones; Dismiss ends them too.
  await act(async () => { page.toaster!.notify('Moved G.', { undo: () => { log.push('G'); } }); });
  await act(async () => { page.toaster!.notify('Could not reach the server.', { tone: 'danger' }); });
  assert.equal(q('.nui-toast-btn'), null);
  await act(async () => { page.toaster!.notify('Moved H.', { undo: () => { log.push('H'); } }); });
  assert.equal(label(), 'Undo', 'G is gone: only H is counted');
  await act(async () => { page.toaster!.notify('Moved I.', { undo: () => { log.push('I'); } }); });
  await click(q('.nui-toast-x')!);
  assert.equal(q('.nui-toast'), null);
  await press('z');
  assert.deepEqual(log.slice(4), [], 'nothing left to undo after Dismiss');

  // In French.
  await act(async () => {
    root!.render(<KeyboardEngine host="preview" locale="fr" platform="mac" engine={engine} document={doc} strict><Page /></KeyboardEngine>);
  });
  await act(async () => {
    page.toaster!.notify(w('Archived.', 'Archivé.'), { undo: () => {} });
    page.toaster!.notify(w('Archived.', 'Archivé.'), { undo: () => {} });
  });
  assert.equal(label(), 'Annuler (2)');
  await act(async () => { page.toaster!.dismiss(); });
});

test('useToast: a new undoable action pushed while an earlier Undo runs keeps its toast and its Undo, whether that Undo resolves or rejects (LAY-035)', async () => {
  const page: { toaster?: ToastController } = {};
  const log: string[] = [];
  const errors: unknown[] = [];
  function Page() {
    const toaster = useToast({ onError: (error) => { errors.push(error); } });
    page.toaster = toaster;
    return <ActionToast toast={toaster.toast} onUndo={() => { void toaster.undo(); }} onDismiss={toaster.dismiss} />;
  }
  const label = () => q('.nui-toast-btn')?.firstChild?.textContent ?? null;
  const words = () => q('.nui-toast-words')?.textContent ?? null;
  await mount(<Page />);

  for (const outcome of ['resolves', 'rejects'] as const) {
    let finish!: () => void;
    let fail!: (error: Error) => void;
    const slow = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
    await act(async () => { page.toaster!.notify('Archived A.', { undo: () => slow }); });
    let first!: Promise<void>;
    await act(async () => { first = page.toaster!.undo(); });
    assert.equal(q('.nui-toast-btn')!.getAttribute('aria-disabled'), 'true', 'the first Undo runs');
    await act(async () => { page.toaster!.notify('Archived B.', { undo: () => { log.push(`B ${outcome}`); } }); });
    assert.equal(words(), 'Archived B.', 'the new action shows at once');
    await act(async () => {
      if (outcome === 'resolves') finish(); else fail(new Error('A failed'));
      await first;
    });
    assert.equal(words(), 'Archived B.', `the earlier Undo ${outcome === 'resolves' ? 'saying Undone' : 'failing'} never replaces it`);
    assert.equal(label(), 'Undo', 'B alone, still undoable');
    if (outcome === 'rejects') assert.equal((errors.at(-1) as Error).message, 'A failed', 'the caller still hears of the failure');
    await press('z');
    assert.deepEqual(log.at(-1), `B ${outcome}`, 'and its Undo works');
    assert.equal(words(), 'Undone.');
    await act(async () => { page.toaster!.dismiss(); });
  }
});

test('useToast: an Undo that ends after the page unmounts shows nothing and leaves no timer (LAY-035)', async () => {
  const page: { toaster?: ToastController } = {};
  function Page() {
    const toaster = useToast();
    page.toaster = toaster;
    return <ActionToast toast={toaster.toast} onUndo={() => { void toaster.undo(); }} onDismiss={toaster.dismiss} />;
  }
  await mount(<Page />);
  let finish!: () => void;
  const slow = new Promise<void>((resolve) => { finish = resolve; });
  await act(async () => { page.toaster!.notify('Archived A.', { undo: () => slow }); });
  let first!: Promise<void>;
  await act(async () => { first = page.toaster!.undo(); });
  await act(async () => { root!.render(<KeyboardEngine host="preview" locale="en" platform="mac" engine={engine} document={doc} strict>{null}</KeyboardEngine>); });
  // Watch the timers started while the Undo ends: the old toast hook showed "Undone." and started its timer here.
  const started: unknown[] = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((handler: () => void, ms?: number, ...rest: unknown[]) => {
    started.push(ms);
    return realSetTimeout(handler, ms, ...rest);
  }) as typeof setTimeout;
  try {
    await act(async () => { finish(); await first; });
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.equal(q('.nui-toast'), null);
  assert.ok(!started.includes(ACTION_TOAST_MS), 'no toast timer starts on an unmounted page');
});

test('useToast: onExpire runs once on timer end, dismiss, or replacement; never on undo or revoke (SPC-2910)', async () => {
  const page: { toaster?: ToastController } = {};
  function Page() {
    const toaster = useToast();
    page.toaster = toaster;
    return <ActionToast toast={toaster.toast} onUndo={() => { void toaster.undo(); }} onDismiss={toaster.dismiss} />;
  }
  await mount(<Page />);
  const log: string[] = [];

  // Natural timer end calls onExpire once.
  await act(async () => {
    page.toaster!.notify('“Keep” sends in a moment.', {
      durationMs: 30,
      undo: () => { log.push('undo:1'); },
      onExpire: () => { log.push('expire:1'); },
    });
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  assert.deepEqual(log, ['expire:1']);
  assert.equal(q('.nui-toast'), null);

  // Dismiss calls onExpire once; undo does not.
  log.length = 0;
  await act(async () => {
    page.toaster!.notify('“Move” sends in a moment.', {
      durationMs: 5000,
      undo: () => { log.push('undo:2'); },
      onExpire: () => { log.push('expire:2'); },
    });
  });
  await act(async () => { page.toaster!.dismiss(); });
  assert.deepEqual(log, ['expire:2']);

  // Replacement by a non-undo toast calls onExpire once.
  log.length = 0;
  await act(async () => {
    page.toaster!.notify('“Later” sends in a moment.', {
      durationMs: 5000,
      undo: () => { log.push('undo:3'); },
      onExpire: () => { log.push('expire:3'); },
    });
  });
  await act(async () => { page.toaster!.notify('Saved.'); });
  assert.deepEqual(log, ['expire:3']);

  // Undo runs undo and never calls onExpire.
  log.length = 0;
  await act(async () => {
    page.toaster!.notify('“Cancel” sends in a moment.', {
      durationMs: 5000,
      undo: () => { log.push('undo:4'); },
      onExpire: () => { log.push('expire:4'); },
    });
  });
  await act(async () => { await page.toaster!.undo(); });
  assert.deepEqual(log, ['undo:4']);

  // Revoke removes its entry silently without calling undo or onExpire, leaving sibling undo entries intact.
  log.length = 0;
  let revokeA!: () => void;
  let revokeB!: () => void;
  await act(async () => {
    revokeA = page.toaster!.notify('“A” sends in a moment.', {
      durationMs: 5000,
      undo: () => { log.push('undo:A'); },
      onExpire: () => { log.push('expire:A'); },
    });
    revokeB = page.toaster!.notify('“B” sends in a moment.', {
      durationMs: 5000,
      undo: () => { log.push('undo:B'); },
      onExpire: () => { log.push('expire:B'); },
    });
  });
  assert.equal(page.toaster!.toast?.undoCount, 2);
  await act(async () => { revokeA(); });
  assert.equal(page.toaster!.toast?.undoCount, 1);
  assert.deepEqual(log, []);
  await act(async () => { revokeB(); });
  assert.equal(q('.nui-toast'), null);
  assert.deepEqual(log, []);
});

// ---- reader ----

test('ActionToast: on a phone the toast is in the top layer while it shows, so no sheet or frame it sits in covers or cuts it; wider it stays in the page (LAY-036)', async () => {
  const win = dom.window as unknown as { matchMedia?: (query: string) => unknown };
  const before = win.matchMedia;
  const proto = dom.window.HTMLElement.prototype as unknown as Record<string, unknown>;
  const elementProto = dom.window.Element.prototype;
  const matches = elementProto.matches;
  // jsdom has no popovers: a record of what is open stands in for the top layer.
  const open = new Set<Element>();
  const listeners = new Set<() => void>();
  let phone = true;
  win.matchMedia = (query: string) => ({
    get matches() { return query === PHONE_TOAST_QUERY && phone; }, media: query,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  });
  proto.showPopover = function showPopover(this: Element) { open.add(this); };
  proto.hidePopover = function hidePopover(this: Element) { open.delete(this); };
  elementProto.matches = function popoverMatches(this: Element, selector: string) {
    return selector === ':popover-open' ? open.has(this) : matches.call(this, selector);
  } as unknown as Element['matches'];
  const resize = async (next: boolean) => {
    phone = next;
    await act(async () => { listeners.forEach((listener) => listener()); });
  };
  try {
    assert.equal(PHONE_TOAST_QUERY, '(max-width: 600px)', 'the width the toolkit\'s phone rule docks the toast at');
    const page: { toaster?: ToastController } = {};
    function Page() {
      const toaster = useToast();
      page.toaster = toaster;
      return <ActionToast toast={toaster.toast} onUndo={() => { void toaster.undo(); }} onDismiss={toaster.dismiss} />;
    }
    await mount(<Page />);
    await act(async () => { page.toaster!.notify('Comment thread archived.', { undo: () => {} }); });
    const wrap = q('.nui-toast-wrap')!;
    assert.equal(wrap.getAttribute('popover'), 'manual', 'a manual popover: no tap elsewhere closes it');
    assert.ok(open.has(wrap), 'shown in the top layer');
    await resize(false);
    assert.equal(wrap.getAttribute('popover'), null, 'wider, back in the page where the page puts it');
    assert.ok(!open.has(wrap));
    await resize(true);
    assert.ok(open.has(wrap), 'and back on top on a phone');
    // The sheet it sits in is put away (inert on it): the toast leaves the top layer and goes with its sheet, never a
    // dead Undo left on the screen; the sheet brought back brings it back on top.
    const layer = wrap.parentElement!;
    await act(async () => { layer.setAttribute('inert', ''); await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.ok(!open.has(wrap), 'out of the top layer while its sheet is out of reach');
    assert.equal(wrap.getAttribute('popover'), null);
    assert.equal(wrap.style.visibility, 'hidden', 'and hidden: a sheet collapsed to its line is inert but not faded');
    await act(async () => { layer.removeAttribute('inert'); await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.ok(open.has(wrap), 'back on top with its sheet');
    assert.equal(wrap.style.visibility, '');
    // The page it sits in is kept in the background (hidden): the same.
    await act(async () => { layer.setAttribute('hidden', ''); await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.ok(!open.has(wrap), 'out of the top layer while its page is out of sight');
    await act(async () => { layer.removeAttribute('hidden'); await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.ok(open.has(wrap), 'back on top with its page');
    await click(q('.nui-toast-x')!);
    assert.equal(q('.nui-toast-wrap'), null, 'closing the toast takes its wrap out of the top layer with it');
    // The phone rule spans the host's notice band, holds the toast at 44% of its spare room and undoes the popover's
    // own defaults (inset, margin, border, padding, overflow, colours).
    const css = readFileSync(new URL('../toolkit.css', import.meta.url), 'utf8');
    const phoneRule = css.match(/@media \(max-width: 600px\) \{\s*:is\(\.nui-toast-wrap[^{]*\{([^}]*)\}/)?.[1] ?? '';
    for (const declaration of [
      'position: fixed;', 'inset: auto 0 auto auto;', 'top: var(--notis-notice-top, calc(var(--notis-viewport-top, 0px) + 96px));',
      'height: var(--notis-notice-height, calc(var(--notis-viewport-height, 100dvh) - 216px));', 'margin: 0;', 'border: 0;',
      'padding: 0;', 'overflow: visible;', 'background: none;', 'grid-template-rows: 44fr auto 56fr;', 'pointer-events: none;',
    ]) assert.ok(phoneRule.includes(declaration), declaration);
    assert.match(css, /\.nui-toast-wrap > \.nui-toast \{ grid-row: 2; \}/, 'the toast in the middle row');
  } finally {
    win.matchMedia = before;
    Reflect.deleteProperty(proto, 'showPopover');
    Reflect.deleteProperty(proto, 'hidePopover');
    elementProto.matches = matches;
  }
});

test('ActionToast: swiping down (or right on a phone) dismisses the toast, while buttons, active Undo and replacements stay guarded (LAY-213)', async () => {
  const win = dom.window;
  const before = win.matchMedia;
  let phone = true;
  let reducedMotion = false;
  win.matchMedia = ((query: string) => ({
    matches: query === PHONE_TOAST_QUERY ? phone : query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false,
    media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })) as unknown as typeof win.matchMedia;

  const ptr = (type: string, clientX: number, clientY: number, pointerId = 1, pointerType = 'touch', buttons = 1) => {
    const event = new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX, clientY });
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    return event;
  };

  try {
    const css = readFileSync(new URL('../toolkit.css', import.meta.url), 'utf8');
    assert.match(css, /\.nui-toast\[data-swipe-dismiss="true"\] \{ touch-action: none; user-select: none; -webkit-user-select: none; \}/);

    const page: { toaster?: ToastController } = {};
    function Page() {
      const toaster = useToast();
      page.toaster = toaster;
      return <ActionToast toast={toaster.toast} onUndo={() => { void toaster.undo(); }} onDismiss={toaster.dismiss} />;
    }
    await mount(<Page />);

    // Swipe down dismisses the toast on a phone.
    let undoRan = 0;
    await act(async () => { page.toaster!.notify('Archived.', { undo: () => { undoRan += 1; } }); });
    const toastEl = q('.nui-toast')!;
    const wordsEl = q('.nui-toast-words')!;
    assert.equal(toastEl.getAttribute('data-swipe-dismiss'), 'true');

    // Dragging starting on the Undo button does not swipe or dismiss.
    const undoBtn = q('.nui-toast-btn')!;
    await act(async () => {
      undoBtn.dispatchEvent(ptr('pointerdown', 280, 300));
      undoBtn.dispatchEvent(ptr('pointermove', 280, 360));
      undoBtn.dispatchEvent(ptr('pointerup', 280, 360));
    });
    assert.equal(toastEl.getAttribute('data-swipe-out'), null, 'starting a drag on Undo does not swipe-dismiss');

    // Cross-realm (iframe) button protection: even if target fails `instanceof Element`,
    // realm-independent `closest` still treats interactive targets as non-swipeable.
    const fakeIframeButton = { closest: (selector: string) => selector.includes('button') ? {} : null };
    const crossRealmDown = ptr('pointerdown', 280, 300, 9);
    Object.defineProperty(crossRealmDown, 'target', { value: fakeIframeButton });
    await act(async () => {
      toastEl.dispatchEvent(crossRealmDown);
      toastEl.dispatchEvent(ptr('pointermove', 280, 360, 9));
      toastEl.dispatchEvent(ptr('pointerup', 280, 360, 9));
    });
    assert.equal(toastEl.getAttribute('data-swipe-out'), null, 'cross-realm interactive target does not start swipe');

    // Short drag starting on child text with bubbling lostpointercapture must NOT cancel,
    // must suppress compatibility clicks on underlying controls, AND must NOT swallow an immediate Undo tap.
    const behindBtn = doc.createElement('button');
    let behindClicks = 0;
    behindBtn.addEventListener('click', () => { behindClicks += 1; });
    doc.body.appendChild(behindBtn);
    await act(async () => {
      wordsEl.dispatchEvent(ptr('pointerdown', 280, 300, 1));
      wordsEl.dispatchEvent(ptr('lostpointercapture', 280, 300, 1));
      // Second simultaneous touch must be ignored.
      wordsEl.dispatchEvent(ptr('pointerdown', 250, 300, 2));
      wordsEl.dispatchEvent(ptr('pointermove', 280, 310, 1));
      wordsEl.dispatchEvent(ptr('pointerup', 280, 310, 1));
      behindBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: 280, clientY: 310 }));
    });
    assert.equal(behindClicks, 0, 'short drag suppresses retargeted click underneath');
    // Assistive/programmatic clicks (detail=0) are never swallowed.
    await act(async () => { behindBtn.click(); });
    assert.equal(behindClicks, 1, 'assistive/programmatic click (detail=0) is never swallowed');
    // Immediate legitimate Undo tap (pointerdown disarms suppression before click) still works!
    await act(async () => {
      undoBtn.dispatchEvent(ptr('pointerdown', 280, 315, 3));
      undoBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: 280, clientY: 315 }));
    });
    assert.equal(undoRan, 1, 'legitimate Undo tap right after a short drag is never swallowed');
    behindBtn.remove();

    // Clear 180px downward swipe from child text exits strictly forward (> 180px) and dismisses.
    await act(async () => { page.toaster!.notify('Archived again.', { undo: () => {} }); });
    const toast2 = q('.nui-toast')!;
    const words2 = q('.nui-toast-words')!;
    await act(async () => {
      words2.dispatchEvent(ptr('pointerdown', 280, 300, 4));
      words2.dispatchEvent(ptr('lostpointercapture', 280, 300, 4));
      words2.dispatchEvent(ptr('pointermove', 280, 480, 4));
      words2.dispatchEvent(ptr('pointerup', 280, 480, 4));
    });
    assert.equal(toast2.getAttribute('data-swipe-out'), 'true');
    assert.equal(toast2.getAttribute('data-swipe-direction'), 'bottom');
    const exitMatch = toast2.style.transform.match(/translateY\((\d+(?:\.\d+)?)px\)/);
    assert.ok(exitMatch && Number(exitMatch[1]) > 180, `exit travel continues forward past 180px, got ${toast2.style.transform}`);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    assert.equal(q('.nui-toast'), null, 'swiping down dismisses ActionToast');

    // Replacement toast during exit animation (and stale dismiss(oldId)) never dismisses or expires the replacement's Undo.
    let expiredSecond = 0;
    await act(async () => { page.toaster!.notify('First toast.'); });
    const firstId = page.toaster!.toast!.id;
    const first = q('.nui-toast')!;
    await act(async () => {
      first.dispatchEvent(ptr('pointerdown', 280, 300, 5));
      first.dispatchEvent(ptr('pointermove', 280, 360, 5));
      first.dispatchEvent(ptr('pointerup', 280, 360, 5));
    });
    assert.equal(first.getAttribute('data-swipe-out'), 'true');
    await act(async () => {
      page.toaster!.notify('Second toast.', { undo: () => {}, onExpire: () => { expiredSecond += 1; } });
      // Even a direct stale dismiss(firstId) before React effects run is ignored by useToast.
      page.toaster!.dismiss(firstId);
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    assert.equal(q('.nui-toast-words')?.textContent, 'Second toast.', 'replacement toast stays visible');
    assert.equal(expiredSecond, 0, 'stale dismissal never expires the replacement Undo');

    // Phone swipe right still dismisses.
    const second = q('.nui-toast')!;
    await act(async () => {
      second.dispatchEvent(ptr('pointerdown', 240, 300, 6));
      second.dispatchEvent(ptr('pointermove', 300, 300, 6));
      second.dispatchEvent(ptr('pointerup', 300, 300, 6));
    });
    assert.equal(second.getAttribute('data-swipe-direction'), 'right');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    assert.equal(q('.nui-toast'), null, 'swiping right dismisses on a phone');

    // Reduced-motion snap-back skips transition.
    reducedMotion = true;
    await act(async () => { page.toaster!.notify('Reduced motion toast.'); });
    const rmToast = q('.nui-toast')!;
    await act(async () => {
      rmToast.dispatchEvent(ptr('pointerdown', 280, 300, 7));
      rmToast.dispatchEvent(ptr('pointermove', 280, 310, 7));
      rmToast.dispatchEvent(ptr('pointerup', 280, 310, 7));
    });
    assert.equal(rmToast.style.transition, '', 'reduced motion skips snap-back transition');
    reducedMotion = false;

    // Desktop swipe down AND swipe left both dismiss, while an active Undo disables swipe dismissal.
    phone = false;
    let releaseUndo: (() => void) | null = null;
    await act(async () => {
      page.toaster!.notify('Deleted.', { undo: () => new Promise<void>((resolve) => { releaseUndo = resolve; }) });
    });
    await act(async () => { void page.toaster!.undo(); });
    const busyToast = q('.nui-toast')!;
    assert.equal(busyToast.getAttribute('data-swipe-dismiss'), null, 'swipe disabled while Undo runs');
    await act(async () => { releaseUndo?.(); });
    await act(async () => { page.toaster!.notify('Desktop notice.'); });
    const desktopToast = q('.nui-toast')!;
    await act(async () => {
      desktopToast.dispatchEvent(ptr('pointerdown', 200, 500, 8, 'mouse', 1));
      desktopToast.dispatchEvent(ptr('pointermove', 200, 560, 8, 'mouse', 1));
      desktopToast.dispatchEvent(ptr('pointerup', 200, 560, 8, 'mouse', 1));
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    assert.equal(q('.nui-toast'), null, 'swiping down dismisses ActionToast on desktop too');

    await act(async () => { page.toaster!.notify('Desktop left notice.'); });
    const desktopLeft = q('.nui-toast')!;
    await act(async () => {
      desktopLeft.dispatchEvent(ptr('pointerdown', 200, 500, 9, 'mouse', 1));
      desktopLeft.dispatchEvent(ptr('pointermove', 110, 500, 9, 'mouse', 1));
      desktopLeft.dispatchEvent(ptr('pointerup', 110, 500, 9, 'mouse', 1));
    });
    assert.equal(desktopLeft.getAttribute('data-swipe-direction'), 'left');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    assert.equal(q('.nui-toast'), null, 'swiping left dismisses ActionToast on desktop');
  } finally {
    win.matchMedia = before;
  }
});

test('reader: Enter opens in side peek, J/K open the next item, Esc closes and keeps its row the focused cursor row, then clears', async () => {
  const opened: Array<string | null> = [];
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} }, onOpen: (t) => opened.push(t?.id ?? null) }));
  await press('j');
  await press('x');
  await press('Enter');
  assert.equal(q('#reader')!.textContent, 'Ticket A');
  assert.equal(q('#reader')!.getAttribute('data-mode'), 'side');
  await press('j');
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  await press('Escape');
  assert.equal(q('#reader'), null, 'Esc closes the reader first');
  assert.deepEqual(selectedIds(), ['a'], 'and keeps the selection');
  // The row it closed stays the cursor row, highlighted and focused, so J/K and Enter go on from it.
  assert.equal(cursorId(), 'b');
  assert.equal(doc.activeElement?.getAttribute('data-nui-item'), 'b');
  await press('Escape');
  assert.deepEqual(selectedIds(), []);
  assert.deepEqual(opened, ['a', 'b', null]);
});

test('reader: Escape with focus inside the side reader puts focus back on the item\'s cursor row', async () => {
  await mount(list());
  await click(q('[data-nui-item="c"]')!);
  assert.equal(q('#reader')!.textContent, 'Ticket C');
  const pane = q('.nui-lr-reader')!;
  await act(async () => { pane.focus(); });
  assert.equal(doc.activeElement, pane, 'focus is inside the reader');
  await press('Escape');
  assert.equal(q('#reader'), null, 'Escape closes the reader');
  assert.equal(cursorId(), 'c', 'its row stays the cursor row');
  assert.equal(doc.activeElement?.getAttribute('data-nui-item'), 'c', 'and takes the focus the reader dropped');
});

test('reader: an open item that leaves the list hands over to the next one', async () => {
  let items = [...TICKETS];
  const render = await mount(list({ items }));
  await click(q('[data-nui-item="c"]')!);
  assert.equal(q('#reader')!.textContent, 'Ticket C');
  items = items.filter((t) => t.id !== 'c');
  await render(list({ items }));
  assert.equal(q('#reader')!.textContent, 'Ticket D');
  items = items.filter((t) => t.id !== 'd');
  await render(list({ items }));
  assert.equal(q('#reader')!.textContent, 'Ticket B', 'no next row: the previous one');
});

test('removals continue the way the cursor last went: K and a click upward go back, J goes on (iOS Photos)', async () => {
  let items = [...TICKETS];
  const props = () => list({ items });
  const render = await mount(props());
  // K from nowhere lands on the last row, K again goes up: the way is now "previous".
  await press('k');
  await press('k');
  assert.equal(cursorId(), 'c');
  items = items.filter((t) => t.id !== 'c');
  await render(props());
  assert.equal(cursorId(), 'b', 'after K a removal goes to the previous row');
  items = items.filter((t) => t.id !== 'b');
  await render(props());
  assert.equal(cursorId(), 'a', 'the move the list made keeps the way');
  items = items.filter((t) => t.id !== 'a');
  await render(props());
  assert.equal(cursorId(), 'd', 'at the top edge it goes the other way');
  // J sets the way back to "next"; a wrap from the last row to the first still counts as next.
  items = [...TICKETS];
  await render(props());
  await press('j');
  assert.equal(cursorId(), 'a', 'J wraps from the last row to the first');
  items = items.filter((t) => t.id !== 'a');
  await render(props());
  assert.equal(cursorId(), 'b');
  // A click further up the list goes "previous" too, and the open item follows it.
  await click(q('[data-nui-item="d"]')!);
  await click(q('[data-nui-item="c"]')!);
  assert.equal(q('#reader')!.textContent, 'Ticket C');
  items = items.filter((t) => t.id !== 'c');
  await render(props());
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  assert.equal(cursorId(), 'b');
});

test('E on rows that stay moves on the way the cursor last went', async () => {
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} } }));
  await press('k');
  await press('k');
  assert.equal(cursorId(), 'c');
  await press('e');
  assert.equal(cursorId(), 'b', 'after K the E action moves up');
  await press('j');
  await press('e');
  assert.equal(cursorId(), 'd', 'after J it moves down again');
});

test('with the reader open, E on a row that jumps to the top before it leaves still continues the way the cursor went', async () => {
  const tickets: Ticket[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, title: `Ticket ${id.toUpperCase()}` }));
  function Board() {
    const [items, setItems] = useState(tickets);
    return list({
      items,
      actions: ['complete'],
      handlers: {
        // Like Tasks: the completed row first sorts to the top of the list, then leaves it.
        complete: async (done) => {
          const ids = done.map((ticket) => ticket.id);
          setItems((current) => [...current.filter((t) => ids.includes(t.id)), ...current.filter((t) => !ids.includes(t.id))]);
          await new Promise((resolve) => setTimeout(resolve, 0));
          setItems((current) => current.filter((t) => !ids.includes(t.id)));
        },
      },
    });
  }
  const run = async () => {
    await press('e');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  };
  await mount(<Board />);
  await press('k');
  await press('k');
  await press('k');
  await press('Enter');
  assert.equal(q('#reader')!.textContent, 'Ticket D');
  await run();
  assert.equal(q('#reader')!.textContent, 'Ticket C', 'after K the open item goes to the row above, not the first row');
  assert.equal(cursorId(), 'c');
  await press('j');
  assert.equal(q('#reader')!.textContent, 'Ticket E');
  await run();
  assert.equal(q('#reader')!.textContent, 'Ticket F', 'after J it goes to the row below');
  assert.equal(cursorId(), 'f');
});

test('E on a row the run moves to the top but keeps moves on from where the row was', async () => {
  function Board() {
    const [items, setItems] = useState(TICKETS);
    return list({
      items,
      actions: ['complete'],
      handlers: {
        complete: (done) => {
          const ids = done.map((ticket) => ticket.id);
          setItems((current) => [...current.filter((t) => ids.includes(t.id)), ...current.filter((t) => !ids.includes(t.id))]);
        },
      },
    });
  }
  await mount(<Board />);
  await press('k');
  await press('k');
  assert.equal(cursorId(), 'c');
  await press('e');
  assert.equal(cursorId(), 'b', 'after K the cursor goes to the row that was above, not stays on the moved row');
});

test('reader bar: Prev/Next wrap like J/K and Close closes', async () => {
  await mount(list());
  await click(q('[data-nui-item="a"]')!);
  const prev = () => q('.nui-lr-bar button[aria-label="Previous"]') as HTMLButtonElement;
  const next = () => q('.nui-lr-bar button[aria-label="Next"]') as HTMLButtonElement;
  assert.notEqual(prev().getAttribute('aria-disabled'), 'true', 'Prev on the first item wraps to the last');
  assert.notEqual(next().getAttribute('aria-disabled'), 'true');
  await click(prev());
  assert.equal(q('#reader')!.textContent, 'Ticket D');
  await click(next());
  assert.equal(q('#reader')!.textContent, 'Ticket A', 'Next on the last item wraps to the first');
  await click(next());
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  await click(q('.nui-lr-bar button[aria-label="Close"]')!);
  assert.equal(q('#reader'), null);
});

test('center peek: a modal dialog over an inert list, J/K still step, Esc closes', async () => {
  await mount(list({ openAs: ['center', 'side'] }));
  await press('j');
  await press('Enter');
  const dialog = q('.nui-lr-center [role="dialog"]')!;
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.ok(q('.nui-lr-list')!.hasAttribute('inert'));
  assert.equal(doc.activeElement, dialog, 'focus moves into the dialog');
  await press('j');
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  await press('k');
  assert.equal(q('#reader')!.textContent, 'Ticket A');
  await press('Escape');
  assert.equal(q('#reader'), null);
  assert.ok(!q('.nui-lr-list')!.hasAttribute('inert'));
});

test('full page: the root says so and the reader has Back', async () => {
  await mount(list({ openAs: 'full' }));
  await press('j');
  await press('Enter');
  const rootEl = q('.nui-lr')!;
  assert.equal(rootEl.getAttribute('data-mode'), 'full');
  assert.ok(rootEl.hasAttribute('data-reader-open'));
  assert.equal(q('.nui-lr-back')!.textContent, 'Back');
  assert.equal(q('.nui-om-btn[aria-haspopup="menu"]'), null, 'one mode: no Open as menu');
  await click(q('.nui-lr-back')!);
  assert.equal(q('#reader'), null);
});

test('phone record page (2894fa3c): one bar, Back naming the list, the title and ⋯ holding every action; a sideways swipe moves', async () => {
  const win = dom.window as unknown as { matchMedia?: (query: string) => unknown };
  const before = win.matchMedia;
  win.matchMedia = (query: string) => ({ matches: query === PHONE_WIDTH, media: query, addEventListener: () => {}, removeEventListener: () => {} });
  const done: string[] = [];
  const deleted: string[][] = [];
  try {
    await mount(list({
      title: { text: 'Today' }, readerLabel: (ticket) => ticket.title, wrap: false,
      // Delete is also a list action, brought forward to the bar (as a scaffolded Space does): ⋯ lists it once.
      readerActions: (ticket, ctx) => [{ id: 'done', label: 'Done', icon: 'check', run: () => { done.push(ticket.id); } },
        { id: 'delete', label: 'Delete', icon: 'trash', run: () => { void ctx.run('delete'); } }],
      actions: ['delete'], handlers: { delete: (items: Ticket[]) => { deleted.push(items.map((item) => item.id)); } },
    }));
    await click(q('[data-nui-item="a"]')!);
    const bar = q('.nui-lr-bar')!;
    assert.ok(bar.hasAttribute('data-phone'));
    const back = q('.nui-lr-bar [data-part="back"]')!;
    assert.equal(back.textContent, 'Today', 'Back names the list it goes back to');
    assert.equal(back.getAttribute('aria-label'), 'Back, Today');
    assert.equal(q('.nui-lr-bar [data-part="label"]')!.textContent, 'Ticket A');
    for (const part of ['prev', 'next', 'close', 'expand']) assert.equal(q(`.nui-lr-bar [data-part="${part}"]`), null, `no ${part}`);
    assert.equal(q('.nui-lr-bar [aria-haspopup="menu"]:not([data-part="more"])'), null, 'no Open as menu');
    assert.equal(q('.nui-lr-bar [data-action]'), null, 'no action buttons on the bar');
    assert.deepEqual([...bar.children].map((child) => child.getAttribute('data-part') ?? child.querySelector('[data-part]')?.getAttribute('data-part')),
      ['back', 'label', 'more'], 'one bar: Back, the title, ⋯');
    await click(q('.nui-lr-bar [data-part="more"]')!);
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    const labels = [...doc.querySelectorAll('[role="menu"] [data-nui-menu-item] .nui-menu-label')].map((item) => item.textContent);
    assert.deepEqual(labels, ['Done', 'Delete'], '⋯ holds Done, delete and the rest, each once');
    await click([...doc.querySelectorAll('[role="menu"] [data-nui-menu-item]')][0]!);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.deepEqual(done, ['a']);
    // A sideways swipe on the record: right to left the next one, left to right the previous one.
    const body = q('.nui-lr-reader-body')!;
    const swipe = async (from: number, to: number, dy = 0) => {
      const touch = (x: number, y: number) => ({ clientX: x, clientY: y });
      const start = new dom.window.Event('touchstart', { bubbles: true });
      Object.assign(start, { touches: [touch(from, 300)], changedTouches: [touch(from, 300)] });
      const end = new dom.window.Event('touchend', { bubbles: true });
      Object.assign(end, { touches: [], changedTouches: [touch(to, 300 + dy)] });
      await act(async () => { q('#reader')!.dispatchEvent(start); q('#reader')!.dispatchEvent(end); });
    };
    assert.ok(body.contains(q('#reader')));
    await swipe(300, 120);
    assert.equal(q('#reader')!.textContent, 'Ticket B', 'right to left: next');
    await swipe(120, 300);
    assert.equal(q('#reader')!.textContent, 'Ticket A', 'left to right: previous');
    await swipe(300, 120, 200);
    assert.equal(q('#reader')!.textContent, 'Ticket A', 'mostly vertical: a scroll');
    await swipe(10, 300);
    assert.equal(q('#reader')!.textContent, 'Ticket A', 'from the left edge: the system\'s Back, never Previous');
    // The host's swipe back stands aside (data-no-swipe-back on the touch's path) only while a right swipe is Previous.
    const touchAt = async (x: number) => {
      const start = new dom.window.Event('touchstart', { bubbles: true });
      Object.assign(start, { touches: [{ clientX: x, clientY: 300 }], changedTouches: [{ clientX: x, clientY: 300 }] });
      await act(async () => { q('#reader')!.dispatchEvent(start); q('#reader')!.dispatchEvent(new dom.window.Event('touchcancel', { bubbles: true })); });
      return body.hasAttribute('data-no-swipe-back');
    };
    assert.equal(await touchAt(200), false, 'the first record has no Previous: a right swipe stays Back');
    await swipe(300, 120);
    assert.equal(await touchAt(200), true, 'a record with one before it takes the right swipe');
    assert.equal(await touchAt(10), false, 'the left edge stays Back');
    await swipe(120, 300);
    await click(back);
    assert.equal(q('#reader'), null, 'Back closes the record');
  } finally {
    win.matchMedia = before;
  }
});

test('the document host sees only its own reader switch between phone and desktop bars', async () => {
  const win = dom.window as unknown as { matchMedia?: (query: string) => unknown };
  const before = win.matchMedia;
  const listeners = new Set<() => void>();
  let narrow = true;
  win.matchMedia = (query: string) => ({
    get matches() { return query === PHONE_WIDTH && narrow; }, media: query,
    addEventListener(_type: string, listener: () => void) { if (query === PHONE_WIDTH) listeners.add(listener); },
    removeEventListener(_type: string, listener: () => void) { listeners.delete(listener); },
  });
  const read = (id: string) => <PhoneReaderContext.Consumer>{(phone) => <div id={id}>{String(phone)}</div>}</PhoneReaderContext.Consumer>;
  try {
    await mount(<>{read('outside')}{list({ reader: () => read('inside') })}</>);
    await click(q('[data-nui-item="a"]')!);
    assert.equal(q('#inside')?.textContent, 'true');
    assert.equal(q('#outside')?.textContent, 'false');
    narrow = false;
    await act(async () => { for (const listener of listeners) listener(); });
    assert.equal(q('#inside')?.textContent, 'false');
    assert.ok(q('.nui-lr-bar [data-part="prev"]'));
    assert.ok(q('.nui-lr-bar [data-part="next"]'));
  } finally { win.matchMedia = before; }
});

test('phone record ⋯: a bar action with its own id that forwards a list action (same key) is listed once', async () => {
  const win = dom.window as unknown as { matchMedia?: (query: string) => unknown };
  const before = win.matchMedia;
  win.matchMedia = (query: string) => ({ matches: query === PHONE_WIDTH, media: query, addEventListener: () => {}, removeEventListener: () => {} });
  try {
    // As the Tickets Space does: the bar's Mark shipped is `done` (E) and runs the list's `complete` (E).
    await mount(list({
      readerLabel: (ticket) => ticket.title, wrap: false,
      readerActions: (_ticket, ctx) => [{ id: 'done', label: 'Mark shipped', icon: 'check', key: 'e', run: () => { void ctx.run('complete'); } },
        { id: 'delete', label: 'Delete', icon: 'trash', run: () => { void ctx.run('delete'); } }],
      actions: ['complete', 'delete'], handlers: { complete: () => {}, delete: () => {} },
    }));
    await click(q('[data-nui-item="a"]')!);
    await click(q('.nui-lr-bar [data-part="more"]')!);
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    const labels = [...doc.querySelectorAll('[role="menu"] [data-nui-menu-item] .nui-menu-label')].map((item) => item.textContent);
    assert.deepEqual(labels, ['Mark shipped', 'Delete'], 'the list\'s Complete (E) is the bar\'s Mark shipped (E): listed once');
  } finally {
    win.matchMedia = before;
  }
});

test('phone record page marks <html> while it shows, so the host puts its own floating buttons away (2894fa3c)', async () => {
  const win = dom.window as unknown as { matchMedia?: (query: string) => unknown };
  const before = win.matchMedia;
  win.matchMedia = (query: string) => ({ matches: query === PHONE_WIDTH, media: query, addEventListener: () => {}, removeEventListener: () => {} });
  const html = doc.documentElement;
  try {
    await mount(list({ title: { text: 'Today' }, readerLabel: (ticket) => ticket.title, wrap: false }));
    assert.equal(html.hasAttribute('data-notis-record-page'), false, 'the list alone leaves the host alone');
    await click(q('[data-nui-item="a"]')!);
    assert.ok(q('.nui-lr-bar[data-phone]'));
    assert.equal(html.hasAttribute('data-notis-record-page'), true, 'a record page marks <html>');
    await click(q('.nui-lr-bar [data-part="back"]')!);
    assert.equal(q('#reader'), null);
    assert.equal(html.hasAttribute('data-notis-record-page'), false, 'Back takes the mark away');
  } finally {
    win.matchMedia = before;
    html.removeAttribute('data-notis-record-page');
  }
});

test('phone record page drops data-notis-record-page while its ShortcutScope is hidden and restores it when shown again', async () => {
  const win = dom.window as unknown as { matchMedia?: (query: string) => unknown };
  const before = win.matchMedia;
  win.matchMedia = (query: string) => ({ matches: query === PHONE_WIDTH, media: query, addEventListener: () => {}, removeEventListener: () => {} });
  const html = doc.documentElement;
  try {
    const view = (available: boolean) => (
      <ShortcutScope owner="space-a" available={available}>
        {list({ title: { text: 'Today' }, readerLabel: (ticket) => ticket.title, wrap: false })}
      </ShortcutScope>
    );
    const render = await mount(view(true));
    await click(q('[data-nui-item="a"]')!);
    assert.equal(html.hasAttribute('data-notis-record-page'), true, 'visible Space record page marks <html>');
    await render(view(false));
    assert.equal(html.hasAttribute('data-notis-record-page'), false, 'hidden retained Space frame drops the mark');
    await render(view(true));
    assert.equal(html.hasAttribute('data-notis-record-page'), true, 'returning to the Space restores the mark while the record stays open');
  } finally {
    win.matchMedia = before;
    html.removeAttribute('data-notis-record-page');
  }
});

test('readerSwipe: far enough, mostly sideways and not from the left edge', () => {
  assert.equal(readerSwipe({ x: 300, y: 0 }, { x: 300 - READER_SWIPE_PX, y: 0 }), 'next');
  assert.equal(readerSwipe({ x: 100, y: 0 }, { x: 100 + READER_SWIPE_PX, y: 0 }), 'prev');
  assert.equal(readerSwipe({ x: 300, y: 0 }, { x: 300 - READER_SWIPE_PX + 1, y: 0 }), null, 'too short');
  assert.equal(readerSwipe({ x: 300, y: 0 }, { x: 200, y: 60 }), null, 'too steep');
  assert.equal(readerSwipe({ x: READER_EDGE_PX, y: 0 }, { x: 300, y: 0 }), null, 'from the edge');
  const root = doc.createElement('div');
  root.innerHTML = '<p id="plain">x</p><input id="field"><div id="slider" role="slider"></div>';
  doc.body.append(root);
  assert.equal(swipeOwnedByContent(root.querySelector('#plain'), root), false);
  assert.equal(swipeOwnedByContent(root.querySelector('#field'), root), true, 'a field keeps its own drags');
  assert.equal(swipeOwnedByContent(root.querySelector('#slider'), root), true);
  root.remove();
});

test('J/K step through items where the reader covers the list: full page and one pane', async () => {
  await mount(list({ openAs: 'full' }));
  await press('j');
  await press('Enter');
  assert.equal(q('#reader')!.textContent, 'Ticket A');
  await press('j');
  assert.equal(q('#reader')!.textContent, 'Ticket B', 'J opens the next item on the full page');
  await press('k');
  await press('k');
  assert.equal(q('#reader')!.textContent, 'Ticket D', 'a fresh K on the first item wraps to the last');
  await press('k', { repeat: true, up: false });
  assert.equal(q('#reader')!.textContent, 'Ticket C');
  // One pane (Panels below its minimum): the open item covers the list, which turns inert.
  const proto = dom.window.HTMLElement.prototype;
  const own = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect');
  proto.getBoundingClientRect = function getBoundingClientRect(this: HTMLElement) {
    const width = this.classList.contains('nui-panels') ? 500 : 0;
    return { width, height: 600, top: 0, left: 0, right: width, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  try {
    await mount(list());
    await click(q('[data-nui-item="b"]')!);
    assert.equal(q('.nui-panels')!.getAttribute('data-mode'), 'stacked');
    assert.ok(q('.nui-panels-list')!.hasAttribute('inert'), 'the list is covered');
    assert.equal(q('#reader')!.textContent, 'Ticket B');
    await press('j');
    assert.equal(q('#reader')!.textContent, 'Ticket C', 'J opens the next item over the list');
    assert.equal(cursorId(), 'c');
    await press('k');
    assert.equal(q('#reader')!.textContent, 'Ticket B');
  } finally {
    if (own) Object.defineProperty(proto, 'getBoundingClientRect', own);
    else Reflect.deleteProperty(proto, 'getBoundingClientRect');
  }
});

test('toast: under the list while it shows, above the reader where the open item covers the list (full page, one pane)', async () => {
  const handlers = { complete: () => {} };
  const wrap = () => q('.nui-toast-wrap');
  // Beside the reader the toast stays under the list.
  await mount(list({ actions: ['complete'], handlers }));
  await press('j');
  await press('Enter');
  await press('e');
  assert.ok(wrap()!.parentElement === q('.nui-lr-list'), 'beside the reader the toast stays under the list');
  // Full page: the list is hidden, so the toast sits on the ListReader, after the reader.
  await mount(list({ openAs: 'full', actions: ['complete'], handlers }));
  await press('j');
  await press('Enter');
  await press('e');
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  assert.ok(wrap()!.parentElement === q('.nui-lr'), 'on the full page the toast leaves the hidden list');
  assert.ok(q('.nui-lr-body')!.compareDocumentPosition(wrap()!) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  await press('Escape');
  assert.ok(wrap()!.parentElement === q('.nui-lr-list'), 'back on the list it goes under the list again');
  // One pane: the open item covers the list, which turns inert; the toast stays reachable above it.
  const proto = dom.window.HTMLElement.prototype;
  const own = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect');
  proto.getBoundingClientRect = function getBoundingClientRect(this: HTMLElement) {
    const width = this.classList.contains('nui-panels') ? 390 : 0;
    return { width, height: 800, top: 0, left: 0, right: width, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  try {
    await mount(list({ actions: ['complete'], handlers }));
    await click(q('[data-nui-item="a"]')!);
    assert.equal(q('.nui-panels')!.getAttribute('data-mode'), 'stacked');
    await press('e');
    assert.equal(q('#reader')!.textContent, 'Ticket B');
    assert.ok(wrap()!.parentElement === q('.nui-lr'), 'in one pane the toast sits above the reader');
    assert.ok(!wrap()!.closest('[inert], [aria-hidden="true"]'), 'not inside the covered list');
    assert.match(cssRule('.nui-toast-wrap') ?? '', /z-index: 8;/);
  } finally {
    if (own) Object.defineProperty(proto, 'getBoundingClientRect', own);
    else Reflect.deleteProperty(proto, 'getBoundingClientRect');
  }
});

test('reader bar: wrap={false} keeps Prev/Next at the edges', async () => {
  await mount(list({ wrap: false }));
  await click(q('[data-nui-item="a"]')!);
  const prev = q('.nui-lr-bar button[aria-label="Previous"]') as HTMLButtonElement;
  assert.equal(prev.getAttribute('aria-disabled'), 'true');
  assert.equal(prev.disabled, false, 'it stays focusable');
  prev.focus();
  await click(prev);
  assert.equal(q('#reader')!.textContent, 'Ticket A', 'a press at the edge does nothing');
  assert.equal(doc.activeElement, prev, 'and the focus stays on it');
});

test('center peek: J wraps from the last item to the first', async () => {
  await mount(list({ openAs: ['center', 'side'] }));
  await click(q('[data-nui-item="d"]')!);
  assert.equal(q('#reader')!.textContent, 'Ticket D');
  await press('j');
  assert.equal(q('#reader')!.textContent, 'Ticket A');
});

test('groups and empty state', async () => {
  await mount(list({ groupBy: (t) => (t.id < 'c' ? { id: 'one', label: 'First' } : { id: 'two', label: 'Second' }) }));
  assert.deepEqual([...doc.querySelectorAll('.nui-group-label')].map((h) => h.textContent), ['First', 'Second']);
  assert.deepEqual([...doc.querySelectorAll('.nui-group-count')].map((h) => h.textContent), ['2', '2'], 'counts');
  await mount(list({ groupCounts: false, groupBy: () => ({ id: 'one', label: 'First' }) }));
  assert.equal(q('.nui-group-count'), null);
  await mount(list({ items: [] }));
  assert.equal(q('.nui-empty-title')!.textContent, 'Nothing here yet');
});

test('selection bar step-down: full pill, then without keycaps, then icons only', () => {
  const widths = { '': 520, nokeys: 430, icons: 260, nonote: 180 } as const;
  const measure = (fit: keyof typeof widths) => widths[fit];
  assert.equal(chooseFit(measure, 600), '');
  assert.equal(chooseFit(measure, 480), 'nokeys');
  assert.equal(chooseFit(measure, 300), 'icons');
  assert.equal(chooseFit(measure, 100), 'icons', 'icons only is the floor');
  assert.equal(chooseFit(measure, 200, true), 'nonote', 'with a note, icons without the note come last');
  assert.equal(chooseFit(measure, 100, true), 'nonote', 'and are the floor');
  assert.equal(chooseFit(measure, 300, true), 'icons', 'the note stays while icons fit');
});

// ---- toolkit gaps (A4) ----

test('actions resolve live: a new label shows at once (locale change), string labels work', async () => {
  const render = await mount(list({ actions: [{ id: 'flag', label: 'Flag', run: () => {} }] }));
  await press('j');
  await press('x');
  assert.equal(q('.nui-sb-btn[data-action="flag"]')!.getAttribute('aria-label'), 'Flag');
  await render(list({ actions: [{ id: 'flag', label: { en: 'Signaler', fr: 'Signaler' }, run: () => {} }] }));
  assert.equal(q('.nui-sb-btn[data-action="flag"]')!.getAttribute('aria-label'), 'Signaler');
});

test('toast: toast undefined turns the default off; a run can cancel or report failed items', async () => {
  const runs: string[][] = [];
  let reply: unknown = undefined;
  await mount(list({
    actions: [{ id: 'complete', toast: undefined }, 'star'],
    handlers: {
      complete: (items: Ticket[]) => { runs.push(items.map((t) => t.id)); },
      star: (items: Ticket[]) => { runs.push(items.map((t) => t.id)); return reply as void; },
    },
  }));
  await press('j');
  await press('e');
  assert.deepEqual(runs, [['a']]);
  assert.equal(q('.nui-toast'), null, 'no toast after toast: undefined');
  // A cancelled run: no toast, the selection stays.
  await press('x');
  await press('j', { shift: true });
  reply = { cancelled: true };
  await press('s');
  assert.equal(q('.nui-toast'), null);
  assert.deepEqual(selectedIds(), ['b', 'c']);
  // Failed items stay selected, the rest leave the selection, the toast says how many.
  reply = { failed: [TICKETS[2]] };
  await press('s');
  assert.deepEqual(selectedIds(), ['c']);
  assert.equal(q('.nui-toast')!.textContent, '1 item changed. 1 item could not be changed. It stays selected.');
  assert.equal(q('.nui-toast')!.getAttribute('data-tone'), 'danger');
});

test('afterAction: a bulk action clears the selection by default, keep leaves it', async () => {
  await mount(list({ actions: ['star'], handlers: { star: () => {} } }));
  await press('j');
  await press('x');
  await press('s');
  assert.deepEqual(selectedIds(), []);
  await mount(list({ actions: ['star'], handlers: { star: () => {} }, afterAction: 'keep' }));
  await press('j');
  await press('x');
  await press('s');
  assert.deepEqual(selectedIds(), ['a']);
});

test('icons: an action icon may be an element, drawn in the bar', async () => {
  await mount(list({ actions: [{ id: 'flag', label: 'Flag', icon: <svg data-flag-icon="" />, run: () => {} }] }));
  await press('j');
  await press('x');
  assert.ok(q('.nui-sb-btn[data-action="flag"] [data-flag-icon]'));
});

test('controlled selection: the owner holds the ids and can refuse a change', async () => {
  const changes: string[][] = [];
  let selected: string[] = ['b'];
  const props = () => list({ actions: ['star'], handlers: { star: () => {} }, selected,
    onSelectedChange: (ids) => { changes.push(ids); } });
  const render = await mount(props());
  assert.deepEqual(selectedIds(), ['b']);
  await press('j');
  await press('x');
  assert.deepEqual(changes.at(-1), ['a', 'b'], 'changes come in list order');
  assert.deepEqual(selectedIds(), ['b'], 'refused: the prop still says b');
  selected = ['a', 'b'];
  await render(props());
  assert.deepEqual(selectedIds(), ['a', 'b']);
});

test('drag: rows are draggable; a selected row carries the whole selection in list order', async () => {
  const dragged: string[][] = [];
  await mount(list({ actions: ['star'], handlers: { star: () => {} }, draggable: (t) => t.id !== 'd',
    onDragStart: (items) => { dragged.push(items.map((t) => t.id)); } }));
  assert.equal(q('[data-nui-item="a"]')!.getAttribute('draggable'), 'true');
  assert.equal(q('[data-nui-item="d"]')!.getAttribute('draggable'), null);
  const data = new Map<string, string>();
  const drag = async (id: string) => {
    const event = new dom.window.Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { setData: (k: string, v: string) => data.set(k, v), effectAllowed: '' } });
    await act(async () => { q(`[data-nui-item="${id}"]`)!.dispatchEvent(event); });
  };
  await drag('b');
  assert.deepEqual(dragged.at(-1), ['b']);
  await press('j');
  await press('j');
  await press('j');
  await press('x');
  await press('k');
  await press('k');
  await press('x');
  await drag('c');
  assert.deepEqual(dragged.at(-1), ['a', 'c']);
  assert.equal(data.get(LIST_DRAG_TYPE), JSON.stringify(['a', 'c']));
});

test('reader bar: its label per item; the reader body starts at the top for each item', async () => {
  await mount(list({ readerLabel: (t) => `#${t.id}` }));
  await click(q('[data-nui-item="a"]')!);
  assert.equal(q('[data-part="label"]')!.textContent, '#a');
  const body = q('.nui-lr-reader-body')!;
  let top = 120;
  Object.defineProperty(body, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
  await press('j');
  assert.equal(q('[data-part="label"]')!.textContent, '#b');
  assert.equal(top, 0);
});

test('reader ctx: ctx.run runs a list action on the open item with the list toast, Undo and the E move-on', async () => {
  const ran: string[][] = [];
  let undone = 0;
  const outcomes: string[] = [];
  await mount(list({
    actions: ['complete'],
    handlers: { complete: (done: Ticket[]) => { ran.push(done.map((t) => t.id)); return () => { undone += 1; }; } },
    reader: readerWith((_ticket, ctx) => (
      <>
        <button type="button" id="done" onClick={() => { void ctx.run('complete').then((o) => { outcomes.push(o.status); }); }}>
          {ctx.actions.map((action) => action.id).join(',')}
        </button>
        <button type="button" id="other" onClick={() => { void ctx.run('archive').then((o) => { outcomes.push(o.status); }); }}>
          Archive
        </button>
      </>
    )),
  }));
  await click(q('[data-nui-item="b"]')!);
  assert.equal(q('#done')!.textContent, 'complete', 'ctx.actions lists the actions that apply to the open item');
  await click(q('#done')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(ran, [['b']]);
  assert.deepEqual(outcomes, ['done']);
  assert.equal(q('.nui-toast-words')!.textContent, '1 item completed.');
  assert.ok(q('.nui-toast-btn'), 'Undo is offered');
  assert.equal(q('#reader')!.textContent, 'Ticket C', 'an E action moves the reader on, as its key does');
  assert.equal(cursorId(), 'c');
  await press('z');
  assert.equal(undone, 1);
  // An id the list does not have (archive has no handler) runs nothing.
  await click(q('#other')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(outcomes, ['done', 'cancelled']);
  assert.deepEqual(ran, [['b']]);
});

test('reader ctx: ctx.busy shows a running action and a second run while it runs says busy', async () => {
  let finish: () => void = () => {};
  let calls = 0;
  const outcomes: string[] = [];
  await mount(list({
    actions: ['star'],
    handlers: { star: () => { calls += 1; return new Promise<void>((r) => { finish = r; }); } },
    reader: readerWith((_ticket, ctx) => (
      <button type="button" id="star" aria-busy={ctx.busy.has('star') || undefined}
        onClick={() => { void ctx.run('star').then((o) => { outcomes.push(o.status); }); }}>Star</button>
    )),
  }));
  await click(q('[data-nui-item="a"]')!);
  await click(q('#star')!);
  assert.equal(q('#star')!.getAttribute('aria-busy'), 'true');
  await click(q('#star')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(calls, 1);
  assert.deepEqual(outcomes, ['busy']);
  await act(async () => { finish(); await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(outcomes, ['busy', 'done']);
  assert.equal(q('#star')!.getAttribute('aria-busy'), null);
  assert.equal(q('.nui-toast-words')!.textContent, '1 item starred.');
});

test('reader bar: ctx.run on an action with options opens its picker at the bar button; a choice runs it, Escape cancels', async () => {
  const moved: Array<[string[], string]> = [];
  const outcomes: string[] = [];
  await mount(list({
    actions: [{ id: 'move', options: [{ value: 'inbox', label: 'Inbox' }, { value: 'later', label: 'Later' }],
      value: () => 'inbox' }],
    handlers: { move: (items: Ticket[], choice) => { moved.push([items.map((t) => t.id), choice!.value]); } },
    readerActions: (_ticket, ctx) => [
      { id: 'move', label: 'Move', icon: 'tray-arrow-up',
        run: () => ctx.run('move').then((o) => { outcomes.push(o.status); }) },
      { id: 'later', label: 'Later', icon: 'clock',
        run: () => ctx.run('move', { value: 'later', label: 'Later' }).then((o) => { outcomes.push(o.status); }) },
    ],
  }));
  const moveBtn = () => q('[data-part="actions"] [data-action="move"]')!;
  await click(q('[data-nui-item="b"]')!);
  await act(async () => { moveBtn().focus(); });
  await click(moveBtn());
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const menu = q('[role="menu"]')!;
  assert.equal(menu.getAttribute('aria-label'), 'Move to…');
  const items = [...menu.querySelectorAll('[data-nui-menu-item]')];
  assert.deepEqual(items.map((i) => i.textContent), ['Inbox', 'Later']);
  assert.equal(items[0]!.getAttribute('aria-checked'), 'true');
  assert.deepEqual(outcomes, [], 'the run waits for a choice');
  await click(items[1]!);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(moved, [[['b'], 'later']]);
  assert.deepEqual(outcomes, ['done']);
  assert.equal(q('[role="menu"]'), null);
  assert.equal(doc.activeElement, moveBtn(), 'focus goes back to the bar button');
  // Escape closes the picker unchosen: the run settles cancelled and the reader stays open.
  await click(moveBtn());
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  assert.ok(q('[role="menu"]'));
  await press('Escape');
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(q('[role="menu"]'), null);
  assert.deepEqual(outcomes, ['done', 'cancelled']);
  assert.equal(q('#reader')!.textContent, 'Ticket B', 'Escape closed the picker, not the reader');
  assert.deepEqual(moved, [[['b'], 'later']]);
  // With an option the run happens at once, no picker.
  await click(q('[data-part="actions"] [data-action="later"]')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(q('[role="menu"]'), null);
  assert.deepEqual(moved, [[['b'], 'later'], [['b'], 'later']]);
  assert.deepEqual(outcomes, ['done', 'cancelled', 'done']);
});

test('reader bar: More holds the open item actions (the half of a pair that fits) and runs one; ctx.actionsMenu is the same menu', async () => {
  interface Job { id: string; title: string; paused: boolean }
  const jobs: Job[] = [{ id: 'a', title: 'A', paused: false }, { id: 'b', title: 'B', paused: true }];
  const resumed: string[][] = [];
  const deleted: string[][] = [];
  const render = await mount(
    <ListReader<Job> items={jobs} row={(job) => <Row title={job.title} />}
      reader={(job) => <article id="reader">{job.title}</article>}
      actions={[{ id: 'pause', appliesTo: (j) => !j.paused }, { id: 'resume', appliesTo: (j) => j.paused }, 'delete']}
      handlers={{ pause: () => {}, resume: (items: Job[]) => { resumed.push(items.map((j) => j.id)); },
        delete: (items: Job[]) => { deleted.push(items.map((j) => j.id)); } }} />,
  );
  await click(q('[data-nui-item="b"]')!);
  const trigger = q('.nui-lr-bar [data-part="more"]')!;
  assert.equal(trigger.getAttribute('aria-label'), 'More');
  await click(trigger);
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const labels = () => [...doc.querySelectorAll('[role="menu"] [data-nui-menu-item] .nui-menu-label')].map((i) => i.textContent);
  assert.deepEqual(labels(), ['Resume', 'Delete']);
  assert.equal(q('[role="menu"]')!.getAttribute('aria-label'), 'Actions');
  await click([...doc.querySelectorAll('[role="menu"] [data-nui-menu-item]')][1]!);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(deleted, [['b']]);
  assert.equal(q('.nui-toast-words')!.textContent, '1 item deleted.');
  assert.equal(q('[role="menu"]'), null);
  // No action applies: no menu.
  await render(
    <ListReader<Job> items={jobs} row={(job) => <Row title={job.title} />}
      reader={(job, ctx) => <article id="reader">{job.title}{ctx.actionsMenu ?? <span id="no-actions" />}</article>}
      actions={[{ id: 'pause', appliesTo: (j) => !j.paused }]} handlers={{ pause: () => {} }} />,
  );
  assert.ok(q('#no-actions'));
  assert.equal(q('.nui-lr-bar [data-part="more"]'), null);
  assert.deepEqual(resumed, []);
});

test('reader bar: a page adds its own items to More (useReaderMenuItems), before the danger actions, and they leave with it', async () => {
  interface Note { id: string; title: string; history: boolean }
  const notes: Note[] = [{ id: 'a', title: 'A', history: true }, { id: 'b', title: 'B', history: false }];
  const opened: string[] = [];
  const historyA = [{ id: 'version-history', label: 'Version history', icon: 'clock', key: 'mod+shift+h',
    run: () => { opened.push('a'); } }];
  function Page({ note }: { note: Note }) {
    useReaderMenuItems(note.history ? historyA : null);
    return <article id="reader">{note.title}</article>;
  }
  await mount(
    <ListReader<Note> items={notes} row={(note) => <Row title={note.title} />} reader={(note) => <Page note={note} />}
      actions={['star', 'delete']} handlers={{ star: () => {}, delete: () => {} }} />,
  );
  const labels = () => [...doc.querySelectorAll('[role="menu"] [data-nui-menu-item] .nui-menu-label')].map((i) => i.textContent);
  await click(q('[data-nui-item="a"]')!);
  await click(q('.nui-lr-bar [data-part="more"]')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  assert.deepEqual(labels(), ['Star', 'Version history', 'Delete']);
  assert.ok(q('[role="menu"] [data-nui-keys="mod+shift+h"]'), 'the item shows its shortcut');
  await click([...doc.querySelectorAll('[role="menu"] [data-nui-menu-item]')][1]!);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(opened, ['a']);
  assert.equal(q('[role="menu"]'), null);
  // A page that offers nothing (an HTML page, a read-only record): the Space's actions only.
  await click(q('[data-nui-item="b"]')!);
  await click(q('.nui-lr-bar [data-part="more"]')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  assert.deepEqual(labels(), ['Star', 'Delete']);
});

test('reader bar: in the center dialog an action key acts on the open item through the bar More menu; row menus leave their keys to the list', async () => {
  const starred: string[][] = [];
  await mount(list({
    openAs: ['center', 'side'],
    actions: ['star'],
    handlers: { star: (items: Ticket[]) => { starred.push(items.map((ticket) => ticket.id)); } },
  }));
  const accelerators = () => engine.registry.all().filter((entry) => entry.def.id.startsWith('notis.menu-key:'));
  assert.ok(q('.nui-row-more'), 'rows draw their More menu');
  assert.equal(accelerators().length, 0, 'row menus register no keys');
  await press('j');
  await press('Enter');
  assert.ok(q('.nui-lr-center [role="dialog"]'), 'the center dialog is open');
  assert.equal(accelerators().length, 2, 'the reader menu: S at route and at modal scope');
  await press('j');
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  await press('s');
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(starred, [['b']], 'S starred the open item, the list keys rest under the dialog');
  assert.ok(q('.nui-lr-center [role="dialog"]'), 'the dialog stays open');
});

test('loading: the skeleton fills the visible pane and the title keeps its count slot (VIEW-046)', async () => {
  const proto = dom.window.HTMLElement.prototype;
  const offset = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
  const client = Object.getOwnPropertyDescriptor(dom.window.Element.prototype, 'clientHeight');
  Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) {
    return this.classList.contains('nui-row-skel') ? 52 : this.classList.contains('nui-group-head') ? 30 : 0;
  } });
  Object.defineProperty(dom.window.Element.prototype, 'clientHeight', { configurable: true, get(this: Element) {
    return this.classList.contains('nui-lr-scroll') ? 760 : 0;
  } });
  try {
    await mount(list({ items: [], loading: true }));
    assert.equal(doc.querySelectorAll('.nui-row-skel').length, 15, '760 px of pane over 52 px rows, not a fixed 8');
    await mount(list({ items: [], loading: true, groupBy: () => ({ id: 'open', label: 'Open' }) }));
    assert.equal(doc.querySelectorAll('.nui-row-skel').length, 15, 'the group head takes its height first: ceil(730 / 52)');
  } finally {
    if (offset) Object.defineProperty(proto, 'offsetHeight', offset); else delete (proto as { offsetHeight?: number }).offsetHeight;
    if (client) Object.defineProperty(dom.window.Element.prototype, 'clientHeight', client);
    else delete (dom.window.Element.prototype as { clientHeight?: number }).clientHeight;
  }

  await mount(list({ items: [], loading: true, title: { text: 'Tickets', count: undefined } }));
  const slot = q('.nui-lr-title-count');
  assert.ok(slot?.hasAttribute('data-reserved'), 'a title that names a count reserves its slot while it loads');
  assert.equal(slot?.getAttribute('aria-hidden'), 'true');
  await mount(list({ title: { text: 'Tickets', count: 4 } }));
  assert.equal(q('.nui-lr-title-count')!.textContent, '4');
  assert.equal(q('.nui-lr-title-count')!.hasAttribute('data-reserved'), false);
  await mount(list({ items: [], loading: true, title: { text: 'Tickets' } }));
  assert.equal(q('.nui-lr-title-count'), null, 'a title with no count reserves nothing');
  // The slot is the same width before and after the count arrives: the rule that gives it 2ch is not gated on data-reserved.
  const css = readFileSync(new URL('../toolkit.css', import.meta.url), 'utf8');
  const rule = css.split('\n').find((line) => line.startsWith('.nui-lr-title-count {'))!;
  assert.match(rule, /min-width: 2ch/, 'the count slot keeps 2ch once the count is shown');
  assert.equal(css.includes('.nui-lr-title-count[data-reserved]'), false, 'no reserved-only width that a loaded count would lose');
});

test('loading: skeleton rows first, Load more at the end, J on the last row loads more', async () => {
  await mount(list({ items: [], loading: true }));
  assert.equal(doc.querySelectorAll('.nui-row-skel').length, 8);
  assert.equal(q('.nui-lr-scroll')!.getAttribute('aria-busy'), 'true');
  let loads = 0;
  const render = await mount(list({ reader: undefined, hasMore: true, onLoadMore: () => { loads += 1; } }));
  await click(q('.nui-lr-more button')!);
  assert.equal(loads, 1);
  assert.equal(q('.nui-lr-more button')!.textContent, 'Load more');
  for (let i = 0; i < 4; i += 1) await press('j');
  assert.equal(cursorId(), 'd');
  await press('j');
  assert.equal(loads, 2, 'J on the last row loads more instead of wrapping');
  assert.equal(cursorId(), 'd');
  await render(list({ reader: undefined, hasMore: true, loadingMore: true, onLoadMore: () => { loads += 1; } }));
  assert.equal(q('.nui-lr-more button')!.textContent, 'Loading…');
  assert.ok((q('.nui-lr-more button') as HTMLButtonElement).disabled);
});

test('pending and disabled rows: shown, never selected or acted on; disabled ones do not open', async () => {
  const ran: string[][] = [];
  await mount(list({ actions: ['star'], handlers: { star: (items: Ticket[]) => { ran.push(items.map((t) => t.id)); } },
    isPending: (t) => t.id === 'b', isDisabled: (t) => t.id === 'c' }));
  assert.ok(q('[data-nui-item="b"]')!.hasAttribute('data-pending'));
  assert.equal(q('[data-nui-item="c"]')!.getAttribute('aria-disabled'), 'true');
  await press('j');
  await press('j');
  await press('x');
  assert.deepEqual(selectedIds(), [], 'a pending row is not selected');
  await press('a', { meta: true });
  assert.deepEqual(selectedIds(), ['a', 'd'], 'select all skips pending and disabled rows');
  await press('s');
  assert.deepEqual(ran, [['a', 'd']]);
  await click(q('[data-nui-item="c"]')!);
  assert.equal(q('#reader'), null, 'a disabled row does not open');
  await click(q('[data-nui-item="b"]')!);
  assert.equal(q('#reader')!.textContent, 'Ticket B', 'a pending row still opens');
});

test('with nothing selected, a key skips a pending cursor or open row and still acts on a free one', async () => {
  const ran: string[][] = [];
  await mount(list({ actions: ['star'], handlers: { star: (items: Ticket[]) => { ran.push(items.map((t) => t.id)); } },
    isPending: (t) => t.id === 'b' }));
  await press('j');
  await press('j');
  await press('s');
  assert.deepEqual(ran, [], 'the pending cursor row is not acted on');
  await click(q('[data-nui-item="b"]')!);
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  await press('s');
  assert.deepEqual(ran, [], 'the pending open row is not acted on');
  await click(q('[data-nui-item="a"]')!);
  await press('s');
  assert.deepEqual(ran, [['a']], 'a free row still is');
});

test('pending while a run lasts: its items leave the selection, the failed ones come back when it ends', async () => {
  // The page marks the items it works on as pending while the run lasts, as the Portal pages do.
  let release: () => void = () => {};
  let clearMarks: () => void = () => {};
  function Page({ afterAction, clearFirst = true }: { afterAction?: 'clear' | 'keep'; clearFirst?: boolean }) {
    const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
    clearMarks = () => setPending(new Set());
    return list({
      actions: ['star'], afterAction,
      isPending: (ticket) => pending.has(ticket.id),
      handlers: {
        star: async (items: Ticket[]) => {
          setPending(new Set(items.map((ticket) => ticket.id)));
          await new Promise<void>((resolve) => { release = resolve; });
          if (clearFirst) setPending(new Set());
          return { failed: items.filter((ticket) => ticket.id === 'b') };
        },
      },
    });
  }
  const selectAB = async () => { await press('j'); await press('x'); await press('j', { shift: true }); };
  await mount(<Page />);
  await selectAB();
  await press('s');
  assert.ok(q('[data-nui-item="a"]')!.hasAttribute('data-pending'));
  assert.deepEqual(selectedIds(), [], 'pending rows are out of the selection while the run lasts');
  await act(async () => { release(); });
  assert.deepEqual(selectedIds(), ['b']);
  assert.equal(q('.nui-toast')!.textContent, '1 item changed. 1 item could not be changed. It stays selected.');
  // The page clears its marks only after the run ended: b is back at once and stays.
  await mount(<Page clearFirst={false} />);
  await selectAB();
  await press('s');
  await act(async () => { release(); });
  assert.deepEqual(selectedIds(), ['b']);
  await act(async () => { clearMarks(); });
  assert.deepEqual(selectedIds(), ['b']);
  // afterAction 'keep': the whole selection comes back.
  await mount(<Page afterAction="keep" />);
  await selectAB();
  await press('s');
  await act(async () => { release(); });
  assert.deepEqual(selectedIds(), ['a', 'b']);
});

test('mixed status selection offers both eligible actions with counts and runs only its matching subset', async () => {
  interface Job { id: string; title: string; paused: boolean }
  const jobs: Job[] = [{ id: 'a', title: 'A', paused: false }, { id: 'b', title: 'B', paused: true }];
  const paused: string[][] = [];
  await mount(
    <ListReader<Job> items={jobs} row={(job) => <Row title={job.title} />}
      actions={[{ id: 'pause', appliesTo: (j) => !j.paused }, { id: 'resume', appliesTo: (j) => j.paused },
        { id: 'enable' }, { id: 'disable' }]}
      handlers={{ pause: (items: Job[]) => { paused.push(items.map((j) => j.id)); }, resume: () => {}, enable: () => {},
        disable: () => {} }} />,
  );
  await press('j');
  await press('x');
  await press('j', { shift: true });
  const buttons = [...doc.querySelectorAll('.nui-sb-btn')].map((b) => b.getAttribute('data-action'));
  assert.deepEqual(buttons, ['pause', 'resume', 'enable', 'clear'], 'both status halves; Enable and Disable fit every row, so one');
  assert.equal(q('.nui-sb-btn[data-action="pause"]')!.getAttribute('aria-label'), 'Pause (1)');
  assert.equal(q('.nui-sb-btn[data-action="resume"]')!.getAttribute('aria-label'), 'Resume (1)');
  await click(q('.nui-sb-btn[data-action="pause"]')!);
  assert.deepEqual(paused, [['a']]);
  // Pure: all paused shows resume.
  const actions = resolveActions<Job>([{ id: 'pause', appliesTo: (j) => !j.paused, run: () => {} },
    { id: 'resume', appliesTo: (j) => j.paused, run: () => {} }]);
  assert.deepEqual(availableActions(actions, [jobs[1]!]).map((a) => a.id), ['resume']);
});

test('mixed Skills offer Enable and Disable counts and each runs only on eligible rows', async () => {
  interface Skill { id: string; title: string; enabled: boolean }
  const skills = [{ id: 'a', title: 'A', enabled: true }, { id: 'b', title: 'B', enabled: false },
    { id: 'c', title: 'C', enabled: false }];
  for (const chosen of ['enable', 'disable'] as const) {
    const changed: string[][] = [];
    await mount(<ListReader<Skill> items={skills} row={(skill) => <Row title={skill.title} />}
      actions={[{ id: 'enable', appliesTo: (skill) => !skill.enabled }, { id: 'disable', appliesTo: (skill) => skill.enabled }]}
      handlers={{ enable: (items) => { changed.push(items.map((item) => item.id)); },
        disable: (items) => { changed.push(items.map((item) => item.id)); } }} />);
    await press('j');
    await press('a', { meta: true });
    assert.equal(q('.nui-sb-btn[data-action="enable"]')!.getAttribute('aria-label'), 'Enable (2)');
    assert.equal(q('.nui-sb-btn[data-action="disable"]')!.getAttribute('aria-label'), 'Disable (1)');
    await click(q(`.nui-sb-btn[data-action="${chosen}"]`)!);
    assert.deepEqual(changed, [chosen === 'enable' ? ['b', 'c'] : ['a']]);
  }
});

test('partial results name exact changed and failed counts in English and French', () => {
  assert.deepEqual(failedItemsWords(1, 2), {
    en: '2 items changed. 1 item could not be changed. It stays selected.',
    fr: '2 éléments modifiés. 1 élément n’a pas pu être modifié. Il reste sélectionné.',
  });
  assert.deepEqual(failedItemsWords(3, 1), {
    en: '1 item changed. 3 items could not be changed. They stay selected.',
    fr: '1 élément modifié. 3 éléments n’ont pas pu être modifiés. Ils restent sélectionnés.',
  });
  assert.deepEqual(failedItemsWords(1), {
    en: '1 item could not be changed. It stays selected.',
    fr: '1 élément n’a pas pu être modifié. Il reste sélectionné.',
  }, 'callers without a changed count keep the failed count alone');
});

test('busy: a running action shows busy in the bar and ignores a second press', async () => {
  let finish: () => void = () => {};
  let calls = 0;
  await mount(list({ actions: ['star'], handlers: { star: () => { calls += 1; return new Promise<void>((r) => { finish = r; }); } },
    afterAction: 'keep' }));
  await press('j');
  await press('x');
  await press('s');
  const button = q('.nui-sb-btn[data-action="star"]') as HTMLButtonElement;
  assert.equal(button.getAttribute('aria-busy'), 'true');
  assert.ok(button.disabled);
  await press('s');
  assert.equal(calls, 1);
  await act(async () => { finish(); });
  assert.equal((q('.nui-sb-btn[data-action="star"]') as HTMLButtonElement).disabled, false);
});

test('pickers: an action with options opens a menu at its bar button and passes the choice', async () => {
  const moved: Array<[string[], string]> = [];
  await mount(list({
    actions: [{ id: 'move', options: [{ value: 'inbox', label: 'Inbox' }, { value: 'later', label: 'Later' }],
      value: () => 'inbox' }],
    handlers: { move: (items: Ticket[], choice) => { moved.push([items.map((t) => t.id), choice!.value]); } },
  }));
  await press('j');
  await press('x');
  await press('m');
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const items = [...doc.querySelectorAll('[role="menu"] [data-nui-menu-item]')];
  assert.deepEqual(items.map((i) => i.textContent), ['Inbox', 'Later']);
  assert.equal(items[0]!.getAttribute('aria-checked'), 'true');
  await click(items[1]!);
  assert.deepEqual(moved, [[['a'], 'later']]);
  assert.equal(q('[role="menu"]'), null);
});

test('groups fold: a collapsible heading hides its rows from view and from J/K', async () => {
  await mount(list({ reader: undefined, collapsible: true,
    groupBy: (t) => (t.id < 'c' ? { id: 'one', label: 'First' } : { id: 'two', label: 'Second' }) }));
  const toggle = q('.nui-group-toggle')!;
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  await click(toggle);
  assert.equal(q('[data-nui-item="a"]'), null);
  await press('j');
  assert.equal(cursorId(), 'c');
});

test('open item in the page URL outside a Space: open pushes ?open=, popstate restores', async () => {
  await mount(list());
  await click(q('[data-nui-item="b"]')!);
  assert.equal(new URL(dom.window.location.href).searchParams.get('open'), 'b');
  await act(async () => {
    dom.window.history.replaceState(null, '', '/space?open=c');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  });
  assert.equal(q('#reader')!.textContent, 'Ticket C');
  await press('Escape');
  assert.equal(new URL(dom.window.location.href).searchParams.get('open'), null);
  dom.window.history.replaceState(null, '', '/space?open=d');
  await mount(list());
  // mount() resets the URL; set it after the reset to check a fresh mount reads it.
  dom.window.history.replaceState(null, '', '/space?open=d');
  await act(async () => { dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate')); });
  assert.equal(q('#reader')!.textContent, 'Ticket D');
  await mount(list({ openInUrl: false }));
  await click(q('[data-nui-item="a"]')!);
  assert.equal(new URL(dom.window.location.href).searchParams.get('open'), null, 'openInUrl={false}: local only');
});

test("open item in a Space URL: a write the host refuses puts the list back on the URL's item and says so (G-URL)", async () => {
  let params: Record<string, string> = {};
  let refuseNext = false;
  const calls: Array<Record<string, string>> = [];
  const runtime = runtimeWith({
    navigate: async (target: { [key: string]: unknown }) => {
      const next = target.params as Record<string, string>;
      calls.push(next);
      if (refuseNext) throw new Error('refused');
      params = next;
    },
  } as Partial<NotisRuntime>);
  const render = () => <NotisProvider runtime={{ ...runtime, context: { params, locale: 'en' } } as NotisRuntime}>
    {list()}</NotisProvider>;
  await mount(render());
  await click(q('[data-nui-item="b"]')!);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.deepEqual(params, { open: 'b' });
  await mount(render());
  assert.equal(q('#reader')!.textContent, 'Ticket B', 'the confirmed URL opens B');
  refuseNext = true;
  await click(q('[data-nui-item="c"]')!);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.deepEqual(calls.at(-1), { open: 'c' }, 'the list asked the host for C');
  assert.equal(q('#reader')!.textContent, 'Ticket B', 'refused: the reader goes back to the URL\'s item');
  assert.equal(q('.nui-toast-words')?.textContent, LIST_READER_WORDS.notMoved.en);
  refuseNext = false;
  await click(q('[data-nui-item="c"]')!);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.deepEqual(params, { open: 'c' }, 'a second try goes through');
});

test('onOpenChange returning false keeps the open item: click, J, Escape and Back leave reader, cursor and URL', async () => {
  let dirty = false;
  const asked: Array<string | null> = [];
  const opened: Array<string | null> = [];
  const url = () => new URL(dom.window.location.href).searchParams.get('open');
  await mount(list({
    onOpenChange: (id) => { asked.push(id); return !dirty; },
    onOpen: (ticket) => { opened.push(ticket?.id ?? null); },
  }));
  await click(q('[data-nui-item="b"]')!);
  assert.equal(url(), 'b');
  dirty = true;
  await click(q('[data-nui-item="c"]')!);
  assert.equal(asked.at(-1), 'c');
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  assert.equal(cursorId(), 'b', 'the cursor goes back to the kept item');
  assert.equal(url(), 'b');
  await press('j');
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  assert.equal(cursorId(), 'b');
  await press('Escape');
  assert.equal(asked.at(-1), null);
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  // Back: the URL already moved, so the list puts it back on the kept item.
  await act(async () => {
    dom.window.history.replaceState(null, '', '/space');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  });
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  assert.equal(url(), 'b');
  assert.deepEqual(opened, ['b'], 'onOpen runs only for opens that happened');
  dirty = false;
  await click(q('[data-nui-item="c"]')!);
  assert.equal(q('#reader')!.textContent, 'Ticket C');
  assert.equal(url(), 'c');
  await act(async () => {
    dom.window.history.replaceState(null, '', '/space');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  });
  assert.equal(asked.at(-1), null, 'Back reaches onOpenChange');
  assert.equal(q('#reader'), null);
});

test('onOpenChange says why: autoOpen is auto, a click or a key is user, Back is url', async () => {
  const asked: Array<[string | null, OpenChangeReason]> = [];
  await withPanelsWidth(1000, async () => { await mount(list({ autoOpen: true, onOpenChange: (id, reason) => { asked.push([id, reason]); } })); });
  assert.deepEqual(asked, [['a', 'auto']]);
  await click(q('[data-nui-item="b"]')!);
  await press('j');
  assert.deepEqual(asked.slice(1), [['b', 'user'], ['c', 'user']]);
  await act(async () => {
    dom.window.history.replaceState(null, '', '/space?open=a');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  });
  assert.deepEqual(asked.at(-1), ['a', 'url']);
  assert.equal(q('#reader')!.textContent, 'Ticket A');
});

test('apiRef: open an item at a section', async () => {
  const api: { current: ListReaderApi | null } = { current: null };
  const shown: Array<string | null> = [];
  await mount(list({ apiRef: api, reader: (t, ctx) => { shown.push(ctx.section); return <article id="reader"><h2 data-section="notes">Notes</h2>{t.title}</article>; } }));
  await act(async () => { api.current!.open('c', { section: 'notes' }); });
  assert.equal(q('#reader')!.textContent, 'NotesTicket C');
  assert.equal(shown.at(-1), 'notes');
  await press('j');
  assert.equal(shown.at(-1), null, 'another item opens at its top');
});

test('onOpenChange: a refusal says why in the list toast; apiRef open and close say whether they happened', async () => {
  const api: { current: ListReaderApi | null } = { current: null };
  let verdict: OpenChangeVerdict;
  let result: boolean | undefined;
  const words = () => q('.nui-toast-words')?.textContent ?? null;
  await mount(list({ apiRef: api, onOpenChange: () => verdict }));
  await click(q('[data-nui-item="b"]')!);
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  assert.equal(q('.nui-toast'), null, 'an open the page lets happen says nothing');
  verdict = false;
  await click(q('[data-nui-item="c"]')!);
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  assert.equal(words(), 'Save or cancel your changes first.');
  verdict = w('Finish the review first.', 'Termine la relecture d’abord.');
  await act(async () => { result = api.current!.open('d', { section: 'notes' }); });
  assert.equal(result, false);
  assert.equal(words(), 'Finish the review first.', 'the page\'s own words');
  verdict = 'Still saving.';
  await act(async () => { result = api.current!.close(); });
  assert.equal(result, false);
  assert.equal(words(), 'Still saving.');
  verdict = '  ';
  await press('Escape');
  assert.equal(words(), 'Save or cancel your changes first.', 'blank words fall back to the default');
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  verdict = undefined;
  await act(async () => { result = api.current!.open('b'); });
  assert.equal(result, true, 'the open item is open already');
  await act(async () => { result = api.current!.open('d'); });
  assert.equal(result, true);
  assert.equal(q('#reader')!.textContent, 'Ticket D');
  await act(async () => { api.current!.notify('Saved.', { reason: 'Two fields changed.' }); });
  assert.equal(words(), 'Saved.');
  assert.equal(q('.nui-toast-reason')!.textContent, 'Two fields changed.');
  verdict = true;
  await act(async () => { result = api.current!.close(); });
  assert.equal(result, true);
  assert.equal(q('#reader'), null);
  // In French: the default words.
  await act(async () => {
    root!.render(<KeyboardEngine host="preview" locale="fr" platform="mac" engine={engine} document={doc} strict>
      {list({ apiRef: api, onOpenChange: () => verdict })}
    </KeyboardEngine>);
  });
  await click(q('[data-nui-item="a"]')!);
  verdict = false;
  await act(async () => { result = api.current!.close(); });
  assert.equal(result, false);
  assert.equal(words(), 'Enregistre ou annule tes modifications d’abord.');
});

test('reader: an open item the page keeps stays in the reader when it leaves the list, without a toast', async () => {
  let dirty = false;
  let items = [...TICKETS];
  const url = () => new URL(dom.window.location.href).searchParams.get('open');
  const props = () => ({ items, onOpenChange: () => !dirty });
  const render = await mount(list(props()));
  await click(q('[data-nui-item="c"]')!);
  dirty = true;
  items = items.filter((t) => t.id !== 'c');
  await render(list(props()));
  assert.equal(q('#reader')!.textContent, 'Ticket C', 'its unsaved edits stay on screen');
  assert.equal(q('.nui-toast'), null, 'a move the list makes on its own says nothing');
  assert.equal(url(), 'c');
  assert.equal(cursorId(), 'd', 'the cursor moves on');
  await press('j');
  assert.equal(q('#reader')!.textContent, 'Ticket C');
  assert.equal(q('.nui-toast-words')!.textContent, 'Save or cancel your changes first.');
  dirty = false;
  await press('Escape');
  assert.equal(q('#reader'), null);
  assert.equal(url(), null);
});

test('onOpen follows the item the reader shows: the URL on load once the item arrives, Back and Forward', async () => {
  const opened: Array<string | null> = [];
  const onOpen = (ticket: Ticket | null) => { opened.push(ticket?.id ?? null); };
  const render = await mount(<div />);
  // mount() resets the URL; set it after the reset so the list reads it as it mounts.
  dom.window.history.replaceState(null, '', '/space?open=b');
  await render(list({ items: [], loading: true, onOpen }));
  assert.deepEqual(opened, [], 'nothing yet while the first page loads');
  assert.equal(q('.nui-lr-reader'), null);
  await render(list({ onOpen }));
  assert.equal(q('#reader')!.textContent, 'Ticket B');
  assert.deepEqual(opened, ['b']);
  await act(async () => {
    dom.window.history.replaceState(null, '', '/space?open=c');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  });
  assert.equal(q('#reader')!.textContent, 'Ticket C');
  await act(async () => {
    dom.window.history.replaceState(null, '', '/space');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  });
  assert.equal(q('#reader'), null);
  assert.deepEqual(opened, ['b', 'c', null]);
});

test('reader: an open id the list does not hold says Item not found; Escape closes it and J opens the first item', async () => {
  const opened: Array<string | null> = [];
  const url = () => new URL(dom.window.location.href).searchParams.get('open');
  const props = { onOpen: (ticket: Ticket | null) => { opened.push(ticket?.id ?? null); } };
  let render = await mount(<div />);
  dom.window.history.replaceState(null, '', '/space?open=zz');
  await render(list(props));
  assert.equal(q('.nui-lr-reader .nui-empty-title')!.textContent, 'Item not found');
  assert.equal(q('.nui-lr-reader .nui-empty-body')!.textContent,
    'It may have been deleted, or a search or filter hides it.');
  assert.equal(q('.nui-lr')!.getAttribute('data-reader-open'), '');
  assert.deepEqual(opened, [], 'no item to announce');
  await press('Escape');
  assert.equal(q('.nui-lr-reader'), null);
  assert.equal(url(), null);
  await act(async () => {
    dom.window.history.replaceState(null, '', '/space?open=zz');
    dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  });
  assert.equal(q('.nui-lr-reader .nui-empty-title')!.textContent, 'Item not found', 'Forward to it says so again');
  await press('j');
  assert.equal(q('#reader')!.textContent, 'Ticket A');
  assert.equal(url(), 'a');
  assert.deepEqual(opened, ['a']);
  // In French.
  render = await mount(<div />);
  dom.window.history.replaceState(null, '', '/space?open=zz');
  await act(async () => {
    root!.render(<KeyboardEngine host="preview" locale="fr" platform="mac" engine={engine} document={doc} strict>
      {list()}
    </KeyboardEngine>);
  });
  assert.equal(q('.nui-lr-reader .nui-empty-title')!.textContent, 'Élément introuvable');
  // While more pages may hold the item, the reader waits instead.
  render = await mount(<div />);
  dom.window.history.replaceState(null, '', '/space?open=zz');
  await render(list({ hasMore: true, onLoadMore: () => {} }));
  assert.equal(q('.nui-lr-reader'), null);
  assert.equal(q('.nui-lr')!.getAttribute('data-reader-open'), null);
});

test('sizing: the list fills its parent; no measured height, no inline style', async () => {
  await mount(list());
  const lr = q('.nui-lr')!;
  assert.equal(lr.hasAttribute('data-fill'), false);
  assert.equal(lr.getAttribute('style'), null, 'the page gives the list its height');
  assert.equal(lr.getAttribute('data-look'), 'plain');
  await mount(list({ look: 'two-tone' }));
  assert.equal(q('.nui-lr')!.getAttribute('data-look'), 'two-tone');
});

test('tiles: arrow keys move across the grid; RowMore draws the row menu in a tile', async () => {
  await mount(list({ layout: 'tiles', reader: undefined, actions: ['star'], handlers: { star: () => {} },
    row: (t) => <div><span>{t.title}</span><RowMore /></div> }));
  // Two columns: a and b on the first line.
  const tops: Record<string, number> = { a: 0, b: 0, c: 100, d: 100 };
  for (const id of Object.keys(tops)) {
    q(`[data-nui-item="${id}"]`)!.getBoundingClientRect = () => ({ top: tops[id]! } as DOMRect);
  }
  const tileCursor = () => q('.nui-tile[data-cursor]')?.getAttribute('data-nui-item') ?? null;
  await press('j');
  const key = (k: string) => press(k);
  await key('ArrowRight');
  assert.equal(tileCursor(), 'b');
  await key('ArrowDown');
  assert.equal(tileCursor(), 'd');
  await key('ArrowLeft');
  assert.equal(tileCursor(), 'c');
  await key('ArrowUp');
  assert.equal(tileCursor(), 'a');
  assert.ok(q('[data-nui-item="a"] .nui-row-more'), 'RowMore draws the more button');
});

test('rows: date-only times read as the local day, Beta is in progress, decorative status icons', async () => {
  const now = new Date(2026, 0, 15, 9, 30);
  assert.equal(formatRowTime('2026-01-15', 'en', now), 'Today');
  assert.equal(formatRowTime('2026-01-15', 'fr', now), 'Aujourd’hui');
  assert.equal(formatRowTime('2026-01-14', 'en', now), 'Jan 14');
  assert.equal(formatRowTime(new Date(2026, 0, 15, 0, 0), 'en', now, { dateOnly: true }), 'Today');
  assert.equal(statusGroup('Beta'), 'active');
  await mount(<><StatusIcon status="done" decorative /><StatusIcon status="done" /></>);
  const icons = [...doc.querySelectorAll('.nui-st')];
  assert.equal(icons[0]!.getAttribute('aria-hidden'), 'true');
  assert.equal(icons[0]!.getAttribute('role'), null);
  assert.equal(icons[1]!.getAttribute('role'), 'img');
});

test('StarMark: a filled amber star labelled Starred (Favori), or decorative beside the word', async () => {
  await mount(<><StarMark /><StarMark decorative /></>);
  const stars = [...doc.querySelectorAll('.nui-star')];
  assert.equal(stars[0]!.getAttribute('role'), 'img');
  assert.equal(stars[0]!.getAttribute('aria-label'), 'Starred');
  assert.equal(stars[1]!.getAttribute('aria-hidden'), 'true');
  assert.equal(stars[0]!.querySelector('path')!.getAttribute('fill'), 'currentColor');
  assert.equal(STAR_WORDS.starred.fr, 'Favori');
  assert.match(toolkitCss, /\n\.nui-star \{[^}]*color: hsl\(32 95% 40%\)/);
  assert.match(toolkitCss, /\n:is\(\.dark, \[data-notis-theme="dark"\]\) \.nui-star, :host\(\[data-notis-theme="dark"\]\) \.nui-star \{ color: hsl\(38 92% 60%\); \}/);
});

test('Switch and Pagination blocks', async () => {
  const flips: boolean[] = [];
  const pages: number[] = [];
  await mount(<>
    <Switch checked={false} label="Enabled" onChange={(v) => flips.push(v)} />
    <Pagination page={2} total={45} pageSize={20} onChange={(p) => pages.push(p)} />
  </>);
  const sw = q('[role="switch"]')!;
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  await click(sw);
  assert.deepEqual(flips, [true]);
  assert.equal(q('.nui-pagination-label')!.textContent, '21 to 40 of 45');
  await click(q('button[aria-label="Next page"]')!);
  await click(q('button[aria-label="Previous page"]')!);
  assert.deepEqual(pages, [3, 1]);
});

// ---- footer ----

const toolkitCss = readFileSync(new URL('../toolkit.css', import.meta.url), 'utf8');
/** The declarations of the toolkit rule written exactly for `selector`, or null. */
function cssRule(selector: string): string | null {
  const at = toolkitCss.indexOf(`\n${selector} {`);
  if (at < 0) return null;
  const open = toolkitCss.indexOf('{', at);
  return toolkitCss.slice(open + 1, toolkitCss.indexOf('}', open)).trim();
}
test('reader properties: the plain dl grid never reaches a field list, whose rows keep their own columns', () => {
  assert.equal(cssRule('.nui-lr-reader-inner dl'), null, 'no unscoped reader dl rule');
  assert.equal(cssRule('.nui-lr-reader-inner h3'), null, 'no unscoped reader h3 rule that bleeds into fill-mode tools');
  assert.match(cssRule('.nui-lr-reader-inner:not([data-fill]) dl:not(.nui-fields-list)') ?? '', /grid-template-columns: 8rem minmax\(0, 1fr\)/);
  assert.match(cssRule('.nui-lr-reader-inner:not([data-fill]) dl:not(.nui-fields-list) > :is(dt, dd)') ?? '', /min-height: 36px/);
  assert.equal(cssRule('.nui-lr-reader-inner dt, .nui-lr-reader-inner dd'), null);
  // A pair grouped in a div is one row across both columns, never a single 8rem cell (the FR picker cut).
  assert.match(cssRule('.nui-lr-reader-inner:not([data-fill]) dl:not(.nui-fields-list) > div') ?? '', /grid-column: 1 \/ -1; grid-template-columns: subgrid;/);
  assert.match(cssRule('.nui-lr-reader-inner:not([data-fill]) dl:not(.nui-fields-list) > div > :is(dt, dd)') ?? '', /min-height: 36px/);
  // A long value (a URL) wraps inside its column: a flex cell's text never runs past the reader's edge.
  assert.match(cssRule('.nui-lr-reader-inner:not([data-fill]) dl:not(.nui-fields-list) > :is(dt, dd)') ?? '', /overflow-wrap: anywhere/);
  assert.match(cssRule('.nui-lr-reader-inner:not([data-fill]) dl:not(.nui-fields-list) > div > :is(dt, dd)') ?? '', /overflow-wrap: anywhere/);
  assert.match(cssRule('.nui-lr-reader-inner:not([data-fill]) h3') ?? '', /margin: 32px 0 0/);
});
test('row divider: a painted line, never a border, that steps aside around an open or cursor row', () => {
  assert.match(cssRule('div.nui-row + div.nui-row') ?? '', /background-image: linear-gradient\(hsl\(var\(--border\) \/ \.5\)/);
  assert.doesNotMatch(cssRule('div.nui-row + div.nui-row') ?? '', /border(-top)?:/);
  // The line above and below an open or cursor row steps aside, so its ring is never doubled at the top or bottom.
  assert.match(cssRule('div.nui-row + div.nui-row[data-open], div.nui-row + div.nui-row[data-cursor],\ndiv.nui-row[data-open] + div.nui-row, div.nui-row[data-cursor] + div.nui-row') ?? '', /^background-image: none;$/);
  assert.doesNotMatch(cssRule('div.nui-row') ?? '', /border-top/);
});
test('table: the edge cells sit 24px in (the page head inset), a group head keeps its own padding', () => {
  assert.match(cssRule('.nui-table > * > :where(tr) > :is(th, td):first-child:not(.nui-group-head)') ?? '', /^padding-left: 24px;$/);
  assert.match(cssRule('.nui-table > * > :where(tr) > :is(th, td):last-child:not(.nui-group-head)') ?? '', /^padding-right: 24px;$/);
  assert.match(cssRule('tr.nui-row > td') ?? '', /padding: 0 12px;/, 'inner cells keep 12px');
});
test('table: a table inside a row cell keeps its own look, no sticky header and no 24px edge inset', async () => {
  await mount(list({
    layout: 'table',
    columns: <><th>Title</th><th>Detail</th></>,
    row: (t) => <><td>{t.title}</td><td><table className="nested"><thead><tr><th>In</th><th>Out</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table></td></>,
  }));
  const rules = [...toolkitCss.matchAll(/\n([^\n{}@]*\.nui-table\b[^\n{}]*) \{/g)].map((m) => m[1]);
  assert.ok(rules.length >= 4, `found the table rules: ${rules.join(' | ')}`);
  const outer = q('table.nui-table')!;
  for (const rule of rules) {
    const hits = [...outer.querySelectorAll(rule)];
    assert.ok(!hits.some((node) => node.closest('table.nested')), `${rule} reaches the nested table`);
  }
  // The table's own cells still take them.
  assert.ok(outer.querySelector(':scope > thead > tr > th')!.matches('.nui-table > * > :where(tr) > th'), 'the own header stays sticky');
  const firstCell = outer.querySelector(':scope > tbody > tr > td')!;
  assert.ok(rules.some((r) => r.includes(':first-child') && firstCell.matches(r)), 'the first own cell keeps its 24px inset');
});
const SPLIT_OPEN_FOOTER = '.nui-panels[data-mode="split"][data-reader-open] > .nui-panels-list .nui-lr-footer';

test('footer: under the list outside its scroll, clear of the floating button, still under the list beside a reader', async () => {
  await mount(list({ footer: <nav id="pager">Page 2 of 5</nav>, actions: ['complete'], handlers: { complete: () => {} } }));
  const pager = q('#pager')!;
  const footer = pager.parentElement!;
  assert.equal(footer.className, 'nui-lr-footer');
  assert.ok(footer.parentElement === q('.nui-lr-list'), 'the footer is part of the list');
  assert.ok(q('.nui-lr-list')!.hasAttribute('data-footer'));
  assert.ok(!pager.closest('[role="listbox"]'), 'outside the scroll');
  assert.ok(q('[role="listbox"]')!.compareDocumentPosition(footer) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.match(cssRule('.nui-lr-footer') ?? '', /padding-inline: 16px max\(12px, calc\(var\(--nui-fab-safe-end\) \+ 8px\)\)/,
    'the end of the row keeps clear of the floating Notis button');
  // The footer lifts the end of the list by its height, so the list keeps only the rest of the button's room.
  const scroll = q('[role="listbox"]')!;
  assert.ok(scroll.matches('.nui-lr-list[data-footer] .nui-lr-scroll'));
  assert.match(cssRule('.nui-lr-list[data-footer] .nui-lr-scroll') ?? '',
    /^padding-bottom: max\(0px, calc\(var\(--nui-fab-safe-bottom\) - 48px\)\); scroll-padding-bottom: max\(0px, calc\(var\(--nui-fab-safe-bottom\) - 48px\)\);$/);

  // A selection: its bar sits above the footer, and the end of the list clears the bar.
  await press('j');
  await press('x');
  assert.ok(q('.nui-selbar-slot')!.matches('.nui-lr-list[data-footer] > .nui-selbar-slot'));
  assert.equal(cssRule('.nui-lr-list[data-footer] > .nui-selbar-slot'), 'bottom: 48px;');
  assert.ok(scroll.matches('.nui-lr[data-bar] .nui-lr-list[data-footer] .nui-lr-scroll'));
  assert.match(cssRule('.nui-lr[data-bar] .nui-lr-list[data-footer] .nui-lr-scroll') ?? '', /^padding-bottom: max\(64px, calc\(var\(--nui-fab-safe-bottom\) - 48px\)\);/);
  await press('Escape');

  // Beside an open reader it stays under the list, and the reader's side takes the floating button.
  await click(q('[data-nui-item="a"]')!);
  assert.equal(q('.nui-panels')!.getAttribute('data-mode'), 'split');
  assert.ok(q('.nui-panels-list')!.contains(pager));
  assert.ok(!q('.nui-panels-reader')!.contains(pager));
  assert.ok(!q('.nui-panels-list')!.hasAttribute('inert'));
  assert.ok(footer.matches(SPLIT_OPEN_FOOTER));
  assert.equal(cssRule(SPLIT_OPEN_FOOTER), 'padding-inline-end: 12px;');
});

test('footer: in one pane the open reader covers it with the list', async () => {
  const proto = dom.window.HTMLElement.prototype;
  const own = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect');
  proto.getBoundingClientRect = function getBoundingClientRect(this: HTMLElement) {
    const width = this.classList.contains('nui-panels') ? 390 : 0;
    return { width, height: 800, top: 0, left: 0, right: width, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  try {
    await mount(list({ footer: <nav id="pager">Page 2 of 5</nav> }));
    await click(q('[data-nui-item="a"]')!);
    assert.equal(q('.nui-panels')!.getAttribute('data-mode'), 'stacked');
    const covered = q('.nui-panels-list')!;
    assert.ok(covered.contains(q('#pager')));
    assert.ok(covered.hasAttribute('inert'), 'the reader covers the list and its footer');
    assert.ok(!q('.nui-lr-footer')!.matches(SPLIT_OPEN_FOOTER));
  } finally {
    if (own) Object.defineProperty(proto, 'getBoundingClientRect', own);
    else Reflect.deleteProperty(proto, 'getBoundingClientRect');
  }
});

test('rows: a warning or danger label leads the labels, so a narrow row keeps it when the meta truncates', async () => {
  await mount(
    <>
      <Row title="Pay the invoice" labels={['Billing', { label: 'Overdue', tone: 'danger' }]} />
      <Row title="Write the notes" labels={['Billing', { label: 'Ready', tone: 'success' }]} />
    </>,
  );
  const groups = [...doc.querySelectorAll('.nui-row-labels')];
  const words = (group: Element) => [...group.querySelectorAll('.nui-row-label')].map((label) => label.textContent);
  assert.deepEqual(words(groups[0]!), ['Overdue', 'Billing'], 'a toned label is a pill: no comma runs out of it');
  assert.equal(groups[0]!.querySelector('.nui-row-label')!.getAttribute('data-tone'), 'danger');
  assert.deepEqual(words(groups[1]!), ['Billing', 'Ready'], 'nor into it');
  assert.equal(groups[0]!.textContent, 'Overdue, Billing', 'a hidden comma still separates the words when read');
  assert.equal(groups[1]!.querySelector('.nui-sr-only')?.textContent, ', ');
  assert.match(cssRule('.nui-row-label[data-tone]') ?? '', /border-radius: 5px/, 'a toned label is a tinted pill');
  assert.match(cssRule('.nui-row-label[data-tone="danger"]') ?? '',
    /background: hsl\(var\(--destructive\) \/ \.12\); color: hsl\(var\(--nui-pill-danger, 0 80% 38%\)\)/,
    'state never rides on text colour alone: the Badge tint, with a shade that reads on it');
  assert.match(cssRule('.nui-badge[data-tone="danger"]') ?? '',
    /background: hsl\(var\(--destructive\) \/ \.12\); color: hsl\(var\(--nui-tone-danger, var\(--destructive\)\)\)/,
    'a Badge keeps its brighter tone text (Flo, 2026-11-12)');
  assert.match(cssRule('.nui-row-labels') ?? '', /text-overflow: ellipsis/);
  assert.match(cssRule('.nui-row-meta') ?? '', /text-overflow: ellipsis/, 'the meta line ends in an ellipsis (C14)');
});

test('rows: a Row on its own with onPress is one button over the row, named by its title', async () => {
  let pressed = 0;
  await mount(<Row title="boat-wt" meta="Idle on mac and still holds a dev stack" trailing={<button type="button" className="own">x</button>}
    onPress={() => { pressed += 1; }} />);
  const row = q('.nui-row')!;
  assert.ok(row.hasAttribute('data-pressable'));
  const button = row.querySelector<HTMLButtonElement>('button.nui-row-press')!;
  assert.equal(button.getAttribute('aria-label'), 'boat-wt');
  assert.equal(button.querySelector('div, span'), null, 'the row content is never nested in the button');
  await click(button);
  assert.equal(pressed, 1);
  assert.match(cssRule('.nui-row[data-pressable] :is(button, a, input, select, textarea, label, summary, [role="button"], [tabindex]:not([tabindex="-1"]), [aria-haspopup]):not(.nui-row-press)') ?? '',
    /pointer-events: auto/, 'the row\'s own controls, native or custom ones that take focus or open a popup, stay pressable');
  await mount(<Row title={<b>Bold</b>} onPress={() => undefined} pressLabel="Open Bold" />);
  assert.equal(q('button.nui-row-press')!.getAttribute('aria-label'), 'Open Bold');
  await mount(<Row title={<b>fleet-2 blocked</b>} onPress={() => undefined} />);
  const press = q('button.nui-row-press')!;
  const named = press.getAttribute('aria-labelledby');
  assert.ok(named, 'a title that is not plain text names the button through the title element');
  assert.equal(doc.getElementById(named!)?.textContent, 'fleet-2 blocked');
  await mount(<Row title="Plain" />);
  assert.equal(q('button.nui-row-press'), null, 'no onPress, no button');
});

test('rows: the labels shrink before the meta start, so a narrow row keeps who and when longest', async () => {
  await mount(<Row title="Fix the crumb" meta={<span>Ana · 2 days ago</span>} labels={['Billing', 'Portal']} />);
  const meta = q('.nui-row-meta')!;
  assert.deepEqual([...meta.children].map((child) => child.className), ['nui-row-meta-start', 'nui-row-dot', 'nui-row-labels']);
  const shrink = (selector: string) => Number(/flex: 0 (\d+) auto/.exec(cssRule(selector) ?? '')?.[1]);
  assert.equal(shrink('.nui-row-meta-start'), 1);
  assert.ok(shrink('.nui-row-labels') >= 100, 'the labels give way about a hundred times faster than the meta start');
});

test('rows: an urgent label keeps its width and the meta start gives way to it', async () => {
  await mount(
    <>
      <Row title="Reel" meta="Went out everywhere Sat, Nov 7, 06:00 PM" labels={[{ label: 'Needs you', tone: 'danger' }, '3 hooks']} />
      <Row title="Post" meta="Sat, Nov 7" labels={['Scheduled']} />
    </>,
  );
  const [urgent, calm] = [...doc.querySelectorAll('.nui-row-labels')];
  assert.ok(urgent!.hasAttribute('data-urgent'));
  assert.ok(!calm!.hasAttribute('data-urgent'));
  assert.match(cssRule('.nui-row-labels[data-urgent]') ?? '', /flex: 0 0 auto/);
});

test('row tags: a tag still being saved shows a spinner where the x goes, a busy one keeps a disabled x', async () => {
  await mount(<Row title="Digest" tags={[
    { id: 'a', label: 'Work', onRemove: () => undefined, busy: true },
    { id: 'b', label: 'Home', pending: true },
  ]} />);
  const [kept, saving] = [...doc.querySelectorAll('.nui-row-tag')];
  assert.equal(kept!.querySelector<HTMLButtonElement>('.nui-row-tag-x')!.disabled, true);
  assert.ok(!saving!.querySelector('.nui-row-tag-x'));
  assert.equal(saving!.querySelector('.nui-row-tag-spin')!.getAttribute('aria-label'), 'Saving Home');
  assert.ok(saving!.hasAttribute('data-removable'), 'the spinner takes the x slot, so the chip keeps its width');
  assert.match(cssRule('.nui-row-tag-spin::after') ?? '', /animation: nui-spin/);
});

test('row tags: on a phone-width list a tag with an icon shows the icon alone, its name kept for screen readers', async () => {
  await mount(<Row title="Coding workspaces cleanup" tags={[
    { id: 'a', label: 'Platform Health', icon: <span>P</span>, onRemove: () => undefined },
  ]} />);
  const tag = doc.querySelector('.nui-row-tag')!;
  assert.equal(tag.getAttribute('title'), 'Platform Health', 'the name shows on hover and long press');
  assert.equal(tag.querySelector('.nui-row-tag-label')!.textContent, 'Platform Health', 'and stays in the tag for a screen reader');
  const at = toolkitCss.indexOf('@container nui-lr-list (max-width: 479px)');
  assert.ok(at >= 0, 'a phone-width list has its own tag rule');
  const block = toolkitCss.slice(at, toolkitCss.indexOf('\n}', at));
  assert.match(block, /\.nui-row-tag:has\(> \.nui-row-tag-icon\) > \.nui-row-tag-label \{[^}]*clip: rect\(0 0 0 0\)/,
    'the name is visually hidden, never display: none');
  assert.doesNotMatch(block, /\.nui-row-tag-x[^{]*\{[^}]*display: none/, 'the x stays, so a phone can still take a row out of a Space');
});

test('footer: none, or a falsy one, draws nothing', async () => {
  await mount(list({ footer: null }));
  assert.ok(!q('.nui-lr-footer'));
  assert.ok(!q('.nui-lr-list')!.hasAttribute('data-footer'));
});

// ---- Tabs ----

const TAB_ITEMS: TabItem<'open' | 'later' | 'done'>[] = [
  { value: 'open', label: { en: 'Open', fr: 'Ouverts' }, count: 3 },
  { value: 'later', label: 'Later', disabled: true },
  { value: 'done', label: 'Done', count: 0 },
];

async function pressCode(key: string, code: string) {
  const init = { key, code, bubbles: true, cancelable: true, composed: true };
  const target = doc.activeElement ?? doc.body;
  await act(async () => {
    target.dispatchEvent(new dom.window.KeyboardEvent('keydown', init));
    target.dispatchEvent(new dom.window.KeyboardEvent('keyup', init));
  });
}

function TabsHarness({ children, activation }: { children?: (value: string) => ReactNode; activation?: 'auto' | 'manual' }) {
  const [value, setValue] = useState<'open' | 'later' | 'done'>('open');
  return (
    <Tabs tabs={TAB_ITEMS} value={value} onChange={setValue} id="t" activation={activation}>
      <p id="panel-body">{value}</p>
      {children?.(value)}
    </Tabs>
  );
}

const activeTab = () => q('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab-value') ?? null;

test('Tabs: pure step skips disabled tabs and wraps round', () => {
  assert.equal(stepTab(TAB_ITEMS, 'open', 1), 'done');
  assert.equal(stepTab(TAB_ITEMS, 'done', 1), 'open');
  assert.equal(stepTab(TAB_ITEMS, 'open', -1), 'done');
  assert.equal(stepTab([{ value: 'a', label: 'A' }], 'a', 1), null);
});

test('Tabs: tablist roles, counts, [ and ] switch views, arrows Home End move between tabs', async () => {
  await mount(<TabsHarness />);
  const strip = q('[role="tablist"]')!;
  assert.equal(strip.getAttribute('aria-label'), 'Views');
  const tabs = [...doc.querySelectorAll<HTMLElement>('[role="tab"]')];
  assert.deepEqual(tabs.map((tab) => tab.tabIndex), [0, -1, -1], 'roving tabindex');
  assert.equal(tabs[0]!.querySelector('.nui-tab-count')!.textContent, '3');
  assert.equal(tabs[2]!.querySelector('.nui-tab-count')!.textContent, '0', 'a zero count still shows');
  assert.equal(tabs[1]!.hasAttribute('disabled'), true);
  const panel = q('[role="tabpanel"]')!;
  assert.equal(panel.getAttribute('aria-labelledby'), tabs[0]!.id);
  assert.equal(tabs[0]!.getAttribute('aria-controls'), panel.id);

  // [ and ] from the page, skipping the disabled tab and wrapping round.
  await pressCode(']', 'BracketRight');
  assert.equal(activeTab(), 'done');
  assert.equal(q('#panel-body')!.textContent, 'done');
  assert.equal(q('[role="tabpanel"]')!.getAttribute('aria-labelledby'), 't-tab-done');
  await pressCode(']', 'BracketRight');
  assert.equal(activeTab(), 'open');
  await pressCode('[', 'BracketLeft');
  assert.equal(activeTab(), 'done');
  assert.equal(doc.activeElement, doc.body, 'page keys leave focus where it was');

  // Arrows inside the strip move between tabs and show them (automatic activation).
  q('[data-tab-value="done"]')!.focus();
  await pressCode('ArrowLeft', 'ArrowLeft');
  assert.equal(activeTab(), 'open');
  assert.equal(doc.activeElement?.getAttribute('data-tab-value'), 'open', 'focus follows');
  await pressCode('End', 'End');
  assert.equal(activeTab(), 'done');
  await pressCode('Home', 'Home');
  assert.equal(activeTab(), 'open');
  // A page key while a tab has focus moves focus with the view.
  await pressCode(']', 'BracketRight');
  assert.equal(doc.activeElement?.getAttribute('data-tab-value'), 'done');

  // Click shows a tab; the view keys are registered for the ? sheet.
  await click(q('[data-tab-value="open"]')!);
  assert.equal(activeTab(), 'open');
  const ids = engine.registry.all().map((entry) => entry.def.id);
  assert.ok(ids.includes('view.prev') && ids.includes('view.next'));
});

test('Tabs: manual activation moves focus only; the tabs own [ and ], a period view takes them only while focused', async () => {
  await mount(<TabsHarness activation="manual" />);
  q('[data-tab-value="open"]')!.focus();
  await pressCode('ArrowRight', 'ArrowRight');
  assert.equal(activeTab(), 'open', 'manual: not shown yet');
  assert.equal(doc.activeElement?.getAttribute('data-tab-value'), 'done');
  await click(doc.activeElement!);
  assert.equal(activeTab(), 'done');

  // A period view (collection scope) inside the panel, gated like CalendarView: strict mode would throw on a
  // duplicate; it shadows the tab keys instead, and only while focus is inside it.
  const steps: number[] = [];
  function FakeCalendar() {
    const inside = () => focusInside(doc.getElementById('calendar'));
    useShortcuts([
      keymapDef('period.prev', { en: 'Previous', fr: 'Pr\u00e9c\u00e9dent' }, inside, () => { steps.push(-1); }),
      keymapDef('period.next', { en: 'Next', fr: 'Suivant' }, inside, () => { steps.push(1); }),
    ]);
    return <div id="calendar" tabIndex={-1} />;
  }
  await mount(<TabsHarness>{(value) => (value === 'open' ? <FakeCalendar /> : null)}</TabsHarness>);
  q('#calendar')!.focus();
  await pressCode(']', 'BracketRight');
  assert.deepEqual(steps, [1], 'focus inside: the calendar steps its period');
  assert.equal(activeTab(), 'open', 'the tabs stay put');
  q('#calendar')!.blur();
  await pressCode(']', 'BracketRight');
  assert.deepEqual(steps, [1], 'focus on the page: the calendar keeps still');
  assert.equal(activeTab(), 'done', 'and the tabs switch');
});

test('wrap={2} lets a long title take a second line; the default stays one line', async () => {
  await mount(<>
    <Row title="A memory long enough to wrap" wrap={2} />
    <Row title="One line" />
  </>);
  const titles = [...doc.querySelectorAll('.nui-row-title')];
  assert.equal(titles[0]!.getAttribute('data-lines'), '2');
  assert.equal(titles[1]!.hasAttribute('data-lines'), false);
  // @ts-expect-error titleLines is gone: wrap replaces it.
  void <Row title="x" titleLines={2} />;
});

// ---- realign: toolbar, reader bar, menus, tiles, search, crumb ----

/** A runtime outside a Space's URL (no navigate): the list keeps the open id in the page URL. */
function runtimeWith(extra: Partial<NotisRuntime>): NotisRuntime {
  return {
    resource: { kind: 'space', id: 's1', revision: 1 },
    space: { id: 's1', revision: 1, cacheScope: 'test', actions: {} },
    context: { params: {}, locale: 'en' },
    callAction: async () => undefined,
    ...extra,
  } as unknown as NotisRuntime;
}

/** The reader bar's parts, in order. */
const barParts = () => [...q('.nui-lr-bar')!.querySelectorAll('[data-part]')].map((el) => el.getAttribute('data-part'));

/** Stubs the Panels width (split from 680, stacked below) while `run` lasts; other elements measure 0. */
async function withPanelsWidth(width: number, run: () => Promise<void>) {
  const proto = dom.window.HTMLElement.prototype;
  const own = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect');
  proto.getBoundingClientRect = function getBoundingClientRect(this: HTMLElement) {
    const w = this.classList.contains('nui-panels') ? width : 0;
    return { width: w, height: 800, top: 0, left: 0, right: w, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  try {
    await run();
  } finally {
    if (own) Object.defineProperty(proto, 'getBoundingClientRect', own);
    else Reflect.deleteProperty(proto, 'getBoundingClientRect');
  }
}

const starOnly = { actions: ['star'] as const, handlers: { star: () => {} } };

test('props: toolbar, header, divided and fill are gone', () => {
  // @ts-expect-error toolbar is gone: title, tabs, create and viewMenu draw the toolbar.
  void list({ toolbar: <span /> });
  // @ts-expect-error header is gone: readerLabel and readerActions fill the reader bar.
  void list({ header: () => <span /> });
  // @ts-expect-error divided is gone: rows always draw their divider.
  void list({ divided: true });
  // @ts-expect-error fill is gone: the page gives the list its height.
  void list({ fill: true });
});

test('reader bar order: side split, center, full page and the one-pane slide (C1)', async () => {
  // Side beside the list: Close, Open as, Prev, Next, label, actions, More.
  await mount(list({ ...starOnly, openAs: ['side', 'center', 'full'] }));
  await click(q('[data-nui-item="a"]')!);
  assert.deepEqual(barParts(), ['close', 'mode', 'prev', 'next', 'label', 'actions', 'more']);
  // Center: the same, then Expand to the full page.
  await mount(list({ ...starOnly, openAs: ['center', 'side', 'full'] }));
  await click(q('[data-nui-item="a"]')!);
  assert.deepEqual(barParts(), ['close', 'mode', 'prev', 'next', 'label', 'actions', 'more', 'expand']);
  // Center without the full page: no Expand.
  await mount(list({ ...starOnly, openAs: ['center', 'side'] }));
  await click(q('[data-nui-item="a"]')!);
  assert.deepEqual(barParts(), ['close', 'mode', 'prev', 'next', 'label', 'actions', 'more']);
  // Full page: Back leads, no second Close.
  await mount(list({ ...starOnly, openAs: ['full', 'side'] }));
  await click(q('[data-nui-item="a"]')!);
  assert.deepEqual(barParts(), ['back', 'mode', 'prev', 'next', 'label', 'actions', 'more']);
  // One pane: the reader slides over the list, Back leads and Close ends the bar.
  await withPanelsWidth(390, async () => {
    await mount(list({ ...starOnly }));
    await click(q('[data-nui-item="a"]')!);
    assert.equal(q('.nui-panels')!.getAttribute('data-mode'), 'stacked');
    assert.deepEqual(barParts(), ['back', 'mode', 'prev', 'next', 'label', 'actions', 'more', 'close']);
  });
  assert.match(cssRule('.nui-lr-bar') ?? '', /height: 48px;/);
  assert.match(cssRule('.nui-lr-actions') ?? '', /gap: 4px;/, 'actions keep the 4px rhythm of the bar');
});

test('reader bar at 348: three actions show, the rest fold into More, and the parts fit beside Close', async () => {
  const ran: string[] = [];
  const six = ['one', 'two', 'three', 'four', 'five', 'six'].map((id) => ({
    id, label: id, icon: 'star', run: () => { ran.push(id); },
  }));
  await mount(list({ ...starOnly, openAs: ['center', 'side', 'full'], readerActions: () => six }));
  await click(q('[data-nui-item="a"]')!);
  const shown = [...q('[data-part="actions"]')!.querySelectorAll('[data-action]')].map((el) => el.getAttribute('data-action'));
  assert.deepEqual(shown, ['one', 'two', 'three']);
  await click(q('.nui-lr-bar [data-part="more"]')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const labels = [...doc.querySelectorAll('[role="menu"] [data-nui-menu-item] .nui-menu-label')].map((i) => i.textContent);
  assert.deepEqual(labels, ['four', 'five', 'six', 'Star'], 'the folded actions first, then the item actions');
  await click([...doc.querySelectorAll('[role="menu"] [data-nui-menu-item]')][1]!);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(ran, ['five']);
  // The widest bar beside a list (center: ten parts) at its CSS sizes: icon buttons 28, Open as 42, actions 32 icon-only
  // under 560, padding 8 each side, a 4px gap and the label at 0 width (no start margin, N2). It fits in 348 with room.
  const width = (part: string | null) => ({ close: 28, mode: 42, prev: 28, next: 28, label: 0, more: 28, expand: 28,
    actions: 3 * 32 + 2 * 2 } as Record<string, number>)[part ?? '']!;
  const parts = barParts();
  const sum = parts.reduce((total, part) => total + width(part), 0) + 16 + 4 * (parts.length - 1);
  assert.ok(sum <= 348, `the center bar needs ${sum}px`);
  assert.match(cssRule('.nui-lr-bar') ?? '', /overflow: hidden;/);
  assert.equal(cssRule('.nui-lr-bar > *'), 'flex-shrink: 0;', 'buttons never squeeze');
  assert.match(cssRule('.nui-lr-label') ?? '', /flex: 1 1 0; min-width: 0; margin-inline-start: 0;/,
    'the label gives way first and starts one bar gap after Next (deck)');
  assert.match(toolkitCss, /@container nui-lr-reader \(max-width: 360px\) \{ \.nui-lr-label \{ visibility: hidden; \} \}/,
    'a reader too narrow for a readable label keeps its place without a cut sliver (N1)');
  assert.match(toolkitCss, /@container nui-lr-reader \(max-width: 560px\) \{ \.nui-lr-act-label \{ display: none; \} \}/, 'under 560 the label goes, the key stays');
  assert.match(toolkitCss, /@container nui-lr-reader \(max-width: 430px\) \{ \.nui-lr-act > \.nui-kbd-group \{ display: none; \} \}/,
    'phone widths (390) drop the key hints before the label truncates; wider readers keep them');
});

test('reader bar: a keyed action shows its label and key, runs on its key, and a second press waits for the first', async () => {
  let release: () => void = () => {};
  let runs = 0;
  await mount(list({ readerActions: () => [
    { id: 'reply', label: 'Reply', icon: 'arrow-bend-up-left', key: 'r',
      run: () => { runs += 1; return new Promise<void>((resolve) => { release = resolve; }); } },
    { id: 'pin', label: 'Pin', icon: 'push-pin', run: () => {} },
  ] }));
  await click(q('[data-nui-item="a"]')!);
  const reply = q('[data-action="reply"]')!;
  assert.equal(reply.className, 'nui-lr-act');
  assert.equal(reply.querySelector('.nui-lr-act-label')!.textContent, 'Reply');
  assert.ok(reply.querySelector('.nui-kbd-group, kbd'), 'its key shows');
  assert.equal(q('[data-action="pin"]')!.className, 'nui-om-btn', 'an unkeyed action is an icon with a tooltip');
  const hover = new doc.defaultView!.MouseEvent('pointerover', { bubbles: true });
  Object.defineProperty(hover, 'pointerType', { value: 'mouse' });
  await act(async () => { reply.dispatchEvent(hover); await new Promise((r) => setTimeout(r, 520)); });
  assert.equal(q('[role="tooltip"]')?.textContent?.startsWith('Reply'), true,
    'a labelled action names itself in a tooltip too: a narrow reader hides the label beside its icon');
  await act(async () => { reply.dispatchEvent(new doc.defaultView!.MouseEvent('pointerout', { bubbles: true })); });
  await press('r');
  assert.equal(runs, 1);
  assert.equal(reply.getAttribute('aria-busy'), 'true');
  assert.equal((reply as HTMLButtonElement).disabled, false, 'a busy button stays enabled (focus stays put)');
  await click(reply);
  assert.equal(runs, 1, 'a second press waits for the first run');
  await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(reply.hasAttribute('aria-busy'), false);
});

test('reader bar: a disabled action, or any action while the open item is pending, runs from neither click nor key', async () => {
  let runs = 0;
  let pending = false;
  const actions = () => [
    { id: 'reply', label: 'Reply', icon: 'arrow-bend-up-left', key: 'r', run: () => { runs += 1; } },
    { id: 'pin', label: 'Pin', icon: 'push-pin', disabled: true, run: () => { runs += 1; } },
  ];
  const props = () => ({ readerActions: actions, isPending: () => pending });
  await mount(list(props()));
  await click(q('[data-nui-item="a"]')!);
  const pin = q('[data-action="pin"]')!;
  assert.equal(pin.getAttribute('aria-disabled'), 'true');
  await click(pin);
  assert.equal(runs, 0, 'a disabled button does not run');
  assert.equal(q('[data-action="reply"]')!.hasAttribute('aria-disabled'), false);
  pending = true;
  await mount(list(props()));
  await click(q('[data-nui-item="a"]')!);
  const reply = q('[data-action="reply"]')!;
  assert.equal(reply.getAttribute('aria-disabled'), 'true', 'a pending open item disables every reader button');
  await click(reply);
  await press('r');
  assert.equal(runs, 0);
});

test('reader bar: with rows selected beside the reader the action keys yield to the selection and hide their hints; cleared, they work again', async () => {
  let runs = 0;
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} }, readerActions: () => [
    { id: 'reply', label: 'Reply', icon: 'arrow-bend-up-left', key: 'r', run: () => { runs += 1; } },
  ] }));
  await click(q('[data-nui-item="a"]')!);
  const hint = () => q('[data-action="reply"] .nui-kbd-group');
  assert.ok(hint(), 'the button shows its key');
  await click(q('[data-nui-item="b"] .nui-row-check')!);
  assert.deepEqual(selectedIds(), ['b']);
  assert.equal(hint(), null, 'the button hides the key the selection bar answers');
  await press('r');
  assert.equal(runs, 0, 'the key belongs to the selection while rows are selected');
  await click(q('[data-nui-item="b"] .nui-row-check')!);
  assert.deepEqual(selectedIds(), []);
  assert.ok(hint(), 'cleared, the key shows again');
  assert.equal(q('#reader')!.textContent, 'Ticket A');
  await press('r');
  assert.equal(runs, 1);
});

test('crumb: the open item adds its leaf to the top bar title in every open mode, and closing removes it', async () => {
  const leaves: Array<{ label: string; onBack?: () => void } | null> = [];
  const runtime = runtimeWith({ setTopBarTitleLeaf: (leaf: { label: string; onBack?: () => void } | null) => { leaves.push(leaf); } });
  const last = () => { const leaf = leaves[leaves.length - 1] ?? null; return leaf ? { label: leaf.label } : null; };
  const modes: Array<ListReaderProps<Ticket>['openAs']> = [['side', 'center'], ['center', 'side'], ['full', 'side']];
  for (const openAs of modes) {
    await mount(<NotisProvider runtime={runtime}>{list({ openAs })}</NotisProvider>);
    await click(q('[data-nui-item="b"]')!);
    assert.deepEqual(last(), { label: 'Ticket B' }, `open as ${String(openAs)}`);
    await press('j');
    assert.deepEqual(last(), { label: 'Ticket C' }, 'the leaf follows the open item');
    await press('Escape');
    assert.equal(last(), null, 'closing removes the leaf');
  }
  await mount(<NotisProvider runtime={runtime}>{list({})}</NotisProvider>);
  await click(q('[data-nui-item="b"]')!);
  const open = leaves[leaves.length - 1]!;
  await act(async () => { open.onBack!(); });
  assert.equal(last(), null, 'the top bar view crumb closes the open item');
  await withPanelsWidth(390, async () => {
    await mount(<NotisProvider runtime={runtime}>{list({ crumbLabel: (t) => `PRO-00${'abcd'.indexOf(t.id) + 1}` })}</NotisProvider>);
    await click(q('[data-nui-item="b"]')!);
    assert.equal(q('.nui-panels')!.getAttribute('data-mode'), 'stacked');
    assert.deepEqual(last(), { label: 'PRO-002' }, 'crumbLabel names the leaf (one pane)');
  });
  await mount(<NotisProvider runtime={runtime}>{list({ crumbLabel: () => null })}</NotisProvider>);
  await click(q('[data-nui-item="a"]')!);
  assert.equal(last(), null, 'a null crumbLabel adds no leaf');
});

test('crumb: crumbRecordKey names the open collection record on its leaf; without it the leaf is only a label', async () => {
  const leaves: Array<{ label: string; recordKey?: string } | null> = [];
  const runtime = runtimeWith({ setTopBarTitleLeaf: (leaf: { label: string; recordKey?: string } | null) => { leaves.push(leaf); } });
  const last = () => leaves[leaves.length - 1] ?? null;
  await mount(<NotisProvider runtime={runtime}>{list({ crumbRecordKey: (t) => `rec-${t.id}` })}</NotisProvider>);
  await click(q('[data-nui-item="b"]')!);
  assert.equal(last()?.label, 'Ticket B');
  assert.equal(last()?.recordKey, 'rec-b', 'the host keeps one title on that record\'s page and offers its rename');
  await mount(<NotisProvider runtime={runtime}>{list({})}</NotisProvider>);
  await click(q('[data-nui-item="c"]')!);
  assert.equal(last()?.label, 'Ticket C');
  assert.equal(last()?.recordKey, undefined);
});

test('reader layout: a reading column by default; fill lays a tool edge to edge', async () => {
  await mount(list({}));
  await click(q('[data-nui-item="b"]')!);
  assert.equal(q('.nui-lr-reader-inner')!.hasAttribute('data-fill'), false);
  await mount(list({ readerLayout: 'fill' }));
  await click(q('[data-nui-item="b"]')!);
  assert.equal(q('.nui-lr-reader-inner')!.hasAttribute('data-fill'), true);
  assert.equal(q('.nui-lr-reader-body')!.hasAttribute('data-fill'), true);
});

test('read ahead: the record under the cursor at once, its J/K neighbours, a hovered row; never a disabled row', async () => {
  const asks: Array<[string, string, string | null | undefined]> = [];
  const runtime = runtimeWith({ ui: { prefetchRecord: (key: string, hint?: { intent: string; title?: string | null }) => {
    asks.push([key, hint?.intent ?? 'none', hint?.title]);
  } } } as Partial<NotisRuntime>);
  const records = TICKETS.map((ticket) => ({ ...ticket, record_key: `rec-${ticket.id}` }));
  await mount(<NotisProvider runtime={runtime}>{list({ items: records, isDisabled: (t) => t.id === 'c' })}</NotisProvider>);
  assert.equal(asks.length, 0, 'nothing before a cursor');
  await press('j');
  assert.deepEqual(asks, [['rec-a', 'cursor', 'Ticket A'], ['rec-b', 'neighbour', 'Ticket B']], 'the row\'s record_key by default, with its title');
  asks.length = 0;
  await press('j');
  assert.deepEqual(asks, [['rec-b', 'cursor', 'Ticket B'], ['rec-a', 'neighbour', 'Ticket A']], 'a disabled neighbour is not read');
  asks.length = 0;
  await act(async () => {
    q('[data-nui-item="d"]')!.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: doc.body }));
  });
  assert.deepEqual(asks, [['rec-d', 'hover', 'Ticket D']]);

  asks.length = 0;
  await mount(<NotisProvider runtime={runtime}>{list({ items: records, prefetchKey: false })}</NotisProvider>);
  await press('j');
  assert.equal(asks.length, 0, 'prefetchKey false reads nothing ahead');
  await mount(<NotisProvider runtime={runtime}>{list({ prefetchKey: (t) => `own-${t.id}` })}</NotisProvider>);
  await press('j');
  assert.deepEqual(asks.map(([key]) => key), ['own-a', 'own-b'], 'a custom prefetchKey names the record');
});

test('crumb: a second ListReader with nothing open never clears the first one\'s leaf (R2-01)', async () => {
  const leaves: Array<{ label: string; onBack?: () => void } | null> = [];
  const runtime = runtimeWith({ setTopBarTitleLeaf: (leaf: { label: string; onBack?: () => void } | null) => { leaves.push(leaf); } });
  const last = () => { const leaf = leaves[leaves.length - 1] ?? null; return leaf ? { label: leaf.label } : null; };
  const page = (both: boolean) => (
    <NotisProvider runtime={runtime}>{list({ openInUrl: false })}{both ? list({ openInUrl: false, listId: 'other' }) : null}</NotisProvider>);
  const render = await mount(page(false));
  await click(q('[data-nui-item="b"]')!);
  assert.deepEqual(last(), { label: 'Ticket B' });
  const sent = leaves.length;
  await render(page(true));
  assert.equal(leaves.length, sent, 'the second reader mounts with nothing open and writes nothing');
  const second = doc.querySelectorAll<HTMLElement>('[data-nui-item="c"]')[1]!;
  await click(second);
  assert.deepEqual(last(), { label: 'Ticket C' }, 'the newest open item names the leaf');
  await press('Escape');
  assert.deepEqual(last(), { label: 'Ticket B' }, 'closing it gives the leaf back to the first reader');
});

test('row menu: Open with Enter first, then E, status, the others in order, and danger last after a line (B3)', async () => {
  const noop = () => {};
  await mount(list({
    actions: ['delete', 'star', { id: 'move', options: [{ value: 'inbox', label: 'Inbox' }] }, 'complete', 'archive', 'progress'],
    handlers: { delete: noop, star: noop, move: noop, archive: noop, progress: noop, complete: noop },
  }));
  await click(q('[data-nui-item="a"] .nui-row-more')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const entries = [...q('[role="menu"]')!.querySelectorAll('[data-nui-menu-item], [role="separator"]')];
  const name = (el: Element) => (el.getAttribute('role') === 'separator' ? '---'
    : (el.querySelector('.nui-lr-sub-label > span:first-child') ?? el.querySelector('.nui-menu-label'))!.textContent);
  assert.deepEqual(entries.map(name), ['Open', 'Complete', 'Start progress', 'Star', 'Move to…', 'Archive', '---', 'Delete']);
  const keyed = (label: string) => !!entries.find((el) => name(el) === label)!.querySelector('.nui-menu-keys');
  assert.ok(keyed('Open'), 'Open shows Enter');
  assert.ok(keyed('Move to…'), 'the Move submenu shows M');
  assert.ok(!keyed('Start progress'));
  assert.equal(engine.registry.all().filter((entry) => entry.def.id.startsWith('notis.menu-key:')).length, 0,
    'a row menu registers no keys');
  // Open opens the item.
  await click(entries[0]!);
  assert.equal(q('#reader')!.textContent, 'Ticket A');
});

test('rankActions: the first E action, then status, then the rest in order, danger last', () => {
  const ranked = rankActions([
    { id: 'delete', tone: 'danger' }, { id: 'star', key: 's' }, { id: 'resume' }, { id: 'archive', key: 'e' },
    { id: 'complete', key: 'E' }, { id: 'pause' },
  ]);
  assert.deepEqual(ranked.map((a) => a.id), ['archive', 'resume', 'pause', 'star', 'complete', 'delete']);
});

test('rows: a pending row keeps an empty More slot so its trail lines up (C12); the trail reads star, time, avatar', async () => {
  const now = new Date(2026, 0, 15, 9, 30);
  await mount(list({
    ...starOnly,
    isPending: (t) => t.id === 'b',
    row: (t) => <Row title={t.title} time={new Date(2026, 0, 15, 9, 18)} now={now} owner={{ name: 'Ada Lovelace' }}
      trailing={<span className="star" />} />,
  }));
  const trail = (id: string) => [...q(`[data-nui-item="${id}"] .nui-row-trail`)!.children].map((el) => el.className);
  assert.deepEqual(trail('a'), ['star', 'nui-row-time', 'nui-avatar', 'nui-row-more']);
  assert.deepEqual(trail('b'), ['star', 'nui-row-time', 'nui-avatar', 'nui-row-more']);
  assert.equal(q('[data-nui-item="b"] .nui-row-more')!.getAttribute('aria-hidden'), 'true', 'the slot is empty');
  assert.equal(q('[data-nui-item="a"] .nui-row-time')!.textContent, '12m');
});

test('rows: a row with no action that applies keeps Open when it opens, else an empty More slot (R2-02)', async () => {
  const onlyA = { actions: [{ id: 'star', appliesTo: (t: Ticket) => t.id === 'a' }], handlers: { star: () => {} } };
  await mount(list(onlyA));
  await click(q('[data-nui-item="b"] .nui-row-more')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const labels = [...q('[role="menu"]')!.querySelectorAll('[data-nui-menu-item] .nui-menu-label')].map((el) => el.textContent);
  assert.deepEqual(labels, ['Open'], 'a row that opens a reader still offers Open');
  await mount(list({ ...onlyA, reader: undefined }));
  const slot = q('[data-nui-item="b"] .nui-row-more')!;
  assert.equal(slot.tagName, 'SPAN', 'nothing to offer: the slot stays, empty');
  assert.equal(slot.getAttribute('aria-hidden'), 'true');
  assert.equal(q('[data-nui-item="a"] .nui-row-more')!.tagName, 'BUTTON');
});

test('row times: compact in the row, long in the reader, both languages', () => {
  const now = new Date(2026, 0, 15, 9, 30);
  assert.equal(formatRowAgo(new Date(2026, 0, 15, 8, 45), 'en', now), '45m');
  assert.equal(formatRowAgo(new Date(2026, 0, 15, 7, 30), 'en', now), '2h');
  assert.equal(formatRowAgo(new Date(2026, 0, 11, 9, 30), 'en', now), '4d');
  assert.equal(formatRowAgo(new Date(2026, 0, 15, 8, 45), 'fr', now), '45 min');
  assert.equal(formatRowAgo(new Date(2026, 0, 11, 9, 30), 'fr', now), '4 j');
  assert.equal(formatRowAgo(new Date(2026, 0, 16), 'en', now), null, 'a time ahead has no ago');
  assert.equal(formatReaderAgo(new Date(2026, 0, 15, 8, 45), 'en', now), '45m ago');
  assert.equal(formatReaderAgo(new Date(2026, 0, 15, 8, 45), 'fr', now), 'il y a 45 min');
  assert.equal(formatRowTime(new Date(2025, 11, 1), 'en', now), 'Dec 1, 2025', 'over 30 days: the date');
});

test('tiles: renderTile draws the mark beside the head, body and the bottom line, then the row More; the manager variant', async () => {
  await mount(list({
    ...starOnly, layout: 'tiles', tileVariant: 'manager', reader: undefined,
    renderTile: (t) => (t.id === 'a'
      ? { mark: <i>M</i>, title: t.title, subtitle: 'Sub', body: 'Body', figure: '3', trailing: <span className="tr" /> }
      : { title: t.title }),
  }));
  const tile = q('[data-nui-item="a"]')!;
  assert.equal(tile.getAttribute('data-variant'), 'manager');
  assert.deepEqual([...tile.children].map((el) => el.className),
    ['nui-tile-top', 'nui-tile-body', 'nui-tile-bottom', 'nui-row-more']);
  assert.deepEqual([...tile.querySelector('.nui-tile-top')!.children].map((el) => el.className), ['nui-tile-mark', 'nui-tile-head'],
    'the mark sits beside the title and subtitle, as the deck draws a tile (148px)');
  assert.match(cssRule('.nui-tile-top') ?? '', /display: flex; align-items: center; gap: 12px;/);
  assert.deepEqual([...tile.querySelector('.nui-tile-head')!.children].map((el) => el.textContent), ['Ticket A', 'Sub']);
  assert.deepEqual([...tile.querySelector('.nui-tile-bottom')!.children].map((el) => el.className),
    ['nui-tile-figure', 'nui-tile-spacer', 'tr']);
  const bare = q('[data-nui-item="b"]')!;
  assert.deepEqual([...bare.children].map((el) => el.className), ['nui-tile-top', 'nui-row-more'], 'only the parts given');
  assert.deepEqual([...bare.querySelector('.nui-tile-top')!.children].map((el) => el.className), ['nui-tile-head']);
  assert.match(cssRule('.nui-tile[data-variant="manager"]') ?? '', /min-height: 152px;/);
  assert.match(cssRule('.nui-tile-figure') ?? '', /min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/,
    'a long figure ("Sans priorité") ends in an ellipsis on one line, never wraps (N3)');
});

test('search: the top bar search filters the list by title, or by `match`; J/K walk what is left', async () => {
  let binding: { onChange(value: string): void; placeholder?: string } | null = null;
  const values: string[] = [];
  const runtime = runtimeWith({
    registerTopBarSearch: (next: typeof binding) => { binding = next; },
    setTopBarSearchValue: (value: string) => { values.push(value); },
  } as Partial<NotisRuntime>);
  const ids = () => [...doc.querySelectorAll('.nui-row')].map((row) => row.getAttribute('data-nui-item'));
  await mount(<NotisProvider runtime={runtime}>{list({ search: { placeholder: 'Search tickets' } })}</NotisProvider>);
  assert.equal(binding!.placeholder, 'Search tickets');
  await act(async () => { binding!.onChange('ticket c'); });
  assert.deepEqual(ids(), ['c'], 'the title holds the query, any case');
  await act(async () => { binding!.onChange(''); });
  assert.deepEqual(ids(), ['a', 'b', 'c', 'd']);
  await mount(<NotisProvider runtime={runtime}>{list({ search: { match: (t, query) => 'bd'.includes(t.id) && query === 'x' } })}</NotisProvider>);
  await act(async () => { binding!.onChange('x'); });
  assert.deepEqual(ids(), ['b', 'd']);
  await press('j');
  await press('j');
  assert.equal(cursorId(), 'd');
  await press('j');
  assert.equal(cursorId(), 'b', 'J wraps within the matches');
  // A page that keeps the query itself filters its own items: the list shows them all.
  await mount(<NotisProvider runtime={runtime}>{list({ search: { value: 'zzz', onChange: () => {} } })}</NotisProvider>);
  assert.deepEqual(ids(), ['a', 'b', 'c', 'd']);
  assert.equal(values[values.length - 1], 'zzz', 'its value goes to the top bar');
  await act(async () => { root!.unmount(); root = null; });
  assert.equal(binding, null, 'unmounting lets the top bar go');
});

test(`toolbar: one line, the title and count, then "+" (its key creates; C stays the host's) and the view menu with its actions`, async () => {
  const created: number[] = [];
  const sorted: string[] = [];
  await mount(list({
    title: { text: w('Tickets', 'Tickets'), count: 4 },
    create: { label: w('New ticket', 'Nouveau ticket'), onCreate: () => { created.push(1); }, key: 'n' },
    viewMenu: {
      sort: [{ id: 'new', label: 'Newest', checked: true, onSelect: () => { sorted.push('new'); } },
        { id: 'old', label: 'Oldest', onSelect: () => { sorted.push('old'); } }],
      actions: [{ id: 'refresh', label: w('Refresh research', 'Actualiser la recherche'), icon: 'arrow-clockwise', onSelect: () => { sorted.push('refresh'); } }],
      description: w('All open tickets.', 'Tous les tickets ouverts.'),
    },
  }));
  const bar = q('.nui-lr-list > .nui-lr-toolbar')!;
  // The first slot is the checkbox's room, kept on a list that cannot select.
  assert.deepEqual([...bar.children].map((el) => el.className), ['nui-lr-check', 'nui-lr-title', 'nui-lr-toolbar-spacer', 'nui-lr-tools']);
  assert.equal(q('.nui-lr-title-text')!.textContent, 'Tickets');
  assert.equal(q('.nui-lr-title-count')!.textContent, '4');
  assert.deepEqual([...bar.querySelectorAll('[data-part]')].map((el) => el.getAttribute('data-part')), ['create', 'view-menu']);
  assert.equal(q('[data-part="create"]')!.getAttribute('aria-label'), 'New ticket');
  await press('n');
  assert.deepEqual(created, [1], 'N creates from the list');
  await click(q('[data-part="create"]')!);
  assert.deepEqual(created, [1, 1]);
  await click(q('[data-part="view-menu"]')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  assert.equal(q('[role="menu"]')!.getAttribute('aria-label'), 'View options');
  assert.equal(q('[role="menu"] .nui-lr-view-note')!.textContent, 'All open tickets.');
  const items = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((el) => el.textContent);
  assert.deepEqual(items, ['Sort', 'Refresh research'], 'view actions follow the choices');
  assert.ok(q('[role="menu"] [role="separator"]'), 'a separator sets the actions apart');
  await click([...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find((el) => el.textContent === 'Refresh research')!);
  assert.deepEqual(sorted, ['refresh']);
  assert.match(cssRule('.nui-lr-toolbar') ?? '', /flex-wrap: nowrap;/);
  assert.match(cssRule('.nui-lr-toolbar') ?? '', /min-height: 44px;/);
  // Tabs: one TabRow line, the title leading the pills and the tools at its end.
  await mount(list({
    title: { text: 'Tickets' },
    tabs: { role: 'filter', items: [{ id: 'open', label: 'Open' }, { id: 'done', label: 'Done' }], value: 'open', onChange: () => {} },
    toolbarActions: <button type="button" id="refresh">Refresh</button>,
    create: { label: 'New ticket', onCreate: () => {} },
  }));
  assert.equal(q('.nui-lr-toolbar'), null);
  const row = q('.nui-lr-list > .nui-tabrow')!;
  assert.ok(row.querySelector('.nui-lr-title'), 'the title leads the pills');
  assert.ok(row.querySelector('[data-part="create"]'), '"+" ends the line');
  assert.deepEqual([...row.querySelector('.nui-lr-tools')!.children].map((el) => el.id || el.getAttribute('data-part')), ['refresh', 'create'], 'toolbar actions come before "+"');
  assert.equal(row.querySelectorAll('[role="radio"]').length, 2);
  assert.match(cssRule('.nui-tabrow') ?? '', /height: 44px;/);
});

test('infoLine: a line under the toolbar, above the rows', async () => {
  await mount(list({ title: { text: 'Skills' }, infoLine: <span id="info">Synced 2m ago</span> }));
  const listEl = q('.nui-lr-list')!;
  assert.deepEqual([...listEl.children].slice(0, 2).map((el) => el.className), ['nui-lr-toolbar', 'nui-lr-info']);
  assert.ok(q('.nui-lr-info #info'));
});

test('filters: chips at the start of the info line, each x clears its own filter', async () => {
  const cleared: string[] = [];
  await mount(list({ filters: [{ id: 'initiative', label: 'Podcasts', onClear: () => cleared.push('initiative') }],
    infoLine: <span id="info">Synced 2m ago</span> }));
  const info = q('.nui-lr-info')!;
  assert.deepEqual([...info.children].map((el) => el.className || el.id), ['nui-filter-chip', 'info']);
  await act(async () => { (info.querySelector('.nui-filter-chip-x') as HTMLElement).click(); });
  assert.deepEqual(cleared, ['initiative']);
  await mount(list({ filters: [] }));
  assert.equal(q('.nui-lr-info'), null, 'no filter and no info line draw no line');
});

test('filters: chips wrap onto another line, and the x that clears one gives focus to the list', async () => {
  assert.match(cssRule('.nui-lr-info') ?? '', /flex-wrap: wrap;/, 'chips that do not fit wrap instead of shrinking');
  let later: (() => void) | null = null;
  const NONE: Ticket[] = [];
  function Filtered({ deferred, reload, empty }: { deferred?: boolean; reload?: boolean; empty?: boolean }) {
    const [on, setOn] = useState(true);
    const [loading, setLoading] = useState(false);
    const [rows, setRows] = useState(TICKETS);
    const clear = () => {
      if (deferred) later = () => setOn(false);
      else if (empty) { setOn(false); setRows(NONE); later = () => setRows(TICKETS); }
      else { setOn(false); if (reload) { setLoading(true); later = () => setLoading(false); } }
    };
    return list({ loading, items: loading ? NONE : rows, filters: on ? [{ id: 'initiative', label: 'Podcasts', onClear: clear }] : [] });
  }
  const focused = () => doc.activeElement?.getAttribute('data-nui-item') ?? doc.activeElement?.className ?? null;
  await mount(<Filtered />);
  let x = q('.nui-filter-chip-x')!;
  x.focus();
  await act(async () => { x.click(); });
  assert.equal(q('.nui-filter-chip'), null);
  assert.equal(focused(), 'a', 'the cursor row takes focus, not the page');
  // A page that drops the filter later (after a navigation): the x keeps focus until its chip goes.
  await mount(<Filtered deferred />);
  x = q('.nui-filter-chip-x')!;
  x.focus();
  await act(async () => { x.click(); });
  assert.equal(doc.activeElement, x);
  await act(async () => { later!(); });
  assert.equal(focused(), 'a');
  // A list that reloads without the filter: its first row takes focus once it is back.
  await mount(<Filtered reload />);
  x = q('.nui-filter-chip-x')!;
  x.focus();
  await act(async () => { x.click(); });
  assert.ok(q('.nui-row-skel'), 'loading: no rows yet');
  await act(async () => { later!(); });
  assert.equal(focused(), 'a');
  // A list the clear leaves empty stops waiting: rows that come much later do not take focus from the page.
  await mount(<Filtered empty />);
  x = q('.nui-filter-chip-x')!;
  x.focus();
  await act(async () => { x.click(); });
  await act(async () => { later!(); });
  assert.notEqual(focused(), 'a', 'rows that arrive later leave focus where it is');
  // Focus the person moved somewhere else before the chip went stays there.
  await mount(<><input id="field" /><Filtered deferred /></>);
  x = q('.nui-filter-chip-x')!;
  x.focus();
  await act(async () => { x.click(); });
  q('#field')!.focus();
  await act(async () => { later!(); });
  assert.equal(doc.activeElement, q('#field'));
});

test('autoOpen: beside the list the first item opens; closed, the reader says how to pick one; one pane opens nothing', async () => {
  // One pane (a phone): the list shows and nothing opens, not even before the first measure.
  await withPanelsWidth(500, async () => { await mount(list({ autoOpen: true })); });
  assert.equal(q('.nui-panels')!.getAttribute('data-mode'), 'stacked');
  assert.equal(q('#reader'), null);
  await withPanelsWidth(1000, async () => { await mount(list({ autoOpen: true })); });
  assert.equal(q('#reader')!.textContent, 'Ticket A');
  await press('Escape');
  assert.equal(q('#reader'), null);
  const pick = q('.nui-lr-pick')!;
  assert.equal(pick.querySelector('p')!.textContent, 'Pick something from the list to read it.');
  assert.equal(pick.querySelectorAll('.nui-lr-pick-keys kbd, .nui-lr-pick-keys .nui-kbd-group').length > 0, true);
  // Where the reader would cover the list nothing opens on its own.
  await mount(list({ autoOpen: true, openAs: 'full' }));
  assert.equal(q('#reader'), null);
  assert.equal(q('.nui-lr-pick'), null);
});

test('autoOpen: folded, what the list opened by itself gives the list back; what the person opened stays', async () => {
  const fold = (width: number) => withPanelsWidth(width, async () => { await act(async () => { for (const said of [...watching]) said(); }); });
  await withPanelsWidth(1000, async () => { await mount(list({ autoOpen: true })); });
  assert.equal(q('#reader')!.textContent, 'Ticket A');
  await fold(500);
  assert.equal(q('.nui-panels')!.getAttribute('data-mode'), 'stacked');
  assert.equal(q('#reader'), null, 'the list is back');
  await fold(1000);
  assert.equal(q('#reader')!.textContent, 'Ticket A', 'beside the list it opens again');
  // Chosen by the person, the same record or another, it lasts through a fold.
  await click(q('[data-nui-item="a"]')!);
  await fold(500);
  assert.equal(q('#reader')!.textContent, 'Ticket A');
  await fold(1000);
  await click(q('[data-nui-item="b"]')!);
  await fold(500);
  assert.equal(q('#reader')!.textContent, 'Ticket B');
});

test('autoOpen: a record someone writes in is not closed by a fold', async () => {
  const write = (ticket: Ticket) => <article id="reader">{ticket.title}<input id="words" /></article>;
  await withPanelsWidth(1000, async () => { await mount(list({ autoOpen: true, reader: write })); });
  q('#words')!.focus();
  await withPanelsWidth(500, async () => { await act(async () => { for (const said of [...watching]) said(); }); });
  assert.notEqual(q('#reader'), null);
});

test('autoOpen: in a Space, which draws inside a root of its own, a record someone writes in is not closed by a fold either', async () => {
  if (root) await act(async () => { root!.unmount(); root = null; });
  doc.body.innerHTML = '<div id="shadow"></div>';
  const shadow = doc.getElementById('shadow')!.attachShadow({ mode: 'open' });
  const mountNode = doc.createElement('div'); shadow.appendChild(mountNode);
  root = createRoot(mountNode);
  engine = new KeyboardEngineCore();
  const write = (ticket: Ticket) => <article id="reader">{ticket.title}<input id="words" /></article>;
  try {
    await withPanelsWidth(1000, async () => {
      await act(async () => {
        root!.render(<KeyboardEngine host="portal" locale="en" platform="mac" engine={engine} document={doc} strict>
          {list({ autoOpen: true, openInUrl: false, reader: write })}
        </KeyboardEngine>);
      });
    });
    const words = shadow.querySelector<HTMLElement>('#words')!;
    words.focus();
    await withPanelsWidth(500, async () => { await act(async () => { for (const said of [...watching]) said(); }); });
    assert.equal(shadow.querySelector('#words'), words);
    assert.equal(shadow.activeElement, words);
  } finally {
    await act(async () => { root!.unmount(); root = null; });
  }
});

// ---- drag to select (the Manager's marquee) ----

/** Rows stacked 40px apart from y=0, 300px wide; the scroll area runs on below them. */
function layOutRows() {
  doc.querySelectorAll<HTMLElement>('[data-nui-item]').forEach((row, index) => {
    row.getBoundingClientRect = () => ({
      left: 0, top: index * 40, right: 300, bottom: index * 40 + 40, width: 300, height: 40, x: 0, y: index * 40,
      toJSON: () => ({}),
    }) as DOMRect;
  });
}

/** Press at `from` on `target`, move to `to` (past the threshold), release; then the click the browser sends. */
async function marquee(target: Element, from: [number, number], to: [number, number], clickOn: Element = target) {
  const at = (x: number, y: number) => ({ bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
  await act(async () => { target.dispatchEvent(new dom.window.MouseEvent('mousedown', at(...from))); });
  await act(async () => { doc.dispatchEvent(new dom.window.MouseEvent('mousemove', at(from[0] + 2, from[1] + 2))); });
  await act(async () => { doc.dispatchEvent(new dom.window.MouseEvent('mousemove', at(...to))); });
  const live = { selected: selectedIds(), overlay: !!q('.nui-marquee'), bar: !!q('.nui-selbar') };
  // The browser sends the click in the same task as the mouseup.
  await act(async () => {
    doc.dispatchEvent(new dom.window.MouseEvent('mouseup', at(...to)));
    clickOn.dispatchEvent(new dom.window.MouseEvent('click', at(...to)));
  });
  return live;
}

test('drag to select: a marquee from empty space selects the rows under it, live, and shows the selection bar', async () => {
  await mount(list({ actions: ['complete'], handlers: { complete: () => {} } }));
  layOutRows();
  const live = await marquee(q('.nui-lr-scroll')!, [320, 10], [100, 100], q('[data-nui-item="c"]')!);
  assert.deepEqual(live.selected, ['a', 'b', 'c'], 'rows under the rectangle are selected while dragging');
  assert.ok(live.overlay, 'the marquee shows while dragging');
  assert.ok(live.bar, 'the selection bar shows');
  assert.equal(q('.nui-marquee'), null, 'the marquee goes on release');
  assert.deepEqual(selectedIds(), ['a', 'b', 'c'], 'the click that ends the drag does not clear');
  assert.equal(q('#reader'), null, 'nor open the row it ends on');
  await click(q('[data-nui-item="d"]')!, { shift: true });
  assert.deepEqual(selectedIds(), ['a', 'b', 'c', 'd'], 'the last row under the marquee is the shift anchor');
});

test('drag to select: a press on a row or a control never starts a marquee', async () => {
  await mount(list({ selectable: true }));
  layOutRows();
  await marquee(q('[data-nui-item="a"]')!, [10, 10], [100, 150]);
  assert.deepEqual(selectedIds(), [], 'a drag from a row selects nothing');
  assert.equal(q('.nui-marquee'), null);
  await mount(list({ selectable: true, hasMore: true, onLoadMore: () => {} }));
  layOutRows();
  await marquee(q('.nui-lr-more button')!, [10, 170], [100, 10]);
  assert.deepEqual(selectedIds(), [], 'nor does a drag from a button in the list');
});

test('drag to select: a press on the leading strip of a row starts a marquee, its checkbox does not', async () => {
  await mount(list({ selectable: true }));
  layOutRows();
  const lead = q('[data-nui-item="a"] .nui-row-lead')!;
  assert.ok(lead, 'a selectable row has a leading strip');
  const live = await marquee(lead, [4, 10], [100, 100], q('[data-nui-item="c"]')!);
  assert.deepEqual(live.selected, ['a', 'b', 'c'], 'a full list still has a place to start a marquee');
  assert.ok(live.overlay);
  assert.equal(q('#reader'), null, 'the click that ends the drag opens nothing');
  await mount(list({ selectable: true }));
  layOutRows();
  await marquee(q('[data-nui-item="a"] .nui-row-check')!, [10, 10], [100, 100]);
  assert.equal(q('.nui-marquee'), null, 'the checkbox stays a checkbox');
});

test('drag to select: pending and disabled rows are skipped', async () => {
  await mount(list({ selectable: true, isPending: (t) => t.id === 'b', isDisabled: (t) => t.id === 'c' }));
  layOutRows();
  await marquee(q('.nui-lr-scroll')!, [320, 10], [100, 150]);
  assert.deepEqual(selectedIds(), ['a', 'd']);
});

test('drag to select: a plain click on empty space clears the selection', async () => {
  await mount(list({ selectable: true }));
  layOutRows();
  await click(q('[data-nui-item="a"]')!, { meta: true });
  await click(q('[data-nui-item="c"]')!, { meta: true });
  assert.deepEqual(selectedIds(), ['a', 'c']);
  await click(q('.nui-lr-scroll')!);
  assert.deepEqual(selectedIds(), []);
});

test('drag to select: off with dragSelect={false}, and on a list that cannot select several', async () => {
  await mount(list({ selectable: true, dragSelect: false }));
  layOutRows();
  await marquee(q('.nui-lr-scroll')!, [320, 10], [100, 150]);
  assert.deepEqual(selectedIds(), []);
  assert.equal(q('.nui-marquee'), null);
  await mount(list());
  layOutRows();
  const live = await marquee(q('.nui-lr-scroll')!, [320, 10], [100, 150]);
  assert.equal(live.overlay, false, 'no bulk action, no selection: no marquee');
});

// ---- row menu: its panel is portaled, but React bubbles its clicks to the row ----

/** Opens row `id`'s More menu; `item(name)` is its item whose label starts with `name` (keycaps follow the label). */
async function openRowMenu(id: string): Promise<{ item(name: string): HTMLElement }> {
  await click(q(`[data-nui-item="${id}"] .nui-row-more`)!);
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const items = [...doc.querySelectorAll<HTMLElement>('[role="menu"] [data-nui-menu-item]')];
  return {
    item: (name) => items.find((item) => item.querySelector('.nui-menu-label')?.textContent?.startsWith(name))!,
  };
}

test('row menu: Star, Delete and a Move to choice run on the row and leave the reader closed; Open and a row click open it', async () => {
  const ran: string[] = [];
  const opened: Array<string | null> = [];
  await mount(list({
    actions: ['star', 'delete', { id: 'move', label: 'Move to', options: [{ value: 'later', label: 'Later' }] }],
    handlers: {
      star: (items: Ticket[]) => { ran.push(`star:${items.map((t) => t.id)}`); },
      delete: (items: Ticket[]) => { ran.push(`delete:${items.map((t) => t.id)}`); },
      move: (items: Ticket[], choice) => { ran.push(`move:${items.map((t) => t.id)}:${choice!.value}`); },
    },
    onOpen: (ticket) => { opened.push(ticket?.id ?? null); },
  }));
  const closed = (why: string) => {
    assert.equal(q('#reader')?.textContent ?? null, null, why);
    assert.equal(new URL(dom.window.location.href).searchParams.get('open'), null, `${why}: no ?open`);
    assert.deepEqual(opened, [], `${why}: no onOpen`);
  };
  await click((await openRowMenu('b')).item('Star'));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(ran, ['star:b']);
  closed('Star from the row menu');
  await click((await openRowMenu('c')).item('Delete'));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(ran, ['star:b', 'delete:c']);
  closed('Delete from the row menu');
  await click((await openRowMenu('b')).item('Move to'));
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  closed('opening the Move to sub-menu');
  const later = [...doc.querySelectorAll<HTMLElement>('[role="menu"] [data-nui-menu-item]')]
    .find((item) => item.textContent === 'Later')!;
  await click(later);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(ran, ['star:b', 'delete:c', 'move:b:later']);
  closed('a Move to choice');
  // Open is the menu item that opens, and a plain click on the row still does.
  await click((await openRowMenu('a')).item('Open'));
  assert.equal(q('#reader')!.textContent, 'Ticket A');
  assert.deepEqual(opened, ['a']);
  await click(q('[data-nui-item="d"]')!);
  assert.equal(q('#reader')!.textContent, 'Ticket D');
  assert.deepEqual(opened, ['a', 'd']);
});

test('row menu: a press on its panel (its line, an item with Mod) neither opens the row nor touches the selection', async () => {
  const opened: Array<string | null> = [];
  await mount(list({
    actions: ['star', 'delete'],
    handlers: { star: () => {}, delete: () => {} },
    onOpen: (ticket) => { opened.push(ticket?.id ?? null); },
  }));
  layOutRows();
  await click(q('[data-nui-item="a"]')!, { meta: true });
  await click(q('[data-nui-item="c"]')!, { meta: true });
  assert.deepEqual(selectedIds(), ['a', 'c']);
  const items = await openRowMenu('b');
  await click(q('[role="menu"] [role="separator"]')!);
  assert.deepEqual(selectedIds(), ['a', 'c'], 'a press on the menu line is not a press on empty list space');
  await click(items.item('Star'), { meta: true });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(selectedIds(), ['a', 'c'], 'Mod on a menu item does not toggle the row');
  assert.equal(q('#reader')?.textContent ?? null, null, 'the reader stays closed');
  assert.deepEqual(opened, []);
});

test('a list in a scrolling page lets the wheel reach the page: its scroll area never contains overscroll', () => {
  // A ListReader in a page that scrolls (a dashboard Section) grows to its rows, so its scroll area never overflows.
  // Chromium applies overscroll-behavior to a scroll container even when it cannot scroll, so `contain` there kept
  // every wheel and touch scroll over the rows from reaching the page. The host contains overscroll at the Space root.
  assert.match(cssRule('.nui-lr-scroll') ?? '', /overflow-y: auto;/, 'a bounded list still scrolls on its own');
  const rules = [...toolkitCss.matchAll(/\n([^\n{}]*\.nui-lr-scroll[^\n{}]*) \{([^}]*)\}/g)];
  assert.ok(rules.length >= 3, 'the list scroll rules are found');
  for (const [, selector, body] of rules) assert.doesNotMatch(body, /overscroll-behavior(-y)?: contain/, selector);
});

test('a reader in a scrolling page lets the wheel reach the page: its body never contains overscroll', () => {
  // The same trap as the list's scroll area: a reader that grows with a scrolling page cannot scroll its body, and
  // Chromium still applied `contain` there, so the wheel and touch over an open item never reached the page.
  assert.match(cssRule('.nui-lr-reader-body') ?? '', /overflow-y: auto;/, 'a bounded reader still scrolls on its own');
  const rules = [...toolkitCss.matchAll(/\n([^\n{}]*\.nui-lr-reader-body[^\n{}]*) \{([^}]*)\}/g)];
  assert.ok(rules.length >= 2, 'the reader body rules are found');
  for (const [, selector, body] of rules) assert.doesNotMatch(body, /overscroll-behavior(-y)?: contain/, selector);
});

test('Tabs: wrap puts the tabs that do not fit on a next line instead of scrolling; the default strip scrolls', async () => {
  await mount(<Tabs tabs={TAB_ITEMS} value="open" onChange={() => undefined} wrap />);
  assert.equal(q('[role="tablist"]')?.hasAttribute('data-wrap'), true);
  await mount(<TabsHarness />);
  assert.equal(q('[role="tablist"]')?.hasAttribute('data-wrap'), false);
  const rule = toolkitCss.slice(toolkitCss.indexOf('\n.nui-tabs[data-wrap] {'));
  assert.match(rule.slice(0, rule.indexOf('}')), /flex-wrap: wrap; overflow: visible;/);
});

test('Row: iconSize sizes the lead for a picture; keepLabels holds the labels while the meta start truncates', async () => {
  await mount(
    <>
      <Row icon={<img src="data:," alt="" />} iconSize={40} title="Lunch" meta="640 kcal" />
      <Row icon="fork-knife" title="Dinner" meta="Pasta" labels={[{ label: 'Negotiation' }]} keepLabels />
      <Row icon="fork-knife" title="Snack" meta="Apple" labels={[{ label: 'Negotiation' }]} />
    </>,
  );
  const leads = [...doc.querySelectorAll('.nui-row-lead')] as HTMLElement[];
  assert.equal(leads[0]!.style.getPropertyValue('--nui-row-lead'), '40px');
  assert.equal(leads[0]!.hasAttribute('data-size'), true);
  assert.equal(leads[1]!.style.getPropertyValue('--nui-row-lead'), '', 'the 20px default');
  assert.equal(leads[1]!.hasAttribute('data-size'), false, 'an image lead without iconSize keeps its own size');
  assert.ok(leads[1]!.querySelector('svg'), 'fork-knife is in the icon set');
  const labels = [...doc.querySelectorAll('.nui-row-labels')] as HTMLElement[];
  assert.equal(labels[0]!.hasAttribute('data-keep'), true);
  assert.equal(labels[1]!.hasAttribute('data-keep'), false);
  const rule = (selector: string) => {
    const at = toolkitCss.indexOf(`\n${selector} {`);
    return at < 0 ? '' : toolkitCss.slice(toolkitCss.indexOf('{', at) + 1, toolkitCss.indexOf('}', at));
  };
  assert.match(rule('.nui-row-lead'), /width: var\(--nui-row-lead, 20px\); height: var\(--nui-row-lead, 20px\);/);
  assert.match(rule('.nui-row-icon'), /font-size: calc\(var\(--nui-row-lead, 20px\) \* \.8\);/, 'a 16px glyph in the 20px lead');
  assert.match(rule('.nui-row-labels[data-keep]'), /flex: 0 0 auto;/);
  assert.match(rule('.nui-row-lead[data-size] > .nui-row-icon > :where(img, picture, video)'), /object-fit: cover;/,
    'a sized lead crops its picture square');
});

test('Back restores the phone list position when the host insets briefly shrink behind a record', async () => {
  const win = dom.window as unknown as { matchMedia?: (query: string) => unknown };
  const before = win.matchMedia;
  win.matchMedia = (query: string) => ({ matches: query === PHONE_WIDTH, media: query, addEventListener() {}, removeEventListener() {} });
  try {
    await mount(list({ readerLabel: (ticket) => ticket.title }));
    const rows = q('.nui-lr-scroll')!;
    rows.scrollTop = 473;
    await click(q('[data-nui-item="c"]')!);
    assert.ok(q('.nui-lr-bar[data-phone]'));
    // The safe area and the bottom dock temporarily stop padding the list behind the reader.
    rows.scrollTop = 331;
    await click(q('.nui-lr-bar [data-part="back"]')!);
    assert.equal(rows.scrollTop, 473);
  } finally { win.matchMedia = before; }
});

test('a full phone reader remembers the list before display:none makes scrollTop read zero', async () => {
  const win = dom.window as unknown as { matchMedia?: (query: string) => unknown };
  const before = win.matchMedia;
  win.matchMedia = (query: string) => ({ matches: query === PHONE_WIDTH, media: query, addEventListener() {}, removeEventListener() {} });
  try {
    const render = await mount(list({ openAs: 'full' }));
    const rows = q('.nui-lr-scroll')!;
    let top = 470;
    Object.defineProperty(rows, 'scrollTop', {
      get: () => rows.closest('.nui-lr[data-mode="full"][data-reader-open]') ? 0 : top,
      set: (value: number) => { top = value; },
    });
    await click(q('[data-nui-item="c"]')!);
    assert.equal(rows.scrollTop, 0);
    top = 0;
    await click(q('.nui-lr-bar [data-part="back"]')!);
    assert.equal(rows.scrollTop, 470);
    // A controlled selection can come from route history without a row click.
    await render(list({ openAs: 'full', open: null }));
    rows.scrollTop = 218;
    rows.dispatchEvent(new dom.window.Event('scroll'));
    await render(list({ openAs: 'full', open: 'a' }));
    assert.equal(rows.scrollTop, 0);
    top = 0;
    await render(list({ openAs: 'full', open: null }));
    assert.equal(rows.scrollTop, 218);
  } finally { win.matchMedia = before; }
});
