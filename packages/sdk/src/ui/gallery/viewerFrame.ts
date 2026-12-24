/**
 * Keeps the image viewer inside the Portal's central workspace (`[data-notis-view-viewport]`), leaving the top bar,
 * left sidebar and open right side panel (Chat or Comments — docked, overlapping, or tablet slide-over) visible and
 * interactive. On phones (< 576 px) the viewer uses the full screen and lifts its shadow-root host pane above the
 * shell chrome so TopBar, PhonePanel and PhoneBotTabBar never cover its controls. Outside the Portal shell (standalone
 * Spaces, published Sites, presentation windows, tests) and on iPhone Duo (which manages pane edges via duoDisplay.ts),
 * no inline bounds are applied and CSS `inset: 0` applies unchanged.
 */

import { useState, type CSSProperties, type RefObject } from 'react';
import { fixedFrame } from '../overlay/floating';
import { isPhoneViewport } from '../overlay/phone';
import { useIsoLayoutEffect } from '../util';

/** Minimum width for placing a light-DOM / side-panel viewer beside an open right side panel. */
export const MIN_CENTRAL_VIEWER_WIDTH_PX = 320;

/** Attribute set on `<html>` while a shadow-root viewer is open on a phone so its host pane lifts above shell bars. */
export const VIEWER_PHONE_OPEN_ATTRIBUTE = 'data-notis-phone-viewer-open';

const TRANSITION_TRACK_CAP_MS = 600;
const PANEL_ATTRS = [
  'inert',
  'aria-hidden',
  'class',
  'style',
  'data-tablet-slideover',
  'data-phone-panel-frame',
  'data-phone-panel-dismissed',
  'data-full-screen-thread',
];

type PhoneViewerHost = 'viewport' | 'panel';

const phoneViewersByDoc = new WeakMap<Document, Map<HTMLElement, PhoneViewerHost>>();

function syncPhoneViewerAttr(doc: Document, panel: HTMLElement, host: PhoneViewerHost | null): void {
  let map = phoneViewersByDoc.get(doc);
  if (host) {
    if (!map) {
      map = new Map();
      phoneViewersByDoc.set(doc, map);
    }
    map.set(panel, host);
  } else {
    map?.delete(panel);
  }
  const latest = map && map.size > 0 ? Array.from(map.values()).at(-1) ?? null : null;
  if (latest) doc.documentElement.setAttribute(VIEWER_PHONE_OPEN_ATTRIBUTE, latest);
  else doc.documentElement.removeAttribute(VIEWER_PHONE_OPEN_ATTRIBUTE);
}

function isSidePanelBlockingRight(panel: HTMLElement): boolean {
  if ((panel as HTMLElement & { inert?: boolean }).inert || panel.hasAttribute('inert')) return false;
  if (panel.getAttribute('aria-hidden') === 'true') return false;
  if (panel.hasAttribute('data-phone-panel-dismissed')) return false;
  if (panel.hasAttribute('data-phone-panel-frame')) return false;
  if (panel.hasAttribute('data-full-screen-thread')) return false;
  return true;
}

function isDescendantAcrossShadow(node: Node, ancestor: Element): boolean {
  const view = ancestor.ownerDocument.defaultView;
  let current: Node | null = node;
  while (current) {
    if (current === ancestor) return true;
    if (current.parentNode) {
      current = current.parentNode;
    } else if (view && typeof view.ShadowRoot !== 'undefined' && current instanceof view.ShadowRoot) {
      current = current.host;
    } else if (typeof ShadowRoot !== 'undefined' && current instanceof ShadowRoot) {
      current = current.host;
    } else {
      break;
    }
  }
  return false;
}

function findPortalShell(doc: Document): { viewport: HTMLElement | null; sidePanel: HTMLElement | null } {
  const viewport = doc.querySelector<HTMLElement>('[data-notis-view-viewport]');
  const sidePanel = viewport?.parentElement?.querySelector<HTMLElement>(':scope > [data-notis-chat-panel]')
    ?? doc.querySelector<HTMLElement>('[data-notis-chat-panel]');
  return { viewport, sidePanel };
}

/**
 * Computes fixed-position bounds keeping `panel` inside the Portal's visible central space, or `null` when the viewer
 * should use its default full-viewport CSS (`inset: 0`).
 */
export function computeViewerFrameStyle(panel: HTMLElement): CSSProperties | null {
  const doc = panel.ownerDocument;
  const view = doc.defaultView;
  if (!view) return null;
  if (doc.documentElement.hasAttribute('data-duo-posture')) return null;
  if (isPhoneViewport(view)) return null;

  const { viewport, sidePanel } = findPortalShell(doc);
  if (!viewport) return null;
  const frame = viewport.getBoundingClientRect();
  if (frame.width <= 0 || frame.height <= 0) return null;

  let right = frame.right;
  if (sidePanel && isSidePanelBlockingRight(sidePanel)) {
    const panelRect = sidePanel.getBoundingClientRect();
    if (panelRect.width > 0 && panelRect.height > 0 && panelRect.left > frame.left) {
      const besideRight = Math.min(frame.right, panelRect.left);
      const besideWidth = besideRight - frame.left;
      const insideViewport = isDescendantAcrossShadow(panel, viewport);
      if (besideWidth >= MIN_CENTRAL_VIEWER_WIDTH_PX || insideViewport) {
        right = besideRight;
      } else {
        right = Math.max(frame.right, panelRect.right);
      }
    }
  }

  const box = fixedFrame(panel);
  const boxWidth = box.held ? box.width : (doc.documentElement.clientWidth || box.width);
  const boxHeight = box.held ? box.height : (doc.documentElement.clientHeight || box.height);
  const top = Math.round(frame.top - box.y);
  const left = Math.round(frame.left - box.x);
  const rightInset = Math.round(box.x + boxWidth - right);
  const bottomInset = Math.round(box.y + boxHeight - frame.bottom);
  const style: CSSProperties = {
    top,
    left,
    right: rightInset,
    bottom: bottomInset,
  };
  const radius = view.getComputedStyle(viewport).borderTopLeftRadius;
  if (radius && radius !== '0px') style.borderTopLeftRadius = radius;
  return style;
}

function resolvePhoneHost(panel: HTMLElement): PhoneViewerHost | null {
  const doc = panel.ownerDocument;
  const view = doc.defaultView;
  if (!view || doc.documentElement.hasAttribute('data-duo-posture') || !isPhoneViewport(view)) return null;
  const { viewport, sidePanel } = findPortalShell(doc);
  if (viewport && isDescendantAcrossShadow(panel, viewport)) return 'viewport';
  if (sidePanel && isDescendantAcrossShadow(panel, sidePanel)) return 'panel';
  return null;
}

function sameStyle(a: CSSProperties | null, b: CSSProperties | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.top === b.top
    && a.left === b.left
    && a.right === b.right
    && a.bottom === b.bottom
    && a.borderTopLeftRadius === b.borderTopLeftRadius;
}

/** Tracks the Portal's central workspace bounds and phone host elevation for an open `ImageViewer`. */
export function useViewerFrame(panelRef: RefObject<HTMLElement | null>): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties | null>(null);

  useIsoLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;
    const doc = panel.ownerDocument;
    const view = doc.defaultView;
    if (!view) return undefined;

    let rafId: number | null = null;
    let trackUntil = 0;

    const update = () => {
      syncPhoneViewerAttr(doc, panel, resolvePhoneHost(panel));
      const next = computeViewerFrameStyle(panel);
      setStyle((current) => (sameStyle(current, next) ? current : next));
    };

    const stopTransitionTrack = () => {
      if (rafId !== null) {
        view.cancelAnimationFrame(rafId);
        rafId = null;
      }
      trackUntil = 0;
    };

    const stepTransitionTrack = (now: number) => {
      rafId = null;
      update();
      if (now < trackUntil) {
        rafId = view.requestAnimationFrame(stepTransitionTrack);
      }
    };

    const startTransitionTrack = () => {
      const now = view.performance?.now?.() ?? Date.now();
      trackUntil = now + TRANSITION_TRACK_CAP_MS;
      if (rafId === null && typeof view.requestAnimationFrame === 'function') {
        rafId = view.requestAnimationFrame(stepTransitionTrack);
      }
    };

    const ResizeObserverOf = (view as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    const MutationObserverOf = (view as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver;
    const resizeObserver = ResizeObserverOf ? new ResizeObserverOf(update) : null;
    const panelAttrObserver = MutationObserverOf ? new MutationObserverOf(update) : null;
    const rootAttrObserver = MutationObserverOf ? new MutationObserverOf(update) : null;

    let observedSidePanel: HTMLElement | null = null;

    const bindShellObservers = () => {
      resizeObserver?.disconnect();
      panelAttrObserver?.disconnect();
      if (observedSidePanel) {
        observedSidePanel.removeEventListener('transitionrun', startTransitionTrack);
        observedSidePanel.removeEventListener('transitionend', update);
        observedSidePanel.removeEventListener('transitioncancel', update);
        observedSidePanel = null;
      }
      const { viewport, sidePanel } = findPortalShell(doc);
      if (viewport) {
        resizeObserver?.observe(viewport);
        if (viewport.parentElement) resizeObserver?.observe(viewport.parentElement);
      }
      if (sidePanel) {
        observedSidePanel = sidePanel;
        resizeObserver?.observe(sidePanel);
        panelAttrObserver?.observe(sidePanel, { attributes: true, attributeFilter: PANEL_ATTRS });
        sidePanel.addEventListener('transitionrun', startTransitionTrack);
        sidePanel.addEventListener('transitionend', update);
        sidePanel.addEventListener('transitioncancel', update);
      }
    };

    bindShellObservers();
    update();

    const { viewport } = findPortalShell(doc);
    const rowObserver = viewport?.parentElement && MutationObserverOf
      ? new MutationObserverOf(() => { bindShellObservers(); update(); })
      : null;
    if (rowObserver && viewport?.parentElement) {
      rowObserver.observe(viewport.parentElement, { childList: true });
    }
    rootAttrObserver?.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-duo-posture'] });

    view.addEventListener('resize', update);
    view.visualViewport?.addEventListener('resize', update);

    return () => {
      stopTransitionTrack();
      resizeObserver?.disconnect();
      panelAttrObserver?.disconnect();
      rowObserver?.disconnect();
      rootAttrObserver?.disconnect();
      if (observedSidePanel) {
        observedSidePanel.removeEventListener('transitionrun', startTransitionTrack);
        observedSidePanel.removeEventListener('transitionend', update);
        observedSidePanel.removeEventListener('transitioncancel', update);
      }
      view.removeEventListener('resize', update);
      view.visualViewport?.removeEventListener('resize', update);
      syncPhoneViewerAttr(doc, panel, null);
    };
  }, [panelRef]);

  return style ?? undefined;
}
