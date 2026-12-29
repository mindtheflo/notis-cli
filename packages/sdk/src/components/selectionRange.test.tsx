import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { getSelectionRangeIn, getSelectionRangesIn, hasSelectionIn } from './selectionRange';
import { CiteSelectionBar } from './SelectionActionBar';
import { NOTIS_CONTEXT_CLIPBOARD_TYPE, addCopiedSelectionToClipboard } from './NotisSelectionBoundary';

const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'http://localhost/space' });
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
  CustomEvent: dom.window.CustomEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const doc = dom.window.document;

function stubCoarsePointer(matches: boolean) {
  const prev = dom.window.matchMedia;
  Object.defineProperty(dom.window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query === '(pointer: coarse)' ? matches : false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
  });
  return () => {
    Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: prev });
  };
}

function stubRangeGeometry(textNode: Text, rect = { left: 40, right: 160, top: 120, bottom: 140, width: 120, height: 20 }) {
  const proto = dom.window.Range.prototype as Range & { getClientRects?: unknown; getBoundingClientRect?: unknown };
  const prevClient = proto.getClientRects;
  const prevBounding = proto.getBoundingClientRect;
  const domRect = { ...rect, x: rect.left, y: rect.top, toJSON() {} } as DOMRect;
  proto.getClientRects = () => [domRect] as unknown as DOMRectList;
  proto.getBoundingClientRect = () => domRect;
  void textNode;
  return () => {
    proto.getClientRects = prevClient;
    proto.getBoundingClientRect = prevBounding;
  };
}

test('getSelectionRangeIn reads WebKit Shadow DOM selections via getComposedRanges (object and legacy positional forms)', () => {
  const host = doc.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  const p = doc.createElement('p');
  p.textContent = 'Select words to comment on them.';
  shadow.appendChild(p);
  doc.body.appendChild(host);
  const textNode = p.firstChild as Text;

  const origGetSelection = dom.window.getSelection;
  try {
    // WebKit omits ShadowRoot.getSelection and reports window.getSelection() as collapsed on the host.
    let mode: 'options' | 'positional' = 'options';
    const fakeSelection = {
      rangeCount: 1,
      isCollapsed: true,
      anchorNode: host,
      focusNode: host,
      toString: () => '',
      getRangeAt: () => {
        const r = doc.createRange();
        r.setStart(host, 0);
        r.setEnd(host, 0);
        return r;
      },
      getComposedRanges: (arg: unknown) => {
        if (mode === 'positional' && !(arg instanceof dom.window.ShadowRoot)) {
          throw new TypeError('Expected ShadowRoot argument');
        }
        const roots = arg instanceof dom.window.ShadowRoot
          ? [arg]
          : (arg as { shadowRoots?: ShadowRoot[] })?.shadowRoots ?? [];
        if (!roots.includes(shadow)) return [];
        return [{ startContainer: textNode, startOffset: 16, endContainer: textNode, endOffset: 23, collapsed: false }];
      },
      removeAllRanges() {},
    };
    dom.window.getSelection = () => fakeSelection as unknown as Selection;

    const hit1 = getSelectionRangeIn(p);
    assert.ok(hit1);
    assert.equal(hit1.range.toString(), 'comment');
    assert.equal(hasSelectionIn(p), true);

    mode = 'positional';
    const hit2 = getSelectionRangesIn(p);
    assert.ok(hit2);
    assert.equal(hit2.ranges[0]!.toString(), 'comment');
  } finally {
    dom.window.getSelection = origGetSelection;
    host.remove();
  }
});

test('CiteSelectionBar inside WebKit Shadow DOM survives touch tap selection-collapse and switches to immediate mode for mouse on iPad', async () => {
  const host = doc.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  const mountNode = doc.createElement('div');
  shadow.appendChild(mountNode);
  doc.body.appendChild(host);

  const restoreCoarse = stubCoarsePointer(true);
  const cited: string[] = [];
  const commented: string[] = [];

  function Surface() {
    const ref = useRef<HTMLDivElement>(null);
    return (
      <div ref={ref} data-surface>
        <p data-body>We launch the new comments panel on Tuesday.</p>
        <CiteSelectionBar
          root={ref}
          onCite={(_range, text) => cited.push(text)}
          onComment={(_range, text) => commented.push(text)}
        />
      </div>
    );
  }

  let root: Root | null = createRoot(mountNode);
  await act(async () => { root!.render(<Surface />); });

  const paragraph = shadow.querySelector('[data-body]')!;
  const textNode = paragraph.firstChild as Text;
  const restoreGeometry = stubRangeGeometry(textNode);
  const origGetSelection = dom.window.getSelection;
  let activeRange: { startOffset: number; endOffset: number } | null = { startOffset: 18, endOffset: 26 };

  const fakeSelection = {
    get rangeCount() { return activeRange ? 1 : 0; },
    get isCollapsed() { return true; },
    anchorNode: host,
    focusNode: host,
    toString: () => '',
    getRangeAt: () => {
      const r = doc.createRange();
      r.setStart(host, 0);
      r.setEnd(host, 0);
      return r;
    },
    getComposedRanges: (arg: { shadowRoots?: ShadowRoot[] }) => {
      if (!activeRange || !arg?.shadowRoots?.includes(shadow)) return [];
      return [{
        startContainer: textNode,
        startOffset: activeRange.startOffset,
        endContainer: textNode,
        endOffset: activeRange.endOffset,
        collapsed: false,
      }];
    },
    removeAllRanges() { activeRange = null; },
  };
  dom.window.getSelection = () => fakeSelection as unknown as Selection;

  try {
    // 1. Touch selection inside WebKit Shadow DOM: selectionchange settles after 450ms and shows Cite + Comment.
    await act(async () => {
      doc.dispatchEvent(new dom.window.Event('selectionchange'));
      await new Promise((resolve) => setTimeout(resolve, 490));
    });

    const commentBtn = shadow.querySelector<HTMLButtonElement>('[data-selection-action="comment"]');
    const citeBtn = shadow.querySelector<HTMLButtonElement>('[data-selection-action="cite"]');
    assert.ok(citeBtn, 'Cite button renders in WebKit Shadow DOM');
    assert.equal(citeBtn.getAttribute('title'), 'Cite in chat', 'selected by touch: its title names no key');
    assert.ok(commentBtn, 'Comment button renders in WebKit Shadow DOM');

    // 2. Simulate iOS collapsing the selection when tapping Comment before click fires.
    await act(async () => {
      commentBtn.dispatchEvent(new dom.window.Event('touchstart', { bubbles: true, composed: true }));
      activeRange = null;
      doc.dispatchEvent(new dom.window.Event('selectionchange'));
    });
    assert.ok(shadow.querySelector('[data-selection-action="comment"]'), 'bar stays mounted during touch tap');
    await act(async () => {
      commentBtn.click();
    });
    assert.deepEqual(commented, ['comments']);

    // 3. Mouse/trackpad on iPad ((pointer: coarse) still true): pointerdown with pointerType=mouse switches to immediate mouseup.
    activeRange = { startOffset: 36, endOffset: 43 };
    await act(async () => {
      const pd = new dom.window.Event('pointerdown', { bubbles: true, composed: true });
      Object.defineProperty(pd, 'pointerType', { value: 'mouse' });
      paragraph.dispatchEvent(pd);
      paragraph.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, composed: true }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    const citeAfterMouse = shadow.querySelector<HTMLButtonElement>('[data-selection-action="cite"]');
    assert.ok(citeAfterMouse, 'Cite bar appears immediately after mouseup on iPad with mouse/trackpad');
    assert.match(citeAfterMouse.getAttribute('title') ?? '', /^Cite in chat \((⇧⌘C|Ctrl\+Shift\+C)\)$/, 'with a mouse, its title names the key of this computer');
    await act(async () => { citeAfterMouse.click(); });
    assert.deepEqual(cited, ['Tuesday']);
  } finally {
    dom.window.getSelection = origGetSelection;
    restoreGeometry();
    restoreCoarse();
    await act(async () => { root?.unmount(); root = null; });
    host.remove();
  }
});

test('addCopiedSelectionToClipboard quotes WebKit Shadow DOM text via getComposedRanges', () => {
  const host = doc.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  const boundary = doc.createElement('div');
  const p = doc.createElement('p');
  p.textContent = 'Copy from a Shadow DOM Space.';
  boundary.appendChild(p);
  shadow.appendChild(boundary);
  doc.body.appendChild(host);
  const textNode = p.firstChild as Text;

  const origGetSelection = dom.window.getSelection;
  const fakeSelection = {
    rangeCount: 1,
    isCollapsed: true,
    toString: () => '',
    getRangeAt: () => doc.createRange(),
    getComposedRanges: (arg: { shadowRoots?: ShadowRoot[] }) => (
      arg?.shadowRoots?.includes(shadow)
        ? [{ startContainer: textNode, startOffset: 12, endContainer: textNode, endOffset: 28, collapsed: false }]
        : []
    ),
    removeAllRanges() {},
  };
  dom.window.getSelection = () => fakeSelection as unknown as Selection;

  try {
    const written = new Map<string, string>();
    const payload = addCopiedSelectionToClipboard({
      currentTarget: boundary,
      target: p,
      defaultPrevented: false,
      preventDefault() {},
      clipboardData: {
        getData: (type: string) => written.get(type) ?? '',
        setData: (type: string, value: string) => { written.set(type, value); },
      },
    } as never, { title: 'Launch brief' });

    assert.ok(payload);
    assert.equal(payload.text, 'Shadow DOM Space');
    assert.ok(written.get(NOTIS_CONTEXT_CLIPBOARD_TYPE)?.includes('Shadow DOM Space'));
  } finally {
    dom.window.getSelection = origGetSelection;
    host.remove();
  }
});
