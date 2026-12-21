/**
 * ActionToast (toolkit spec 2.7): the words after an action, a muted reason line when there is one, Undo when the
 * action returned an UndoFn ("Undo (2)" while two actions can still be undone together), and a Dismiss button when
 * `onDismiss` is given. While Undo is offered, Z (and Mod+Z) undo at route scope; while the Undo runs its button says
 * so and Z does nothing.
 */

import { useRef, type RefObject } from 'react';
import { DEFAULT_KEYMAP, SHELL_WORDS } from '../../words';
import { useShortcuts } from '../engine/hooks';
import { Icon } from '../icons';
import { Keycap } from '../keycap';
import { useIsoLayoutEffect, useT } from '../util';
import { ACTION_WORDS } from './actionWords';
import type { ActionToastState } from './useToast';
import { useToastSwipeDismiss } from './useToastSwipeDismiss';

export interface ActionToastProps {
  toast: ActionToastState | null;
  onUndo(): void;
  /** Draws a Dismiss button that hides the toast (hidden while an Undo runs). */
  onDismiss?(expectedId?: number): void;
  /** Owner override for the Z key (default the nearest ShortcutScope). */
  owner?: string;
}

/** Where a phone's toast docks on the screen's right edge (toolkit.css, LAY-035). */
export const PHONE_TOAST_QUERY = '(max-width: 600px)';

/** Attributes that put a layer out of reach (`inert`: a sheet put away or closed) or out of sight (`hidden`: a Space
 * kept in the background, a pane not drawn yet). */
const AWAY_ATTRIBUTES = ['inert', 'hidden'];

/** Whether a layer the node sits in is out of reach or out of sight, across shadow roots. */
function inLayerAway(node: Node): boolean {
  for (let current: Node | null = node; current; current = current.parentNode ?? (current as ShadowRoot).host ?? null) {
    if (current.nodeType === 1 && AWAY_ATTRIBUTES.some((name) => (current as Element).hasAttribute(name))) return true;
  }
  return false;
}

/**
 * LAY-036: on a phone the toast's wrap goes to the top layer as a manual popover while it shows, so a sheet, a scroller
 * or a rounded frame it sits in (the Comments pane in the phone's sheet) can neither cover nor cut it; toolkit.css
 * places it in the host's notice band. The top layer ignores the fade of a sheet being put away, and may ignore a
 * hidden ancestor: while a layer the toast sits in is out of reach or out of sight (`inert`, `hidden`), the toast
 * leaves the top layer and goes away with its sheet or page, never a dead Undo left on the screen, and it comes back
 * with them. Wider screens, and browsers without popovers, keep it where the page puts it.
 */
function useTopLayerOnPhone(wrap: RefObject<HTMLDivElement | null>, shown: boolean): void {
  useIsoLayoutEffect(() => {
    const node = wrap.current;
    const view = node?.ownerDocument.defaultView;
    const query = view?.matchMedia?.(PHONE_TOAST_QUERY);
    if (!node || !view || !query || typeof node.showPopover !== 'function') return;
    const open = () => { try { return node.matches(':popover-open'); } catch { return false; } };
    const apply = () => {
      const phone = query.matches && node.isConnected;
      const away = phone && inLayerAway(node);
      // Out of the top layer the phone rule still fixes it on the screen: a sheet collapsed to its line (inert, not
      // faded) would leave it there, so it is hidden too while its layer is away.
      node.style.visibility = away ? 'hidden' : '';
      if (phone && !away) {
        if (node.getAttribute('popover') !== 'manual') node.setAttribute('popover', 'manual');
        if (!open()) node.showPopover();
      } else if (node.hasAttribute('popover')) {
        if (open()) node.hidePopover();
        node.removeAttribute('popover');
      }
    };
    apply();
    query.addEventListener?.('change', apply);
    // A sheet is put away or brought back by `inert` on it, a page by `hidden`, in the page or in the shadow root the
    // toast draws in.
    const layers = new view.MutationObserver(apply);
    const watch = { attributes: true, attributeFilter: AWAY_ATTRIBUTES, subtree: true };
    layers.observe(node.ownerDocument, watch);
    const root = node.getRootNode();
    if (root !== node.ownerDocument && root.nodeType === 11) layers.observe(root, watch);
    return () => { query.removeEventListener?.('change', apply); layers.disconnect(); };
  }, [wrap, shown]);
}

export function ActionToast({ toast, onUndo, onDismiss, owner }: ActionToastProps) {
  const wrap = useRef<HTMLDivElement>(null);
  useTopLayerOnPhone(wrap, !!toast);
  const t = useT();
  const entry = DEFAULT_KEYMAP.undo;
  const canUndo = !!toast?.undo;
  const undoing = !!toast?.undoing;
  const swipeDismiss = useToastSwipeDismiss({
    enabled: Boolean(toast && onDismiss && !undoing),
    phoneQuery: PHONE_TOAST_QUERY,
    onDismiss,
    resetKey: toast?.id ?? null,
  });
  // Several actions still within their own timers: Undo undoes them all and says how many ("Undo (2)", LAY-035).
  const undoCount = toast?.undoCount ?? 1;
  // Registered only while Undo is offered, so two lists on a page never hold Z at once. A running Undo keeps Z, so a
  // second press neither undoes twice nor reaches another handler.
  useShortcuts(canUndo ? [{
    id: entry.id,
    keys: [...entry.keys],
    scope: entry.scope,
    label: entry.label,
    ...(owner ? { owner } : {}),
    when: () => canUndo,
    run: () => {
      if (!canUndo) return false;
      if (!undoing) onUndo();
      return true;
    },
  }] : []);

  if (!toast) return null;
  return (
    <div ref={wrap} className="nui-toast-wrap">
      <div {...swipeDismiss} className="nui-toast" role="status" aria-live="polite" data-tone={toast.tone === 'danger' ? 'danger' : undefined}>
        <span className="nui-toast-text">
          <span className="nui-toast-words">{t(toast.words)}</span>
          {toast.reason && <span className="nui-toast-reason">{t(toast.reason)}</span>}
        </span>
        {toast.undo && (
          // Its name is the word alone ("Undo", "Annuler"): the Z keycap is hidden from screen readers and said by
          // aria-keyshortcuts instead.
          <button type="button" className="nui-toast-btn" aria-disabled={undoing || undefined}
            aria-busy={undoing || undefined} aria-keyshortcuts={undoing ? undefined : 'z'}
            onClick={() => { if (!undoing) onUndo(); }}>
            {undoing ? t(ACTION_WORDS.undoing) : undoCount > 1 ? `${t(SHELL_WORDS.undo)} (${undoCount})` : t(SHELL_WORDS.undo)}
            {!undoing && <span aria-hidden="true"><Keycap keys="z" on="discreet" /></span>}
          </button>
        )}
        {onDismiss && !undoing && (
          <button type="button" className="nui-toast-x" aria-label={t(ACTION_WORDS.dismiss)} onClick={() => onDismiss(toast.id)}>
            <Icon name="x" />
          </button>
        )}
      </div>
    </div>
  );
}
