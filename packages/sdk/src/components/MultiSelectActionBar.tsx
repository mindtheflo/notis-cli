'use client';

import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from 'react';
import type { ResolvedCollectionAction } from '../interactions/actions';
import { activateShortcutCollection, shortcutDisplay, useShortcuts, type ShortcutDefinition } from '../interactions/shortcuts';
import { observeBulkActionLayout } from '../interactions/bulkActionLayout';
import { isInteractionElementVisible } from '../interactions/visibility';
import type { ShortcutScope } from '../interactions/shortcuts';

export type MultiSelectAction = ResolvedCollectionAction;

export { BULK_ACTION_LAYOUT_EVENT, type BulkActionLayoutDetail } from '../interactions/bulkActionLayout';

export interface MultiSelectActionBarProps {
  selectedCount: number;
  actions: MultiSelectAction[];
  /** Override the "{count} selected" label units. Default: "selected" with no item word. */
  itemLabel?: { singular: string; plural: string };
  /** Complete count text in the caller's language, including plural agreement. */
  selectionLabel?: string;
  /** Accessible toolbar name in the caller's language. */
  toolbarLabel?: string;
  /** Optional extra class on the outer container (composed alongside the inline styles). */
  className?: string;
  /** Optional override for the bar's positioning style. Defaults to bottom-center floating. */
  style?: CSSProperties;
  /** Disable action key bindings while leaving the visible toolbar mounted. */
  shortcutsEnabled?: boolean;
  /** Override the default collection shortcut scope. */
  shortcutScope?: ShortcutScope;
  collectionOwnerId?: string;
  isAvailable?: () => boolean;
  onClearSelection?: () => void;
  /** When set with `onClearSelection`, ends the bar with a visible clear button named this. */
  clearLabel?: string;
  /** Whether Escape clears the selection right now, so the clear button shows its Esc key (default true). Pass false
   * while another surface owns Escape (an open panel) or shortcuts are off. */
  clearKeyHint?: boolean;
  /** Sets destructive actions apart from the others with a divider. */
  separateDestructive?: boolean;
}

const containerBaseStyle: CSSProperties = {
  position: 'fixed',
  bottom: 'calc(var(--notis-viewport-bottom, 0px) + max(1rem, var(--notis-safe-area-bottom, env(safe-area-inset-bottom, 0px))))',
  left: '50%',
  transform: 'translateX(-50%)',
  zIndex: 60,
  display: 'flex',
  alignItems: 'center',
  gap: '0.25rem',
  padding: '0.375rem 0.5rem',
  borderRadius: '0.5rem',
  background: 'color-mix(in srgb, hsl(var(--foreground)) 95%, transparent)',
  color: 'hsl(var(--background))',
  boxShadow: '0 10px 25px -10px rgba(0,0,0,0.35), 0 0 0 1px rgba(0,0,0,0.08)',
  backdropFilter: 'blur(6px)',
  WebkitBackdropFilter: 'blur(6px)',
  pointerEvents: 'auto',
  fontSize: '13px',
  lineHeight: 1.2,
  width: 'max-content',
  maxWidth: 'calc(100% - 2rem)',
};

const countStyle: CSSProperties = {
  flexShrink: 0,
  padding: '0 0.5rem',
  fontSize: '12px',
  fontWeight: 500,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
  color: 'color-mix(in srgb, hsl(var(--background)) 70%, transparent)',
};

const dividerStyle: CSSProperties = {
  width: '1px',
  height: '1rem',
  margin: '0 0.125rem',
  background: 'color-mix(in srgb, hsl(var(--background)) 20%, transparent)',
};

const baseButtonStyle: CSSProperties = {
  flexShrink: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.375rem',
  padding: '0.25rem 0.5rem',
  border: 0,
  background: 'transparent',
  color: 'color-mix(in srgb, hsl(var(--background)) 90%, transparent)',
  borderRadius: '0.375rem',
  cursor: 'pointer',
  fontSize: '13px',
  fontFamily: 'inherit',
  whiteSpace: 'nowrap',
  transition: 'background-color 120ms ease, color 120ms ease',
};

const keycapStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: '20px',
  height: '20px',
  padding: '0 4px',
  borderRadius: '4px',
  border: '1px solid color-mix(in srgb, hsl(var(--background)) 20%, transparent)',
  background: 'color-mix(in srgb, hsl(var(--background)) 15%, transparent)',
  color: 'inherit',
  fontSize: '11px',
  fontWeight: 500,
  lineHeight: 1,
  fontFamily: 'inherit',
};

const iconSlotStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'inherit',
};

export function MultiSelectActionBar({
  selectedCount,
  actions,
  itemLabel,
  selectionLabel,
  toolbarLabel,
  className,
  style,
  shortcutsEnabled = true,
  shortcutScope = 'collection',
  collectionOwnerId,
  isAvailable,
  onClearSelection,
  clearLabel,
  clearKeyHint = true,
  separateDestructive = false,
}: MultiSelectActionBarProps): ReactElement | null {
  const barRef = useRef<HTMLDivElement>(null);
  // Where focus was before it entered the bar: clearing from the bar unmounts it, so focus goes back there.
  const focusBeforeBar = useRef<HTMLElement | null>(null);
  const visible = selectedCount > 0;
  // A new selection starts with no remembered place: never send focus back to a row from an earlier one.
  useEffect(() => { if (!visible) focusBeforeBar.current = null; }, [visible]);
  /** Remembers where focus is now, unless it is already in the bar, nowhere (the page body) or in a passing popover or
   * menu (the Later menu's field): those close with the selection, so the place from before them is kept. */
  const rememberFocus = (candidate: EventTarget | null) => {
    if (candidate instanceof HTMLElement && candidate.localName !== 'body' && !barRef.current?.contains(candidate)
      && !candidate.closest('[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]')) {
      focusBeforeBar.current = candidate;
    }
  };
  /** Clears from inside the bar (its button or Escape), then puts focus back where it was before the bar. */
  const clearFromBar = () => {
    if (!onClearSelection) return;
    const back = focusBeforeBar.current;
    focusBeforeBar.current = null;
    onClearSelection();
    if (back?.isConnected) back.focus({ preventScroll: true });
  };
  useEffect(() => {
    const bar = barRef.current;
    if (!visible || !bar) return;
    return observeBulkActionLayout(bar, isAvailable);
  }, [isAvailable, visible]);

  const actionShortcuts = useMemo<ShortcutDefinition[]>(() => {
    return actions.flatMap((action): ShortcutDefinition[] => {
        if (!action.shortcut) return [];
        return [{
          id: `collection.action.${action.id}`,
          keys: action.shortcut,
          label: action.label,
          allowRepeat: Boolean(action.disabled || action.pending),
          // Keep advertised keys owned while disabled/pending; never fall through to another action.
          onTrigger: () => { if (!action.disabled && !action.pending) action.onRun(); },
        }];
      });
  }, [actions]);
  useShortcuts(actionShortcuts, {
    enabled: shortcutsEnabled && selectedCount > 0,
    scope: shortcutScope,
    priority: 25,
    collectionOwnerId,
    isAvailable: () => isAvailable?.() !== false && isInteractionElementVisible(barRef.current),
  });

  if (selectedCount === 0) return null;

  const countWord = itemLabel
    ? selectedCount === 1
      ? itemLabel.singular
      : itemLabel.plural
    : 'selected';
  const countLabel = selectionLabel ?? (itemLabel
    ? `${selectedCount} ${countWord} selected`
    : `${selectedCount} selected`);

  const composedStyle: CSSProperties = { ...containerBaseStyle, ...(style || {}) };

  return (
    <div
      ref={barRef}
      data-notis-bulk-actions
      onFocusCapture={(event) => {
        rememberFocus(event.relatedTarget);
        if (collectionOwnerId) activateShortcutCollection(collectionOwnerId);
      }}
      // Safari does not focus a clicked button: read where focus is as the pointer comes down instead.
      onPointerDownCapture={() => rememberFocus(document.activeElement)}
      onMouseDownCapture={() => { if (collectionOwnerId) activateShortcutCollection(collectionOwnerId); }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !shortcutsEnabled || !onClearSelection || isAvailable?.() === false) return;
        event.preventDefault();
        event.stopPropagation();
        clearFromBar();
      }}
      role="toolbar"
      aria-label={toolbarLabel ?? `Bulk actions for ${selectedCount} selected ${countWord}`}
      className={className}
      style={composedStyle}
    >
      <style>{`
        [data-notis-bulk-action-icon][data-has-shortcut] { display: none !important; }
        @media (max-width: 639px) {
          [data-notis-bulk-actions] { flex-wrap: wrap; width: calc(100% - 2rem) !important; }
          [data-notis-bulk-count] { flex-basis: 100%; padding: 0.375rem 0.5rem !important; font-size: 14px !important; }
          /* The clear button ends the actions' row, where it sits in the reading order, rather than taking a row of its own. */
          [data-notis-bulk-actions]:has([data-notis-bulk-clear]) [data-notis-bulk-action-list] { flex: 1 1 0; width: auto !important; }
          [data-notis-bulk-actions] [data-notis-bulk-clear] { flex: 0 0 auto; min-width: 44px; }
          [data-notis-bulk-divider] { display: none; }
          /* Every action gets an equal column, icon over label, so none is cut off at the edge
             (longer labels such as French ones wrap inside their column instead). */
          [data-notis-bulk-action-list] { display: grid !important; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); width: 100%; overflow: visible !important; }
          [data-notis-bulk-actions] button { flex-direction: column; justify-content: flex-start; gap: 4px !important; min-width: 0; min-height: 56px; padding: 8px 4px 6px !important; font-size: 12px !important; line-height: 1.25; white-space: normal !important; text-align: center; }
          [data-notis-bulk-actions] kbd { display: none !important; }
          [data-notis-bulk-action-icon][data-has-shortcut] { display: inline-flex !important; }
          [data-notis-bulk-action-icon] svg { width: 18px; height: 18px; }
        }
        @media (hover: none) and (pointer: coarse) {
          [data-notis-bulk-actions] kbd { display: none !important; }
          [data-notis-bulk-action-icon][data-has-shortcut] { display: inline-flex !important; }
        }
        @media (hover: none) and (pointer: coarse) and (min-width: 640px) {
          [data-notis-bulk-actions] { border-radius: 1rem !important; padding: 0.375rem 0.625rem !important; gap: 0.375rem !important; }
          [data-notis-bulk-actions] button { min-height: 40px; padding: 0.5rem 0.75rem !important; border-radius: 0.625rem !important; font-size: 14px !important; }
          [data-notis-bulk-actions] [data-notis-bulk-clear] { min-width: 40px; justify-content: center; }
        }
      `}</style>
      <span data-notis-bulk-count style={countStyle}>{countLabel}</span>
      {actions.length > 0 ? <span data-notis-bulk-divider aria-hidden style={dividerStyle} /> : null}
      <div data-notis-bulk-action-list style={{ display: 'flex', minWidth: 0, overflowX: 'auto', overscrollBehaviorX: 'contain', gap: '0.25rem' }}>
        {actions.map((action, index) => (
          <React.Fragment key={action.id}>
            {separateDestructive && action.destructive && index > 0 && !actions[index - 1].destructive
              ? <span data-notis-bulk-divider aria-hidden style={dividerStyle} />
              : null}
            <ActionButton action={action} />
          </React.Fragment>
        ))}
      </div>
      {clearLabel && onClearSelection ? (
        <>
          <span data-notis-bulk-divider aria-hidden style={dividerStyle} />
          <ClearButton label={clearLabel} keyHint={clearKeyHint} onClear={clearFromBar} />
        </>
      ) : null}
    </div>
  );
}

function ActionButton({ action }: { action: MultiSelectAction }) {
  const [hover, setHover] = useState(false);
  const display = action.shortcut ? shortcutDisplay(action.shortcut) : null;
  const buttonStyle: CSSProperties = {
    ...baseButtonStyle,
    background: hover
      ? 'color-mix(in srgb, hsl(var(--background)) 12%, transparent)'
      : 'transparent',
    color: hover
      ? 'hsl(var(--background))'
      : baseButtonStyle.color,
    opacity: action.disabled ? 0.45 : 1,
    cursor: action.disabled || action.pending ? 'not-allowed' : 'pointer',
  };

  return (
    <button
      type="button"
      onClick={() => {
        if (!action.disabled && !action.pending) void action.onRun();
      }}
      disabled={action.disabled || action.pending}
      aria-busy={action.pending || undefined}
      aria-keyshortcuts={action.shortcut || undefined}
      data-destructive={action.destructive ? 'true' : 'false'}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      style={buttonStyle}
    >
      {action.icon ? (
        <span data-notis-bulk-action-icon data-has-shortcut={action.shortcut ? '' : undefined} aria-hidden style={iconSlotStyle}>{action.icon}</span>
      ) : null}
      {display ? <kbd aria-hidden style={keycapStyle}>{display}</kbd> : null}
      <span>{action.pending ? `${action.label}…` : action.label}</span>
    </button>
  );
}

function ClearButton({ label, keyHint, onClear }: { label: string; keyHint: boolean; onClear: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      data-notis-bulk-clear
      onClick={onClear}
      aria-keyshortcuts={keyHint ? 'Escape' : undefined}
      aria-label={label}
      title={label}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      style={{
        ...baseButtonStyle,
        color: hover ? 'hsl(var(--background))' : 'color-mix(in srgb, hsl(var(--background)) 70%, transparent)',
        background: hover ? 'color-mix(in srgb, hsl(var(--background)) 12%, transparent)' : 'transparent',
      }}
    >
      {keyHint ? <kbd aria-hidden style={keycapStyle}>Esc</kbd> : null}
      <svg aria-hidden width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    </button>
  );
}
