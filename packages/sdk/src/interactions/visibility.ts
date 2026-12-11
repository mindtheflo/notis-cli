/** Visibility across light and Shadow DOM, without relying on layout (virtual rows may have no rect). */
export function isInteractionElementVisible(element: HTMLElement | null): boolean {
  if (!element?.isConnected) return false;
  const chain: Element[] = [];
  let current: Element | null = element;
  while (current) {
    if (current.hasAttribute('hidden') || current.hasAttribute('inert') || current.getAttribute('aria-hidden') === 'true') return false;
    chain.push(current);
    const root: Node = current.getRootNode();
    current = current.parentElement ?? ('host' in root ? (root as ShadowRoot).host : null);
  }
  for (let i = 0; i < chain.length; i += 1) {
    const node = chain[i]!;
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (style?.display === 'none' || style?.visibility === 'hidden') return false;
  }
  return true;
}
