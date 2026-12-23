/**
 * Orders a page's comment threads by where each comment actually sits on the page (SPC-116):
 * whole-page comments first, then placed comments in visual / DOM order (text reading offset,
 * named-field marks, anchored list/table items via `[data-comment-anchor]`, pins/zones by y/x,
 * recording moments by time), falling back to structural page-place order when the DOM is absent.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { SpaceCommentRow } from '../../space';
import { locateTextComments } from '../../components/SpaceTextComments';
import {
  COMMENT_ANCHOR_ATTR,
  compareThreadPagePlace,
  isWholePageComment,
  orderCommentThreads,
  type CommentOrder,
  type CommentThread,
} from './commentModel';
import { rememberPagePlaces } from './pagePlaces';
import { measureCommentSurface, useCommentPageRoot } from './pageRoot';

interface DomPlace {
  rootIndex: number;
  node: Node;
  offset: number;
  hasRect: boolean;
  top: number;
  left: number;
  rowRank: number;
  colRank: number;
  subY: number | null;
  subX: number | null;
  subTime: number | null;
  /** True for text `Range` and `.nui-passage-mark` overlay placements so equal visual text places tie-break newest-first. */
  textPlace?: boolean;
  /** True when a named-field comment fell back to its `[data-passage-field]` container (e.g. a `<textarea>`). */
  fieldFallback?: boolean;
}

export interface PageDomOrderOptions {
  /** Fallback comparator for threads without a live DOM place or sharing a `[data-passage-field]` container (e.g. `<textarea>`). */
  fallbackCompare?: (a: CommentThread, b: CommentThread) => number;
  /** Thread record keys whose named-field passage is known to be gone/changed (skip `[data-passage-field]` fallback). */
  changedIds?: ReadonlySet<string>;
  /** Filled with the threads found on the page: the order of the others is a guess. */
  located?: Set<string>;
}

/** Whether `element` sits inside a hidden or put-away page (an earlier kept Space view). */
function putAway(element: HTMLElement): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hidden || node.style.display === 'none' || node.hasAttribute('inert')) return true;
  }
  return false;
}

/** Active Space page root(s) in `doc`, or the explicit `preferred` root if connected and visible. */
export function activeCommentPageRoots(doc: Document, preferred: HTMLElement | null = null): HTMLElement[] {
  if (preferred && preferred.isConnected && !putAway(preferred)) return [preferred];
  const roots = new Set<HTMLElement>();
  for (const host of doc.querySelectorAll<HTMLElement>('div, main, section, [data-notis-app], [data-notis-space-host]')) {
    if (putAway(host)) continue;
    const root = host.shadowRoot?.querySelector<HTMLElement>('[data-notis-app-root]') ?? null;
    if (root && root.isConnected && !putAway(root)) roots.add(root);
  }
  if (roots.size === 0) {
    for (const root of doc.querySelectorAll<HTMLElement>('[data-notis-app-root]')) {
      if (!putAway(root) && root.isConnected) roots.add(root);
    }
  }
  if (roots.size > 0) return [...roots];
  return doc.body && !putAway(doc.body) ? [doc.body] : [];
}

/** Open shadow roots of active page hosts so late `[data-notis-app-root]` insertions inside them are observed. */
function openPageShadowRoots(doc: Document): ShadowRoot[] {
  const roots = new Set<ShadowRoot>();
  for (const host of doc.querySelectorAll<HTMLElement>('div, main, section, [data-notis-app], [data-notis-space-host]')) {
    if (putAway(host) || insideCommentChrome(host)) continue;
    if (host.shadowRoot) roots.add(host.shadowRoot);
  }
  return [...roots];
}

function insideCommentChrome(node: Node): boolean {
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return Boolean(el?.closest('.nui-comment-pane, [data-notis-chat-panel]'));
}

function rectOf(target: Element | Range): { hasRect: boolean; top: number; left: number; width: number; height: number } {
  if (typeof target.getBoundingClientRect !== 'function') {
    return { hasRect: false, top: 0, left: 0, width: 0, height: 0 };
  }
  const rect = target.getBoundingClientRect();
  const hasRect = rect.height > 0 || rect.width > 0;
  return { hasRect, top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

function compareDomOrder(a: DomPlace, b: DomPlace): number {
  if (a.rootIndex !== b.rootIndex) return a.rootIndex - b.rootIndex;
  if (a.node === b.node) {
    if (a.offset !== b.offset) return a.offset - b.offset;
  } else {
    const pos = a.node.compareDocumentPosition(b.node);
    // Node.DOCUMENT_POSITION_FOLLOWING (4) means b follows a -> a comes first.
    if (pos & 4) return -1;
    // Node.DOCUMENT_POSITION_PRECEDING (2) means b precedes a -> b comes first.
    if (pos & 2) return 1;
  }
  if (a.subTime != null && b.subTime != null && a.subTime !== b.subTime) return a.subTime - b.subTime;
  if (a.subY != null && b.subY != null) {
    if (a.subY !== b.subY) return a.subY - b.subY;
    const ax = a.subX ?? 0;
    const bx = b.subX ?? 0;
    if (ax !== bx) return ax - bx;
  }
  return 0;
}

const VISUAL_CLUSTER_PX = 4;

/**
 * Assigns deterministic, permutation-invariant visual row and column ranks to rect-bearing places in each root
 * so `comparePlaces` is a strict weak ordering (transitive even for chains spaced <= 4px apart).
 */
function assignVisualRanks(places: Map<string, DomPlace>): void {
  const byRoot = new Map<number, DomPlace[]>();
  for (const place of places.values()) {
    if (!place.hasRect) continue;
    const list = byRoot.get(place.rootIndex);
    if (list) list.push(place);
    else byRoot.set(place.rootIndex, [place]);
  }
  for (const list of byRoot.values()) {
    list.sort((a, b) => a.top - b.top || a.left - b.left || compareDomOrder(a, b));
    let rowRank = 0;
    let rowAnchorTop = Number.NEGATIVE_INFINITY;
    const rows: DomPlace[][] = [];
    for (const place of list) {
      if (!rows.length || place.top - rowAnchorTop > VISUAL_CLUSTER_PX) {
        rowRank += 1;
        rowAnchorTop = place.top;
        rows.push([place]);
      } else {
        rows[rows.length - 1]!.push(place);
      }
      place.rowRank = rowRank;
    }
    for (const row of rows) {
      row.sort((a, b) => a.left - b.left || compareDomOrder(a, b));
      let colRank = 0;
      let colAnchorLeft = Number.NEGATIVE_INFINITY;
      for (const place of row) {
        if (colRank === 0 || place.left - colAnchorLeft > VISUAL_CLUSTER_PX) {
          colRank += 1;
          colAnchorLeft = place.left;
        }
        place.colRank = colRank;
      }
    }
  }
}

/** Transitive visual comparison when places have layout geometry, falling back to DOM order. */
function comparePlaces(a: DomPlace, b: DomPlace): number {
  if (a.rootIndex !== b.rootIndex) return a.rootIndex - b.rootIndex;
  if (a.hasRect !== b.hasRect) return a.hasRect ? -1 : 1;
  if (a.hasRect && b.hasRect) {
    if (a.rowRank !== b.rowRank) return a.rowRank - b.rowRank;
    if (a.colRank !== b.colRank) return a.colRank - b.colRank;
    // Two text passages at the same visual position (e.g. a named-field overlay mark and a page-text Range
    // quoting the same words) share one place and must tie-break newest-first rather than overlay-vs-Text DOM order.
    if (a.textPlace && b.textPlace) {
      if (a.node === b.node && a.offset !== b.offset) return a.offset - b.offset;
      return 0;
    }
  }
  return compareDomOrder(a, b);
}

/**
 * Pure DOM-aware page-place ordering for a list of threads against the given `roots`.
 * Whole-page comments come first; placed comments are ordered by their visual / DOM position in `roots`,
 * with structural page-place comparison (`compareThreadPagePlace`) or `options.fallbackCompare` as fallback and tie-breaker.
 */
export function orderThreadsByPageDom(
  threads: readonly CommentThread[],
  roots: readonly HTMLElement[],
  options?: PageDomOrderOptions,
): CommentThread[] {
  if (threads.length <= 1) return [...threads];
  const fallbackCompare = options?.fallbackCompare ?? compareThreadPagePlace;
  const changedIds = options?.changedIds;
  if (!roots.length) {
    if (!options?.fallbackCompare) return orderCommentThreads(threads, 'page');
    return [...threads].sort((a, b) => {
      const aWhole = isWholePageComment(a);
      const bWhole = isWholePageComment(b);
      if (aWhole !== bWhole) return aWhole ? -1 : 1;
      if (aWhole && bWhole) return compareThreadPagePlace(a, b);
      return fallbackCompare(a, b);
    });
  }

  const places = new Map<string, DomPlace>();
  const placed = threads.filter(thread => !isWholePageComment(thread));
  if (!placed.length) return orderCommentThreads(threads, 'page');

  // Pre-collect page-text rows and named-field text rows once so locateTextComments walks each container at most once.
  const textRows: SpaceCommentRow[] = [];
  const fieldTextRows = new Map<string, SpaceCommentRow[]>();
  for (const thread of placed) {
    const p = thread.root.passage;
    if (!p || !p.quote.trim()) continue;
    const row = {
      id: thread.root.recordKey,
      quote: p.quote,
      prefix: p.prefix,
      suffix: p.suffix,
    } as SpaceCommentRow;
    if (!p.field) {
      textRows.push(row);
    } else if (!changedIds?.has(thread.root.recordKey)) {
      const list = fieldTextRows.get(p.field);
      if (list) list.push(row);
      else fieldTextRows.set(p.field, [row]);
    }
  }

  for (let rootIndex = 0; rootIndex < roots.length; rootIndex += 1) {
    const root = roots[rootIndex]!;

    // 1. Page text comments (no named field)
    if (textRows.length) {
      const remaining = textRows.filter(row => !places.has(row.id));
      if (remaining.length) {
        const { found } = locateTextComments(root, remaining);
        for (const [id, range] of found) {
          if (places.has(id) || insideCommentChrome(range.startContainer)) continue;
          const box = rectOf(range);
          places.set(id, {
            rootIndex,
            node: range.startContainer,
            offset: range.startOffset,
            hasRect: box.hasRect,
            top: box.top,
            left: box.left,
            rowRank: 0,
            colRank: 0,
            subY: null,
            subX: null,
            subTime: null,
            textPlace: true,
          });
        }
      }
    }

    // 2. Pre-index DOM anchors, passage marks, passage fields, pins and media players once per root.
    const anchorEls = new Map<string, HTMLElement>();
    for (const el of root.querySelectorAll<HTMLElement>(`[${COMMENT_ANCHOR_ATTR}]`)) {
      if (insideCommentChrome(el)) continue;
      const key = el.getAttribute(COMMENT_ANCHOR_ATTR);
      if (key && !anchorEls.has(key)) anchorEls.set(key, el);
    }
    const passageMarks = new Map<string, HTMLElement>();
    for (const el of root.querySelectorAll<HTMLElement>('.nui-passage-mark[data-passage]')) {
      if (insideCommentChrome(el)) continue;
      const key = el.dataset.passage;
      if (key && !passageMarks.has(key)) passageMarks.set(key, el);
    }
    const passageFields = new Map<string, HTMLElement>();
    for (const el of root.querySelectorAll<HTMLElement>('[data-passage-field]')) {
      if (insideCommentChrome(el)) continue;
      const key = el.dataset.passageField;
      if (key && !passageFields.has(key)) passageFields.set(key, el);
    }
    // 2a-pre. Locate named-field passages directly in rendered text inside `[data-passage-field]` so a named-field
    // comment and a page-text comment on the exact same words resolve to the identical DOM Range and visual rect.
    for (const [fieldKey, rows] of fieldTextRows) {
      const fieldEl = passageFields.get(fieldKey);
      if (!fieldEl) continue;
      const remaining = rows.filter(row => !places.has(row.id));
      if (!remaining.length) continue;
      const { found } = locateTextComments(fieldEl, remaining);
      for (const [id, range] of found) {
        if (places.has(id) || insideCommentChrome(range.startContainer)) continue;
        const box = rectOf(range);
        places.set(id, {
          rootIndex,
          node: range.startContainer,
          offset: range.startOffset,
          hasRect: box.hasRect,
          top: box.top,
          left: box.left,
          rowRank: 0,
          colRank: 0,
          subY: null,
          subX: null,
          subTime: null,
          textPlace: true,
        });
      }
    }
    const pinEls = new Map<string, HTMLElement>();
    for (const el of root.querySelectorAll<HTMLElement>('.nui-comment-pin[data-pin]:not([data-draft])')) {
      if (insideCommentChrome(el)) continue;
      const key = el.dataset.pin;
      if (key && !pinEls.has(key)) pinEls.set(key, el);
    }
    const mediaEl = [...root.querySelectorAll<HTMLElement>('[data-comment-time-player], video, audio')]
      .find(el => !insideCommentChrome(el)) ?? null;
    const rootSurface = measureCommentSurface(root);

    for (const thread of placed) {
      const id = thread.root.recordKey;
      if (places.has(id)) continue;

      // 2a. Named-field passage mark or field element (changed/gone passages stay unlocated so they sort last).
      if (thread.root.passage?.field) {
        if (changedIds?.has(id)) continue;
        const markEl = passageMarks.get(id) ?? null;
        if (markEl) {
          const box = rectOf(markEl);
          places.set(id, {
            rootIndex, node: markEl, offset: 0, hasRect: box.hasRect, top: box.top, left: box.left,
            rowRank: 0, colRank: 0, subY: null, subX: null, subTime: null, textPlace: true,
          });
          continue;
        }
        const fieldEl = passageFields.get(thread.root.passage.field) ?? null;
        if (fieldEl) {
          const box = rectOf(fieldEl);
          places.set(id, {
            rootIndex, node: fieldEl, offset: 0, hasRect: box.hasRect, top: box.top, left: box.left,
            rowRank: 0, colRank: 0, subY: null, subX: null, subTime: null, fieldFallback: true,
          });
          continue;
        }
      }

      // 2b. Anchored items / sections / slides (`[data-comment-anchor]`)
      if (thread.root.anchorIds.length > 0) {
        let bestEl: HTMLElement | null = null;
        for (const key of thread.root.anchorIds) {
          const el = anchorEls.get(key);
          if (!el) continue;
          if (!bestEl || (el.compareDocumentPosition(bestEl) & 4)) bestEl = el;
        }
        if (bestEl) {
          const pin = pinEls.get(id) ?? null;
          const target = pin ?? bestEl;
          const box = rectOf(target);
          const hasPinCoords = thread.root.y != null;
          const top = !pin && hasPinCoords && box.hasRect ? box.top + thread.root.y! * box.height : box.top;
          const left = !pin && hasPinCoords && box.hasRect ? box.left + (thread.root.x ?? 0) * box.width : box.left;
          places.set(id, {
            rootIndex,
            node: bestEl,
            offset: 0,
            hasRect: box.hasRect,
            top,
            left,
            rowRank: 0,
            colRank: 0,
            subY: thread.root.y ?? null,
            subX: thread.root.x ?? null,
            subTime: thread.root.time ?? null,
          });
          continue;
        }
      }

      // 2c. Rendered pin element (even when anchored without a separate `[data-comment-anchor]` wrapper)
      // or page-level unanchored pin / box coordinates.
      const renderedPin = pinEls.get(id) ?? null;
      if (renderedPin) {
        const box = rectOf(renderedPin);
        places.set(id, {
          rootIndex,
          node: renderedPin.parentElement ?? renderedPin,
          offset: 0,
          hasRect: box.hasRect,
          top: box.top,
          left: box.left,
          rowRank: 0,
          colRank: 0,
          subY: thread.root.y ?? null,
          subX: thread.root.x ?? null,
          subTime: null,
        });
        continue;
      }

      if (thread.root.anchorIds.length === 0 && thread.root.x != null && thread.root.y != null
        && (rootSurface.height > 0 || rootSurface.width > 0)) {
        const top = rootSurface.originTop - rootSurface.scrollTop + thread.root.y * rootSurface.height;
        const left = rootSurface.originLeft - rootSurface.scrollLeft + thread.root.x * rootSurface.width;
        places.set(id, {
          rootIndex,
          node: root,
          offset: 0,
          hasRect: true,
          top,
          left,
          rowRank: 0,
          colRank: 0,
          subY: thread.root.y,
          subX: thread.root.x,
          subTime: null,
        });
        continue;
      }

      // 2d. Page-level time comment (unanchored)
      if (thread.root.anchorIds.length === 0 && thread.root.time != null && mediaEl) {
        const box = rectOf(mediaEl);
        places.set(id, {
          rootIndex,
          node: mediaEl,
          offset: 0,
          hasRect: box.hasRect,
          top: box.top,
          left: box.left,
          rowRank: 0,
          colRank: 0,
          subY: null,
          subX: null,
          subTime: thread.root.time,
        });
      }
    }
  }

  assignVisualRanks(places);
  for (const id of places.keys()) options?.located?.add(id);

  return [...threads].sort((a, b) => {
    const aWhole = isWholePageComment(a);
    const bWhole = isWholePageComment(b);
    if (aWhole !== bWhole) return aWhole ? -1 : 1;
    if (aWhole && bWhole) return compareThreadPagePlace(a, b);
    const pa = places.get(a.root.recordKey);
    const pb = places.get(b.root.recordKey);
    if (pa && pb) {
      const diff = comparePlaces(pa, pb);
      if (diff !== 0) return diff;
      if (pa.fieldFallback && pb.fieldFallback) return fallbackCompare(a, b);
      return compareThreadPagePlace(a, b);
    }
    if (pa !== pb) {
      // Threads located on the active page appear before orphaned/changed/off-page threads.
      return pa ? -1 : 1;
    }
    return fallbackCompare(a, b);
  });
}

function orderSignature(threads: readonly CommentThread[]): string {
  return threads.map(thread => thread.root.recordKey).join('\u0000');
}

const domOrderListeners = new Set<() => void>();

/** Notifies subscribed panes (e.g. `useReviewRunPane`) after `CommentThreadList` commits a DOM-driven reorder. */
export function notifyPageDomOrderChange(): void {
  for (const listener of [...domOrderListeners]) listener();
}

/** Subscribes to DOM-driven comment list reorders so published review-run keys stay in sync with rendered cards. */
export function subscribePageDomOrderChange(listener: () => void): () => void {
  domOrderListeners.add(listener);
  return () => { domOrderListeners.delete(listener); };
}

/**
 * React hook used by `CommentThreadList` and `PassageCommentPane`: orders threads by their live place in the page
 * when `order === 'page'` on a single page (`!wholeSpace`), and re-checks when the Space page DOM mutates (including
 * text updates and late-mounted shadow page roots).
 */
export function usePageOrderedThreads(
  threads: readonly CommentThread[],
  order: CommentOrder,
  wholeSpace: boolean,
  options?: PageDomOrderOptions,
): CommentThread[] {
  const pageRoot = useCommentPageRoot();
  const useDom = order === 'page' && !wholeSpace && typeof document !== 'undefined';
  const [domVersion, setDomVersion] = useState(0);
  const fallbackCompare = options?.fallbackCompare;
  const changedIds = options?.changedIds;

  const { ordered, located } = useMemo(() => {
    const located = new Set<string>();
    if (!useDom) {
      return { located, ordered: order === 'page' && fallbackCompare
        ? orderThreadsByPageDom(threads, [], { fallbackCompare, changedIds }) : orderCommentThreads(threads, order) };
    }
    const roots = activeCommentPageRoots(document, pageRoot?.element ?? null);
    return { located, ordered: orderThreadsByPageDom(threads, roots, { fallbackCompare, changedIds, located }) };
    // domVersion triggers re-measurement when the Space DOM changes after async render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, order, useDom, pageRoot?.element, domVersion, fallbackCompare, changedIds]);

  // A list drawn away from this page (a conversation's comments) reads in the order seen here (SPC-4840).
  useEffect(() => {
    rememberPagePlaces(ordered.map(thread => thread.root.recordKey).filter(id => located.has(id)));
  }, [ordered, located]);

  const latest = useRef({
    threads,
    sig: orderSignature(ordered),
    preferred: pageRoot?.element ?? null,
    options: fallbackCompare || changedIds ? { fallbackCompare, changedIds } : undefined,
  });
  latest.current = {
    threads,
    sig: orderSignature(ordered),
    preferred: pageRoot?.element ?? null,
    options: fallbackCompare || changedIds ? { fallbackCompare, changedIds } : undefined,
  };

  useEffect(() => {
    const view = typeof document !== 'undefined' ? document.defaultView : null;
    const MutationObs = view?.MutationObserver ?? (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined);
    if (!useDom || !MutationObs) return undefined;
    let frame = 0;
    const raf = view?.requestAnimationFrame?.bind(view) ?? (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
    const caf = view?.cancelAnimationFrame?.bind(view) ?? (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null);
    const observed = new Set<Node>();
    const observeOptions: MutationObserverInit = {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [COMMENT_ANCHOR_ATTR, 'data-passage', 'data-passage-field', 'data-pin', 'hidden', 'style', 'inert'],
    };
    const hostOptions: MutationObserverInit = {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'style', 'inert'],
    };
    const syncObservers = (observer: MutationObserver, liveRoots: readonly HTMLElement[]) => {
      const desired = new Set<Node>(liveRoots);
      const shadowRoots = latest.current.preferred ? [] : openPageShadowRoots(document);
      if (!latest.current.preferred) {
        if (document.body) desired.add(document.body);
        for (const shadow of shadowRoots) desired.add(shadow);
      }
      let changed = desired.size !== observed.size;
      if (!changed) {
        for (const node of desired) {
          if (!observed.has(node)) { changed = true; break; }
        }
      }
      if (!changed) return;
      observer.disconnect();
      observed.clear();
      const rootSet = new Set<Node>(liveRoots);
      for (const root of liveRoots) {
        observer.observe(root, observeOptions);
        observed.add(root);
      }
      if (!latest.current.preferred) {
        if (document.body && !rootSet.has(document.body)) {
          observer.observe(document.body, hostOptions);
          observed.add(document.body);
        }
        for (const shadow of shadowRoots) {
          if (!observed.has(shadow)) {
            observer.observe(shadow, hostOptions);
            observed.add(shadow);
          }
        }
      }
    };
    const check = () => {
      frame = 0;
      const now = latest.current;
      const liveRoots = activeCommentPageRoots(document, now.preferred);
      syncObservers(observer, liveRoots);
      const next = orderThreadsByPageDom(now.threads, liveRoots, now.options);
      if (orderSignature(next) !== now.sig) setDomVersion(v => v + 1);
    };
    const schedule = (records?: MutationRecord[]) => {
      if (records && records.every(record => insideCommentChrome(record.target))) return;
      if (frame) return;
      frame = raf ? raf(check) : (setTimeout(check, 0) as unknown as number);
    };
    const observer = new MutationObs(schedule);
    check();
    return () => {
      observer.disconnect();
      observed.clear();
      if (frame) {
        if (caf) caf(frame);
        else clearTimeout(frame);
      }
    };
  }, [useDom, pageRoot?.element]);

  return ordered;
}
