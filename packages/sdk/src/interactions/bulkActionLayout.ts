import { isInteractionElementVisible } from './visibility';

/** The host owns launcher positioning; a selection bar only reports its own layout. */
export const BULK_ACTION_LAYOUT_EVENT = 'notis:bulk-actions-layout';
export interface BulkActionLayoutDetail {
  bar: HTMLElement;
  active: boolean;
}

/** Report through the owning document, including across Shadow DOM and on unmount. */
export function observeBulkActionLayout(bar: HTMLElement, isAvailable?: () => boolean): () => void {
  const report = (active: boolean) => {
    const owner = bar.ownerDocument;
    const LayoutEvent = owner.defaultView?.CustomEvent;
    if (LayoutEvent) owner.dispatchEvent(new LayoutEvent<BulkActionLayoutDetail>(BULK_ACTION_LAYOUT_EVENT, {
      detail: { bar, active },
    }));
  };
  const update = () => report(isAvailable?.() !== false && isInteractionElementVisible(bar));
  update();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
  observer?.observe(bar);
  const VisibilityObserver = bar.ownerDocument.defaultView?.MutationObserver;
  const visibilityObserver = VisibilityObserver ? new VisibilityObserver(update) : null;
  let element: Element | null = bar;
  while (element) {
    visibilityObserver?.observe(element, { attributes: true, attributeFilter:
      element === bar.ownerDocument.documentElement ? ['hidden', 'inert', 'aria-hidden', 'class']
        : ['hidden', 'inert', 'aria-hidden', 'style', 'class'] });
    const root: Node = element.getRootNode();
    element = element.parentElement ?? ('host' in root ? (root as ShadowRoot).host : null);
  }
  return () => {
    observer?.disconnect();
    visibilityObserver?.disconnect();
    report(false);
  };
}
