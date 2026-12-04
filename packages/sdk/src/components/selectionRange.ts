// Node and NodeFilter constants, without their globals (absent from some test and frame realms).
const TEXT_NODE = 3;
const SHOW_TEXT = 0x4;
// Text nobody reads as selected words: code, styles and the selection bar's own labels.
const UNREAD = 'script,style,noscript,template,[data-notis-selection-ui]';

function isText(node: Node): node is Text {
  return node.nodeType === TEXT_NODE;
}

function blankBefore(text: string, end: number): number {
  let index = end;
  while (index > 0 && /\s/.test(text[index - 1]!)) index -= 1;
  return index;
}

function blankAfter(text: string, start: number): number {
  let index = start;
  while (index < text.length && /\s/.test(text[index]!)) index += 1;
  return index;
}

/**
 * A copy of `range` reduced to its selected words. Selecting a whole sentence or paragraph by clicking ends the
 * browser's range at the start of the next block (Chrome, Safari) or starts it before the block (Firefox), which may
 * lie outside the surface or be the selection bar itself: the words are the same, so the surface reads them and its
 * bar stays. Returns `range` itself when both its ends already sit on selected words.
 */
export function trimRange(range: Range): Range {
  const { startContainer, startOffset, endContainer, endOffset, commonAncestorContainer } = range;
  const startsOnWords = isText(startContainer) && startContainer.data.slice(startOffset,
    startContainer === endContainer ? endOffset : undefined).trim();
  const endsOnWords = isText(endContainer) && endContainer.data.slice(
    endContainer === startContainer ? startOffset : 0, endOffset).trim();
  if ((startsOnWords && endsOnWords) || isText(commonAncestorContainer)) return range;
  const document = commonAncestorContainer.ownerDocument;
  if (!document) return range;
  const walker = document.createTreeWalker(commonAncestorContainer, SHOW_TEXT);
  // Start at the range's start, not at the top of a container that may hold the whole page.
  let node: Node | null = null;
  const child = isText(startContainer) ? startContainer : startContainer.childNodes[startOffset];
  if (child && isText(child)) node = child;
  else {
    walker.currentNode = child ?? commonAncestorContainer;
    node = walker.nextNode();
  }
  let first: { node: Text; offset: number } | null = null;
  let last: { node: Text; offset: number } | null = null;
  for (; node; walker.currentNode = node, node = walker.nextNode()) {
    if (range.comparePoint(node, 0) > 0) break;
    if (!isText(node) || !range.intersectsNode(node) || node.parentElement?.closest(UNREAD)) continue;
    const from = node === startContainer ? startOffset : 0;
    const to = node === endContainer ? endOffset : node.data.length;
    const words = node.data.slice(from, to);
    if (!words.trim()) continue;
    if (!first) first = { node, offset: blankAfter(node.data, from) };
    last = { node, offset: blankBefore(node.data, to) };
    if (node === endContainer) break;
  }
  if (!first || !last) return range;
  const trimmed = range.cloneRange();
  if (!startsOnWords) trimmed.setStart(first.node, first.offset);
  if (!endsOnWords) trimmed.setEnd(last.node, last.offset);
  return trimmed;
}

type ShadowSelectionHost = ShadowRoot & { getSelection?: () => Selection | null };
type ComposedRangeSelection = Selection & {
  getComposedRanges?: (optionsOrRoot?: { shadowRoots?: ShadowRoot[] } | ShadowRoot, ...moreRoots: ShadowRoot[]) => StaticRange[];
};

function isShadowRootNode(node: Node | null | undefined): node is ShadowRoot {
  return Boolean(node && node.nodeType === 11 && 'host' in node && (node as ShadowRoot).host != null);
}

/** Collects every ShadowRoot ancestor of `node`, innermost first (empty in light DOM). */
export function shadowRootsOf(node: Node): ShadowRoot[] {
  const roots: ShadowRoot[] = [];
  let root = node.getRootNode?.();
  while (isShadowRootNode(root)) {
    roots.push(root);
    root = root.host.getRootNode?.();
  }
  return roots;
}

function composedRangesFrom(selection: ComposedRangeSelection, shadowRoots: ShadowRoot[], doc: Document): Range[] {
  if (typeof selection.getComposedRanges !== 'function') return [];
  let statics: StaticRange[] = [];
  try {
    statics = selection.getComposedRanges({ shadowRoots });
  } catch {
    // Safari 17 shipped an earlier positional signature: getComposedRanges(shadowRoot, ...).
    try { statics = selection.getComposedRanges(...shadowRoots); } catch { return []; }
  }
  const ranges: Range[] = [];
  for (const sr of statics) {
    if (!sr || !sr.startContainer || !sr.endContainer || sr.collapsed) continue;
    // Range.prototype.setEnd silently collapses cross-root boundaries instead of throwing; skip them explicitly.
    if (sr.startContainer.getRootNode?.() !== sr.endContainer.getRootNode?.()) continue;
    try {
      const range = doc.createRange();
      range.setStart(sr.startContainer, sr.startOffset);
      range.setEnd(sr.endContainer, sr.endOffset);
      if (!range.collapsed) ranges.push(range);
    } catch {
      // Static ranges with invalid offsets cannot form a single live Range.
    }
  }
  return ranges;
}

/**
 * Reads the live selection ranges in `node`'s tree, working across both Chromium (`ShadowRoot.getSelection`)
 * and WebKit/Safari/iPadOS (`Selection.getComposedRanges({ shadowRoots })`, which Safari uses because
 * `ShadowRoot.prototype.getSelection` does not exist in WebKit).
 */
export function getSelectionRangesIn(node: Node): { selection: Selection; ranges: Range[] } | null {
  const doc = node.nodeType === 9 ? (node as Document) : node.ownerDocument;
  if (!doc) return null;
  const shadowRoots = shadowRootsOf(node);
  if (shadowRoots.length > 0) {
    const own = (shadowRoots[0] as ShadowSelectionHost).getSelection?.() ?? null;
    if (own && own.rangeCount > 0) {
      const ranges = Array.from({ length: own.rangeCount }, (_, i) => own.getRangeAt(i));
      return { selection: own, ranges };
    }
    const winSel = doc.defaultView?.getSelection?.() as ComposedRangeSelection | null | undefined;
    if (!winSel) return null;
    const composed = composedRangesFrom(winSel, shadowRoots, doc);
    if (composed.length > 0) return { selection: winSel, ranges: composed };
    if (winSel.rangeCount > 0) {
      return { selection: winSel, ranges: Array.from({ length: winSel.rangeCount }, (_, i) => winSel.getRangeAt(i)) };
    }
    return null;
  }
  const winSel = doc.defaultView?.getSelection?.() ?? null;
  if (!winSel || winSel.rangeCount === 0) return null;
  return { selection: winSel, ranges: Array.from({ length: winSel.rangeCount }, (_, i) => winSel.getRangeAt(i)) };
}

/** Reads the primary live Range in `node`'s tree (including Shadow DOM on Safari/iPadOS). */
export function getSelectionRangeIn(node: Node): { selection: Selection; range: Range } | null {
  const hit = getSelectionRangesIn(node);
  return hit && hit.ranges.length > 0 ? { selection: hit.selection, range: hit.ranges[0]! } : null;
}

/** True when a non-collapsed selection currently exists in `node`'s tree. */
export function hasSelectionIn(node: Node | null | undefined): boolean {
  if (!node) return false;
  const hit = getSelectionRangeIn(node);
  return Boolean(hit && !hit.range.collapsed);
}

/** Clears both ShadowRoot (Chromium) and Window (WebKit/light DOM) selections for `node`. */
export function clearSelectionInTree(node: Node | null | undefined): void {
  if (!node) return;
  const shadowRoots = shadowRootsOf(node);
  if (shadowRoots.length > 0) {
    (shadowRoots[0] as ShadowSelectionHost).getSelection?.()?.removeAllRanges();
  }
  const doc = node.nodeType === 9 ? (node as Document) : node.ownerDocument;
  doc?.defaultView?.getSelection?.()?.removeAllRanges();
}
