/**
 * Phone presentation of Menu and Popover (LAY-048): under 576px a short menu opens as an iOS context-menu card over a
 * light veil, a long menu, a menu holding a text field and a popover as a sheet at the bottom of the screen over a
 * scrim. Desktop never takes any of it: the phone panels carry `data-nui-phone`, and every phone rule is scoped to it.
 */

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { eventWithin, useIsoLayoutEffect, useLatest } from '../util';
import { fixedFrame } from './floating';
import type { Align, Side } from './position';

/** The phone width, the Portal's phone breakpoint (under 576px). */
export const PHONE_MEDIA_QUERY = '(max-width: 575.98px)';
/** A menu with more items than this (disabled ones included: they take a row too) opens as a sheet on a phone. */
export const PHONE_MENU_MAX_ITEMS = 7;

/** How a panel shows on a phone: a context-menu card, a bottom sheet, or null for the desktop placement. */
export type PhonePresentation = 'menu' | 'sheet' | null;

/** True when the viewport is phone width. */
export function isPhoneViewport(view: Pick<Window, 'matchMedia'> | null | undefined
  = typeof window === 'undefined' ? undefined : window): boolean {
  try {
    return view?.matchMedia?.(PHONE_MEDIA_QUERY)?.matches === true;
  } catch {
    return false;
  }
}

/**
 * A menu on a phone: a card while it is short (at most seven items, no text field), else a sheet. A submenu is always
 * a sheet, so it never flies off the side of the screen.
 */
export function menuPresentation(phone: boolean, { items, hasField = false, sub = false }: {
  items: number; hasField?: boolean; sub?: boolean;
}): PhonePresentation {
  if (!phone) return null;
  if (sub || hasField || items > PHONE_MENU_MAX_ITEMS) return 'sheet';
  return 'menu';
}

/** A popover on a phone: a sheet unless the caller keeps it anchored. */
export function popoverPresentation(phone: boolean, mode: 'sheet' | 'anchored' = 'sheet'): PhonePresentation {
  return phone && mode === 'sheet' ? 'sheet' : null;
}

/** Where a phone card zooms out from: the side and edge of its trigger. */
export function zoomOrigin(side: Side, align: Align): string {
  const along = align === 'start' ? 'left' : align === 'end' ? 'right' : 'center';
  const vertical = align === 'start' ? 'top' : align === 'end' ? 'bottom' : 'center';
  switch (side) {
    case 'top': return `${along} bottom`;
    case 'left': return `right ${vertical}`;
    case 'right': return `left ${vertical}`;
    default: return `${along} top`;
  }
}

/** The inline style of a phone panel: none of the desktop top/left for a sheet, the zoom origin for a card. */
export function phonePanelStyle(presentation: PhonePresentation, floating: CSSProperties, side: Side, align: Align): CSSProperties {
  if (presentation === 'sheet') return {};
  if (presentation === 'menu') return { ...floating, transformOrigin: zoomOrigin(side, align) };
  return floating;
}

/**
 * Phone or not, read when the overlay opens and kept until it closes, so turning the phone while it is open never
 * swaps a card for a sheet under the finger.
 */
export function usePhoneLatch(open: boolean): boolean {
  const latched = useRef<boolean | null>(null);
  if (!open) latched.current = null;
  else if (latched.current === null) latched.current = isPhoneViewport();
  return latched.current === true;
}

/** Where a phone veil and sheet sit, set while open (`usePhoneFrame`). */
export interface PhoneFrameStyle { veil: CSSProperties; panel: CSSProperties }

const NO_FRAME: PhoneFrameStyle = { veil: {}, panel: {} };

function sameFrame(a: PhoneFrameStyle, b: PhoneFrameStyle): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Keeps a phone veil on the whole screen and a sheet at the bottom of the visible screen while it is open:
 * - an ancestor with a transform, a filter or containment (a host panel sliding in, or `will-change: transform` that
 *   positioning libraries set at a device pixel ratio of 1.5 and more) is what `position: fixed` resolves against, so
 *   the veil and the sheet are moved back by its box;
 * - the iOS keyboard covers the bottom of the layout viewport without resizing it, so a sheet rises above it
 *   (`visibleScreen`) and gets no taller than the space left.
 * Returns inline styles: CSS variables for the sheet (read by the phone rules in toolkit.css), a box for the veil.
 */
export function usePhoneFrame(panel: RefObject<HTMLElement | null>, active: boolean, sheet: boolean): PhoneFrameStyle {
  const [frame, setFrame] = useState<PhoneFrameStyle>(NO_FRAME);
  useIsoLayoutEffect(() => {
    const element = panel.current;
    const view = element?.ownerDocument.defaultView;
    if (!active || !element || !view) {
      setFrame((current) => current === NO_FRAME ? current : NO_FRAME);
      return undefined;
    }
    const update = () => {
      const width = view.innerWidth || 0;
      const height = view.innerHeight || 0;
      const box = fixedFrame(element);
      const visible = visibleScreen(view);
      const keyboard = visible ? Math.max(0, Math.round(height - (visible.height + visible.offsetTop))) : 0;
      const next: PhoneFrameStyle = { veil: {}, panel: {} };
      if (box.held) {
        next.veil = { top: -box.y, left: -box.x, right: 'auto', bottom: 'auto', width, height };
      }
      if (sheet) {
        const vars: Record<string, string> = {};
        if (box.held) {
          vars['--nui-phone-dl'] = `${Math.round(-box.x)}px`;
          vars['--nui-phone-dr'] = `${Math.round(box.x + box.width - width)}px`;
          vars['--nui-phone-db'] = `${Math.round(box.y + box.height - height)}px`;
        }
        if (keyboard > 0) vars['--nui-phone-kb'] = `${keyboard}px`;
        // Never under what the page draws above the Space (the Portal's floating top bar, a band over the Space): the
        // sheet's top stays below the Space's own top edge and the top bar's inset, whichever is lower.
        const top = Math.max(spaceTop(element), topInset(element.ownerDocument)) + 8;
        const bottom = height - keyboard - 8;
        if (bottom - top > 0) vars['--nui-phone-maxh'] = `${Math.round(bottom - top)}px`;
        next.panel = vars as CSSProperties;
      }
      setFrame((current) => sameFrame(current, next) ? current : next);
    };
    update();
    const visual = view.visualViewport;
    view.addEventListener('resize', update);
    view.addEventListener('scroll', update, true);
    visual?.addEventListener('resize', update);
    visual?.addEventListener('scroll', update);
    // In the Notis app the web view never resizes for the keyboard: the room the page commits on its root is the news.
    const MutationObserverOf = (view as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver;
    const room = shellKeepsKeyboard(view) && MutationObserverOf ? new MutationObserverOf(update) : null;
    room?.observe(element.ownerDocument.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => {
      room?.disconnect();
      view.removeEventListener('resize', update);
      view.removeEventListener('scroll', update, true);
      visual?.removeEventListener('resize', update);
      visual?.removeEventListener('scroll', update);
    };
  }, [active, sheet, panel]);
  return frame;
}

/** True inside the Notis iPhone app, whose shell keeps the web view the window's height under the keyboard. */
function shellKeepsKeyboard(view: Window): boolean {
  return Boolean((view as Window & { notisNative?: { keyboard?: unknown } }).notisNative?.keyboard);
}

/**
 * The screen above the keyboard: the visual viewport in a browser, which shrinks for the keyboard. In the Notis iPhone
 * app the web view stays the window's height under the keyboard, so the visual viewport alone counts the keyboard as
 * visible: there the room the Portal last committed (`--notis-viewport-height` on the root) is the screen above it, and
 * the page has no offset of its own (the Portal's `followedViewportHeight` and `followedOffsetTop`).
 */
function visibleScreen(view: Window): { height: number; offsetTop: number } | null {
  const visual = view.visualViewport;
  if (!shellKeepsKeyboard(view)) return visual ? { height: visual.height, offsetTop: visual.offsetTop } : null;
  const height = visual?.height ?? view.innerHeight ?? 0;
  const room = Number.parseFloat(view.document?.documentElement.style.getPropertyValue('--notis-viewport-height') ?? '');
  return { height: Number.isFinite(room) && room > 0 && room < height ? room : height, offsetTop: 0 };
}

/** The top edge, on screen, of the Space that holds `element` (its shadow host), or 0 outside a Space. */
function spaceTop(element: Element): number {
  const root = element.getRootNode();
  const host = (root as ShadowRoot).host as Element | undefined;
  if (!host || typeof host.getBoundingClientRect !== 'function') return 0;
  return Math.max(0, host.getBoundingClientRect().top);
}

/** The Portal's phone top bar inset (`--notis-phone-top-inset` on the page), in px; 0 when the page sets none. */
function topInset(doc: Document): number {
  const body = doc.body;
  if (!body) return 0;
  const probe = doc.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:0;visibility:hidden;pointer-events:none;height:var(--notis-phone-top-inset,0px)';
  body.appendChild(probe);
  const value = probe.getBoundingClientRect().height || 0;
  probe.remove();
  return value;
}

const SWALLOW_MS = 700;

/**
 * Eats the rest of a tap (pointer up, and the mouse events and click a touch sends after it) once its press closed an
 * overlay, so nothing under it acts, even once the veil is gone. It ends at that click, at the next press (a new tap
 * is never eaten, even when the first one sent no click) or after 700ms.
 */
function swallowRestOfTap(view: Window): void {
  const types = ['pointerup', 'mousedown', 'mouseup', 'click'] as const;
  const eat = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
    if (event.type === 'click') stop();
  };
  const timer = view.setTimeout(() => stop(), SWALLOW_MS);
  function stop() {
    view.clearTimeout(timer);
    for (const type of types) view.removeEventListener(type, eat, true);
    view.removeEventListener('pointerdown', stop, true);
  }
  for (const type of types) view.addEventListener(type, eat, true);
  // Added while the press that armed it is still being dispatched, so that press does not end it.
  view.addEventListener('pointerdown', stop, true);
}

/**
 * A press on the veil (or scrim) closes this overlay only: the press is stopped before any other overlay's outside
 * press or the page sees it, and the click that follows is swallowed.
 */
export function useVeilPress(veil: RefObject<HTMLElement | null>, active: boolean, onPress: () => void): void {
  const latest = useLatest(onPress);
  useEffect(() => {
    const element = veil.current;
    const view = element?.ownerDocument.defaultView;
    if (!active || !element || !view) return undefined;
    let pressed = false;
    const onDown = (event: Event) => {
      if (!eventWithin(event, [element])) return;
      event.stopPropagation();
      event.preventDefault();
      if (pressed) return;
      pressed = true;
      swallowRestOfTap(view);
      latest.current();
    };
    view.addEventListener('pointerdown', onDown, true);
    view.addEventListener('mousedown', onDown, true);
    return () => {
      view.removeEventListener('pointerdown', onDown, true);
      view.removeEventListener('mousedown', onDown, true);
    };
  }, [active, veil, latest]);
}
