/** How far a finger travels sideways on a phone's record page before the swipe moves to the next or previous record. */
export const READER_SWIPE_PX = 64;
/** A swipe that starts this close to the left edge is the system's Back, never Previous. */
export const READER_EDGE_PX = 24;

export type ReaderSwipe = 'next' | 'prev';

/**
 * The record a sideways swipe on a phone's record page goes to: right to left the next one, left to right the previous
 * one. A short or mostly vertical move (a scroll) is none, and so is a swipe from the left edge (Back).
 */
export function readerSwipe(start: { x: number; y: number }, end: { x: number; y: number }): ReaderSwipe | null {
  if (start.x <= READER_EDGE_PX) return null;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dx) < READER_SWIPE_PX || Math.abs(dx) < 2 * Math.abs(dy)) return null;
  return dx < 0 ? 'next' : 'prev';
}

const OWN_DRAGS = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="slider"], [data-nui-no-swipe]';

/**
 * Whether a touch that began on `target` belongs to the content under it: a field, a slider, or something that
 * scrolls sideways (a wide table). Such a swipe never changes the record. Stops at `root` (the reader's body).
 */
export function swipeOwnedByContent(target: EventTarget | null, root: Element): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== root) {
    if (node.matches(OWN_DRAGS)) return true;
    const view = node.ownerDocument.defaultView;
    const overflow = view?.getComputedStyle(node).overflowX;
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollWidth > node.clientWidth) return true;
    const parent: Node | null = node.parentNode;
    node = parent instanceof Element ? parent : parent && 'host' in parent ? (parent as ShadowRoot).host : null;
  }
  return false;
}
