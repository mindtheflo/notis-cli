/**
 * Connects a Space's comment panes (`CommentPane`, `PassageCommentPane`) to the Space page root (`[data-notis-app-root]`)
 * so `point` and `box` comment modes work anywhere on the page (including over galleries, images and buttons without
 * triggering them), show a dedicated cursor, and render page-level pins and zones without duplicating an explicit
 * `<CommentPins anchorKey={null} />`.
 */

import { createContext, useCallback, useContext, useMemo, useRef, useSyncExternalStore, type Context, type ReactNode } from 'react';

export interface CommentPageRootValue {
  element: HTMLDivElement | null;
  registerPagePins(): () => void;
  hasPagePins(): boolean;
  subscribe(listener: () => void): () => void;
}

const COMMENT_PAGE_ROOT_SYMBOL = Symbol.for('notis.sdk.commentPageRoot');

type CommentPageRootGlobal = typeof globalThis & {
  [COMMENT_PAGE_ROOT_SYMBOL]?: Context<CommentPageRootValue | null>;
};

function getCommentPageRootContext(): Context<CommentPageRootValue | null> {
  const scope = globalThis as CommentPageRootGlobal;
  if (!scope[COMMENT_PAGE_ROOT_SYMBOL]) {
    scope[COMMENT_PAGE_ROOT_SYMBOL] = createContext<CommentPageRootValue | null>(null);
  }
  return scope[COMMENT_PAGE_ROOT_SYMBOL]!;
}

const CommentPageRootContext = getCommentPageRootContext();

export function CommentPageRootProvider({ element, children }: { element: HTMLDivElement | null; children: ReactNode }) {
  const count = useRef(0);
  const listeners = useRef(new Set<() => void>());
  const notify = useCallback(() => {
    for (const listener of [...listeners.current]) listener();
  }, []);
  const registerPagePins = useCallback(() => {
    count.current += 1;
    notify();
    return () => {
      count.current = Math.max(0, count.current - 1);
      notify();
    };
  }, [notify]);
  const hasPagePins = useCallback(() => count.current > 0, []);
  const subscribe = useCallback((listener: () => void) => {
    listeners.current.add(listener);
    return () => { listeners.current.delete(listener); };
  }, []);
  const value = useMemo<CommentPageRootValue>(
    () => ({ element, registerPagePins, hasPagePins, subscribe }),
    [element, registerPagePins, hasPagePins, subscribe],
  );
  return <CommentPageRootContext.Provider value={value}>{children}</CommentPageRootContext.Provider>;
}

export function useCommentPageRoot(): CommentPageRootValue | null {
  return useContext(CommentPageRootContext);
}

const NOOP_SUBSCRIBE = () => () => {};
const NO_PAGE_PINS = () => false;

export function useHasExplicitPagePins(ctx: CommentPageRootValue | null): boolean {
  return useSyncExternalStore(ctx?.subscribe ?? NOOP_SUBSCRIBE, ctx?.hasPagePins ?? NO_PAGE_PINS, NO_PAGE_PINS);
}

/** Comment chrome that stays interactive (clickable with its own cursor) while point/box mode is active. */
const COMMENT_UI_SELECTOR = [
  '.nui-comment-capture',
  '.nui-comment-toolbar',
  '.nui-comment-pane',
  '.nui-comment-new-box',
  '.nui-comment-pin',
  '.nui-toast',
  '[data-notis-selection-ui]',
].join(', ');

/** Comment chrome that should never have a synthetic post-pointerup click swallowed. */
const SWALLOW_EXEMPT_SELECTOR = [
  '.nui-comment-toolbar',
  '.nui-comment-pane',
  '.nui-comment-new-box',
  '.nui-comment-pin',
  '.nui-toast',
].join(', ');

function elementOf(target: EventTarget | null): Element | null {
  if (!target || typeof Node === 'undefined') return null;
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

/** True when `target` is inside comment chrome or an explicit `<CommentPins>` capture surface. */
export function isCommentUiTarget(target: EventTarget | null): boolean {
  return Boolean(elementOf(target)?.closest(COMMENT_UI_SELECTOR));
}

export interface CommentSurfaceMetrics {
  originLeft: number;
  originTop: number;
  scrollLeft: number;
  scrollTop: number;
  width: number;
  height: number;
  scrollable: boolean;
}

const SURFACE_OVERLAY_SELECTOR = [
  '.nui-comment-pin',
  '.nui-comment-zone',
  '.nui-comment-capture',
  '[data-notis-selection-ui]',
  '[data-notis-layer-root]',
].join(', ');

/** True for overlay/portaled children that should never inflate a comment surface's content dimensions. */
export function isSurfaceOverlayChild(element: Element): boolean {
  if (typeof element.matches === 'function' && element.matches(SURFACE_OVERLAY_SELECTOR)) return true;
  const view = element.ownerDocument?.defaultView;
  if (!view) return false;
  const pos = view.getComputedStyle(element).position;
  return pos === 'absolute' || pos === 'fixed';
}

/**
 * Measures a comment surface's full content coordinate box. For a scrolling Space root (`height: 100%; overflow-y: auto`),
 * `getBoundingClientRect()` only returns the visible viewport slice while `top: N%` resolves against `clientHeight`;
 * measuring content bounds + scroll offsets keeps point/box coordinates and rendered pins aligned across scrolling.
 */
export function measureCommentSurface(element: HTMLElement): CommentSurfaceMetrics {
  const rect = element.getBoundingClientRect();
  const originLeft = rect.left + (element.clientLeft || 0);
  const originTop = rect.top + (element.clientTop || 0);
  const scrollLeft = element.scrollLeft || 0;
  const scrollTop = element.scrollTop || 0;
  const clientWidth = element.clientWidth || rect.width;
  const clientHeight = element.clientHeight || rect.height;

  const view = element.ownerDocument?.defaultView;
  const rootStyle = view ? view.getComputedStyle(element) : null;
  const sheetRoom = Math.max(0, parseFloat(element.dataset?.notisSheetRoom ?? '') || 0);
  const padRight = rootStyle ? (parseFloat(rootStyle.paddingRight) || 0) : 0;
  const rawPadBottom = rootStyle ? (parseFloat(rootStyle.paddingBottom) || 0) : 0;
  const padBottom = Math.max(0, rawPadBottom - sheetRoom);

  let flowRight = 0;
  let flowBottom = 0;
  for (const child of Array.from(element.children)) {
    if (isSurfaceOverlayChild(child)) continue;
    const childRect = child.getBoundingClientRect();
    if (childRect.width === 0 && childRect.height === 0) continue;
    const childStyle = view ? view.getComputedStyle(child) : null;
    const marginRight = childStyle ? (parseFloat(childStyle.marginRight) || 0) : 0;
    const marginBottom = childStyle ? (parseFloat(childStyle.marginBottom) || 0) : 0;
    const overflowX = childStyle?.overflowX || 'visible';
    const overflowY = childStyle?.overflowY || 'visible';
    const childRight = Math.max(
      childRect.right - originLeft,
      overflowX === 'visible' ? (childRect.left - originLeft) + (child.scrollWidth || 0) : 0,
    );
    const childBottom = Math.max(
      childRect.bottom - originTop,
      overflowY === 'visible' ? (childRect.top - originTop) + (child.scrollHeight || 0) : 0,
    );
    flowRight = Math.max(flowRight, childRight + scrollLeft + marginRight);
    flowBottom = Math.max(flowBottom, childBottom + scrollTop + marginBottom);
  }

  const width = flowRight > 0
    ? Math.max(clientWidth, scrollLeft + clientWidth, flowRight + padRight)
    : Math.max(rect.width, scrollLeft + clientWidth, element.scrollWidth || 0);
  const unpaddedScrollHeight = Math.max(0, (element.scrollHeight || 0) - sheetRoom);
  const unpaddedScrollEnd = Math.max(0, scrollTop + clientHeight - sheetRoom);
  const height = flowBottom > 0
    ? Math.max(clientHeight, unpaddedScrollEnd, flowBottom + padBottom)
    : Math.max(rect.height, unpaddedScrollEnd, unpaddedScrollHeight);
  const scrollable = height > clientHeight + 1 || width > clientWidth + 1 || scrollTop > 0 || scrollLeft > 0;
  return { originLeft, originTop, scrollLeft, scrollTop, width, height, scrollable };
}

/** True when a pointer event directly on `element` lands on its own scrollbar outside the client padding box. */
export function isOnElementScrollbar(element: HTMLElement, clientX: number, clientY: number): boolean {
  const rect = element.getBoundingClientRect();
  const originLeft = rect.left + (element.clientLeft || 0);
  const originTop = rect.top + (element.clientTop || 0);
  const hitX = element.clientWidth > 0 && (clientX < originLeft || clientX >= originLeft + element.clientWidth);
  const hitY = element.clientHeight > 0 && (clientY < originTop || clientY >= originTop + element.clientHeight);
  return hitX || hitY;
}

/**
 * Swallows the browser's synthetic `click` dispatched right after `pointerup` when a point or box comment is placed,
 * so clicking a gallery thumbnail, screenshot button or link in point/box mode never opens or activates it — even
 * after the capture layer unmounts on `pointerup`.
 */
export function swallowNextClick(target: EventTarget | null, clientX?: number, clientY?: number): void {
  const node = typeof Node !== 'undefined' && target instanceof Node ? target : null;
  const doc = node?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  if (!doc) return;
  const root = node?.getRootNode?.();
  const targets: EventTarget[] = [doc];
  if (root && root !== doc) targets.push(root);
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    for (const item of targets) {
      item.removeEventListener('click', onClick, true);
      item.removeEventListener('pointerdown', cleanup, true);
    }
  };
  const onClick = (event: Event) => {
    const mouse = event as MouseEvent;
    // Keyboard clicks (detail === 0) and clicks inside comment chrome are never synthetic post-pointerup clicks.
    if (mouse.detail === 0) return;
    const hit = (typeof event.composedPath === 'function' ? event.composedPath()[0] : null) ?? event.target;
    if (elementOf(hit)?.closest(SWALLOW_EXEMPT_SELECTOR)) return;
    if (typeof clientX === 'number' && typeof clientY === 'number'
      && Number.isFinite(clientX) && Number.isFinite(clientY)
      && (Math.abs(mouse.clientX - clientX) > 16 || Math.abs(mouse.clientY - clientY) > 16)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    cleanup();
  };
  for (const item of targets) {
    item.addEventListener('click', onClick, true);
    item.addEventListener('pointerdown', cleanup, true);
  }
  const timer = setTimeout(cleanup, 350);
}
