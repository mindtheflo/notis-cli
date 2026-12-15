/**
 * Tooltip (toolkit spec 2.8): a label and an optional shortcut on a black pill, the Manager's tooltip. Shows after
 * 500ms of hover or at once on keyboard focus; hides on leave, blur, a press or any key. Never takes focus.
 * With `card`, it shows that content on a popover card instead (the chat timeline's hover card), still never focusable.
 */

import React, { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { KeySpec, Words } from '../../words';
import { Keycap, KeycapSurface } from '../keycap';
import { useStableId, useT } from '../util';
import { useFloatingStyle } from './floating';
import { findLayerRoot, usePinnedLayerRoot } from './layerRoot';
import type { Align, Side } from './position';
import { cloneTrigger } from './trigger';

export interface TooltipProps {
  label: Words | string;
  keys?: KeySpec | KeySpec[];
  side?: Side;
  align?: Align;
  /** Hover delay in ms. Default 500. */
  delay?: number;
  /** One focusable element. */
  children: ReactElement;
  disabled?: boolean;
  /**
   * Rich content shown on a popover card in place of the label (several lines, logos). The card only describes the
   * trigger (aria-describedby), so give the trigger an accessible name that says the same in words.
   */
  card?: ReactNode;
  /** A dedicated details button can also toggle its card by touch or click. */
  toggleOnClick?: boolean;
  /** Keeps the tooltip this far from the viewport edges, and a card no wider than the viewport less twice that. Default 8. */
  margin?: number;
}

export function Tooltip({ label, keys, side = 'top', align = 'center', delay = 500, children, disabled, card, toggleOnClick, margin }: TooltipProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinned = usePinnedLayerRoot();
  const id = useStableId('nui-tip');
  const { style } = useFloatingStyle(open, anchorRef, tipRef, { side, align, offset: 6, margin });
  const cardStyle = margin == null ? style : { ...style, maxWidth: `min(320px, calc(100vw - ${margin * 2}px))` };

  const clear = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const show = (now: boolean) => {
    if (disabled) return;
    clear();
    if (now) setOpen(true);
    else timer.current = setTimeout(() => setOpen(true), delay);
  };
  const hide = () => { clear(); setOpen(false); };

  useEffect(() => () => clear(), []);
  useEffect(() => { if (disabled) hide(); }, [disabled]);
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const onKey = () => hide();
    const onPress = (event: PointerEvent) => {
      if (toggleOnClick && anchorRef.current && event.composedPath().includes(anchorRef.current)) return;
      hide();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPress, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPress, true);
    };
  }, [open, toggleOnClick]);

  const layerRoot = open ? (pinned ?? findLayerRoot(anchorRef.current)) : null;
  const trigger = cloneTrigger(children, {
    ref: (node: HTMLElement | null) => { anchorRef.current = node; },
    'aria-describedby': open ? id : undefined,
    onPointerEnter: (event: React.PointerEvent) => { if (event.pointerType !== 'touch') show(false); },
    onPointerLeave: (event: React.PointerEvent) => {
      if (!toggleOnClick || event.pointerType !== 'touch') hide();
    },
    ...(toggleOnClick ? { onClick: () => open ? hide() : show(true), 'aria-expanded': open } : {}),
    onFocus: (event: React.FocusEvent) => {
      const target = event.target as HTMLElement;
      // Keyboard focus only (a click focuses too).
      let visible = true;
      try { visible = target.matches(':focus-visible'); } catch { visible = true; }
      if (visible) show(true);
    },
    onBlur: hide,
  });

  return (
    <>
      {trigger}
      {open && layerRoot ? createPortal(
        card != null ? (
          <div ref={tipRef} id={id} role="tooltip" className="nui-tip nui-tip-card" style={cardStyle}>{card}</div>
        ) : (
          <KeycapSurface on="tooltip">
            <div ref={tipRef} id={id} role="tooltip" className="nui-tip" style={style}>
              <span>{t(label)}</span>
              {keys ? <Keycap keys={keys} /> : null}
            </div>
          </KeycapSurface>
        ),
        layerRoot,
      ) : null}
    </>
  );
}
