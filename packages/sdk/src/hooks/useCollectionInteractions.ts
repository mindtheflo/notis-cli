'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  collectionActionDefaults,
  type CollectionAction,
  type CollectionActionContext,
  type ResolvedCollectionAction,
} from '../interactions/actions';
import {
  activateShortcutCollection,
  releaseShortcutCollection,
  createShortcutCollectionOwner,
  useShortcuts,
  type ShortcutDefinition,
  type ShortcutScope,
} from '../interactions/shortcuts';

import type { MultiSelectActionBarProps } from '../components/MultiSelectActionBar';
import { isInteractionElementVisible } from '../interactions/visibility';
import { travelBetween, type TravelDirection } from '../ui/engine/step';
import { useLongPressSelection } from './useLongPressSelection';
import { useMarqueeSelection, type SelectionMarqueeRect } from './useMarqueeSelection';

export const COLLECTION_ITEM_ATTRIBUTE = 'data-notis-collection-item-id';
/** Frames a revealed item is waited for before its focus is given up (about a third of a second). */
const REVEAL_FOCUS_FRAMES = 20;
const LEGACY_ROW_ATTRIBUTE = 'data-notis-row-id';
const INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="button"], [contenteditable]:not([contenteditable="false"])';

export type { SelectionMarqueeRect };

export type CollectionInteractionReason =
  | 'activate'
  | 'clear'
  | 'drag'
  | 'items-changed'
  | 'navigate'
  | 'range'
  | 'select-all'
  | 'toggle';

export interface CollectionSelectionChange<T> {
  reason: CollectionInteractionReason;
  selectedIds: ReadonlySet<string>;
  selectedItems: T[];
  anchorId: string | null;
}

export type CollectionNavigationDirection = 'next' | 'previous' | 'up' | 'down' | 'left' | 'right';

export interface CollectionNavigationContext<T> {
  direction: CollectionNavigationDirection;
  currentId: string | null;
  items: T[];
  orderedIds: string[];
}

export interface CollectionKeyboardShortcuts {
  clear: string | false;
  selectAll: string | false;
  toggle: string | false;
  extendNext: string | string[] | false;
  extendPrevious: string | string[] | false;
  next: string | string[] | false;
  previous: string | string[] | false;
  up: string | false;
  down: string | false;
  left: string | false;
  right: string | false;
  activate: string | false;
}

export interface UseCollectionInteractionsOptions<T> {
  items: T[];
  getId: (item: T) => string;
  selectionMode?: 'multiple' | 'single' | 'none';
  selectedIds?: ReadonlySet<string>;
  defaultSelectedIds?: Iterable<string>;
  onSelectionChange?: (change: CollectionSelectionChange<T>) => void;
  activeId?: string | null;
  defaultActiveId?: string | null;
  onActiveIdChange?: (id: string | null, reason: CollectionInteractionReason) => void;
  anchorId?: string | null;
  defaultAnchorId?: string | null;
  onAnchorIdChange?: (id: string | null, reason: CollectionInteractionReason) => void;
  onActivate?: (item: T, id: string) => void;
  isItemDisabled?: (item: T) => boolean;
  enabled?: boolean;
  bindKeyboardShortcuts?: boolean;
  enableDragSelect?: boolean;
  /** Touch-only long press; optional per view. */
  enableLongPressSelection?: boolean;
  /** Plain item clicks activate the item and clear checkbox selection by default. */
  clearSelectionOnPlainClick?: boolean;
  dragThreshold?: number;
  shortcuts?: Partial<CollectionKeyboardShortcuts>;
  shortcutScope?: ShortcutScope;
  shortcutPriority?: number;
  /**
   * Picks the item a key moves to; null keeps the linear step. It may return an id the list no longer shows (an item
   * the person visited that has since left it): that id becomes active and is reported to onActiveIdChange with
   * reason 'navigate', with no row to focus.
   */
  resolveNextId?: (context: CollectionNavigationContext<T>) => string | null;
  onActiveItemChange?: (id: string | null) => void;
  /**
   * For a view that draws only part of its items (the rows on screen): brings an item into view so it is drawn.
   * Called when the item to focus has no element; the controller then focuses it as soon as it is drawn.
   */
  revealItem?: (id: string) => void;
  actions?: CollectionAction<T>[];
}

export interface CollectionInteractionController<T> {
  selectedIds: ReadonlySet<string>;
  selectedCount: number;
  activeId: string | null;
  anchorId: string | null;
  /** Compatibility aliases used by the original multi-select API. */
  headId: string | null;
  lastClickedId: string | null;
  dragRect: SelectionMarqueeRect | null;
  actions: ResolvedCollectionAction[];
  /**
   * The way the active item last moved (J/K, the arrows, a click further up or down); 'next' until it moves. A page
   * that removes the active item continues this way (iOS Photos), else the other way at the edge.
   */
  travelDirection: () => TravelDirection;
  /** Moves the active item one step, as J/K or the arrows do (a swipe between open items on a phone). */
  move: (direction: CollectionNavigationDirection) => void;
  getActionBarProps: () => Pick<MultiSelectActionBarProps, 'selectedCount' | 'actions' | 'collectionOwnerId' | 'isAvailable' | 'shortcutsEnabled' | 'onClearSelection'>;

  isSelected: (id: string) => boolean;
  getSelectedItems: () => T[];
  setActive: (id: string | null, reason?: CollectionInteractionReason) => void;
  activate: (id: string) => void;
  toggle: (id: string) => void;
  select: (ids: string[]) => void;
  clear: () => void;
  selectAll: () => void;
  selectRange: (anchorId: string, targetId: string) => void;

  onCheckboxClick: (id: string) => (event: ReactMouseEvent) => void;
  onRowMouseDown: (id: string) => (event: ReactMouseEvent) => void;
  getRowProps: (id: string) => Record<string, string>;
  getItemProps: (id: string) => Partial<ReturnType<ReturnType<typeof useLongPressSelection>>> & {
    [COLLECTION_ITEM_ATTRIBUTE]: string;
    [LEGACY_ROW_ATTRIBUTE]: string;
    tabIndex: number;
    'aria-selected': boolean;
    'aria-disabled': boolean;
    'data-notis-active': 'true' | 'false';
    onFocus: () => void;
    onMouseDown: (event: ReactMouseEvent) => void;
    onClick: (event: ReactMouseEvent) => void;
    onKeyDown: (event: ReactKeyboardEvent) => void;
  };
  getCheckboxProps: (id: string) => {
    isSelected: boolean;
    disabled: boolean;
    onClick: (event: ReactMouseEvent) => void;
  };
  getContainerProps: () => {
    ref: (node: HTMLElement | null) => void;
    onMouseDown: (event: ReactMouseEvent) => void;
    onFocusCapture: () => void;
    onClickCapture: (event: ReactMouseEvent) => void;
    style: { userSelect: 'none' };
  };
}

const DEFAULT_SHORTCUTS: CollectionKeyboardShortcuts = {
  clear: 'Escape',
  selectAll: 'Mod+A',
  toggle: 'X',
  extendNext: ['Shift+ArrowDown', 'Shift+ArrowRight'],
  extendPrevious: ['Shift+ArrowUp', 'Shift+ArrowLeft'],
  next: 'J',
  previous: 'K',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: false,
  right: false,
  activate: 'Enter',
};

function filterShortcutKeys(
  keys: string | string[] | false,
  predicate: (key: string) => boolean,
): string | string[] | false {
  if (!keys) return false;
  const filtered = (Array.isArray(keys) ? keys : [keys]).filter(predicate);
  if (filtered.length === 0) return false;
  return filtered.length === 1 ? filtered[0] : filtered;
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

export function useCollectionInteractions<T>(
  options: UseCollectionInteractionsOptions<T>,
): CollectionInteractionController<T> {
  const {
    items,
    getId,
    selectionMode = 'multiple',
    selectedIds: controlledSelectedIds,
    defaultSelectedIds,
    onSelectionChange,
    activeId: controlledActiveId,
    defaultActiveId = null,
    onActiveIdChange,
    anchorId: controlledAnchorId,
    defaultAnchorId,
    onAnchorIdChange,
    onActivate,
    isItemDisabled,
    enabled = true,
    bindKeyboardShortcuts = true,
    enableDragSelect = selectionMode === 'multiple',
    enableLongPressSelection = false,
    clearSelectionOnPlainClick = true,
    dragThreshold = 5,
    shortcuts: shortcutOverrides,
    shortcutScope = 'collection',
    shortcutPriority = 0,
    resolveNextId,
    onActiveItemChange,
    revealItem,
    actions: actionDefinitions = [],
  } = options;

  const [uncontrolledSelectedIds, setUncontrolledSelectedIds] = useState<Set<string>>(
    () => new Set(defaultSelectedIds ?? []),
  );
  const selectedIds = controlledSelectedIds ?? uncontrolledSelectedIds;
  const [uncontrolledActiveId, setUncontrolledActiveId] = useState<string | null>(defaultActiveId);
  const activeId = controlledActiveId === undefined ? uncontrolledActiveId : controlledActiveId;
  const [uncontrolledAnchorId, setUncontrolledAnchorId] = useState<string | null>(
    defaultAnchorId === undefined ? defaultActiveId : defaultAnchorId,
  );
  const anchorId = controlledAnchorId === undefined ? uncontrolledAnchorId : controlledAnchorId;

  const itemsRef = useRef(items);
  const getIdRef = useRef(getId);
  const selectedIdsRef = useRef(selectedIds);
  const activeIdRef = useRef(activeId);
  const anchorIdRef = useRef(anchorId);
  const travelRef = useRef<TravelDirection>('next');
  // Keep manually selected rows outside the current keyboard range on reversal.
  const keyboardRangeBaseRef = useRef<Set<string> | null>(null);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onActiveIdChangeRef = useRef(onActiveIdChange);
  const onAnchorIdChangeRef = useRef(onAnchorIdChange);
  const onActiveItemChangeRef = useRef(onActiveItemChange);
  const onActivateRef = useRef(onActivate);
  const resolveNextIdRef = useRef(resolveNextId);
  const revealItemRef = useRef(revealItem);
  const containerRef = useRef<HTMLElement | null>(null);
  const [containerElement, setContainerElement] = useState<HTMLElement | null>(null);
  const setContainerRef = useCallback((node: HTMLElement | null) => {
    containerRef.current = node;
    setContainerElement(node);
  }, []);
  const shortcutCollectionOwnerRef = useRef<string | null>(null);
  if (!shortcutCollectionOwnerRef.current) {
    shortcutCollectionOwnerRef.current = createShortcutCollectionOwner();
  }

  itemsRef.current = items;
  getIdRef.current = getId;
  if (!setsEqual(selectedIdsRef.current, selectedIds) || anchorIdRef.current !== anchorId) {
    keyboardRangeBaseRef.current = null;
  }
  selectedIdsRef.current = selectedIds;
  activeIdRef.current = activeId;
  anchorIdRef.current = anchorId;
  onSelectionChangeRef.current = onSelectionChange;
  onActiveIdChangeRef.current = onActiveIdChange;
  onAnchorIdChangeRef.current = onAnchorIdChange;
  onActiveItemChangeRef.current = onActiveItemChange;
  onActivateRef.current = onActivate;
  resolveNextIdRef.current = resolveNextId;
  revealItemRef.current = revealItem;

  const itemById = useMemo(() => new Map(items.map((item) => [getId(item), item])), [getId, items]);
  const selectableIds = useMemo(
    () => items.filter((item) => !isItemDisabled?.(item)).map((item) => getId(item)),
    [getId, isItemDisabled, items],
  );
  const selectableIdsRef = useRef(selectableIds);
  selectableIdsRef.current = selectableIds;
  const selectableIdSet = useMemo(() => new Set(selectableIds), [selectableIds]);
  const selectableIdSetRef = useRef(selectableIdSet);
  selectableIdSetRef.current = selectableIdSet;
  // The list as it was when it last held the active item: J/K from an item that left the list go on from its place.
  const activePlaceRef = useRef<{ id: string; ids: string[] } | null>(null);
  const droppedActiveIdRef = useRef<string | null>(null);
  const lastPlace = activePlaceRef.current;
  if (activeId && (lastPlace?.id !== activeId || lastPlace.ids !== selectableIds) && selectableIds.includes(activeId)) {
    activePlaceRef.current = { id: activeId, ids: selectableIds };
  }

  const getItemsForIds = useCallback((ids: ReadonlySet<string>) => {
    return itemsRef.current.filter((item) => ids.has(getIdRef.current(item)));
  }, []);

  const commitSelection = useCallback((next: Set<string>, reason: CollectionInteractionReason) => {
    const allowed = new Set(selectableIdsRef.current);
    const normalized = selectionMode === 'none'
      ? new Set<string>()
      : new Set(Array.from(next).filter((id) => allowed.has(id)));
    if (selectionMode === 'single' && normalized.size > 1) {
      const first = normalized.values().next().value as string | undefined;
      normalized.clear();
      if (first) normalized.add(first);
    }
    if (setsEqual(normalized, selectedIdsRef.current)) return;
    selectedIdsRef.current = normalized;
    if (controlledSelectedIds === undefined) setUncontrolledSelectedIds(normalized);
    onSelectionChangeRef.current?.({
      reason,
      selectedIds: normalized,
      selectedItems: getItemsForIds(normalized),
      anchorId: anchorIdRef.current,
    });
  }, [controlledSelectedIds, getItemsForIds, selectionMode]);

  // `unlisted`: a resolver led to an item the list no longer shows (moveActive); it becomes active as it is.
  const setActive = useCallback((id: string | null, reason: CollectionInteractionReason = 'activate', unlisted = false) => {
    const next = id && (unlisted || selectableIdsRef.current.includes(id)) ? id : null;
    if (activeIdRef.current === next) return;
    // A click or focus further up or down sets the way; keys set it themselves (moveActive), a wrap included.
    const travel = reason === 'items-changed' || reason === 'navigate' ? null : travelBetween(selectableIdsRef.current, activeIdRef.current, next);
    if (travel) travelRef.current = travel;
    activeIdRef.current = next;
    if (controlledActiveId === undefined) setUncontrolledActiveId(next);
    onActiveIdChangeRef.current?.(next, reason);
    onActiveItemChangeRef.current?.(next);
  }, [controlledActiveId]);

  const setAnchor = useCallback((id: string | null, reason: CollectionInteractionReason) => {
    if (anchorIdRef.current === id) return;
    anchorIdRef.current = id;
    if (controlledAnchorId === undefined) setUncontrolledAnchorId(id);
    onAnchorIdChangeRef.current?.(id, reason);
  }, [controlledAnchorId]);

  const activate = useCallback((id: string) => {
    const item = itemsRef.current.find((candidate) => getIdRef.current(candidate) === id);
    if (!item || !selectableIdsRef.current.includes(id)) return;
    keyboardRangeBaseRef.current = null;
    setActive(id, 'activate');
    setAnchor(id, 'activate');
    onActivateRef.current?.(item, id);
  }, [setActive, setAnchor]);

  const toggle = useCallback((id: string) => {
    if (selectionMode === 'none' || !selectableIdsRef.current.includes(id)) return;
    keyboardRangeBaseRef.current = null;
    const next = new Set(selectedIdsRef.current);
    if (next.has(id)) next.delete(id);
    else {
      if (selectionMode === 'single') next.clear();
      next.add(id);
    }
    setAnchor(id, 'toggle');
    commitSelection(next, 'toggle');
  }, [commitSelection, selectionMode, setAnchor]);

  const select = useCallback((ids: string[]) => {
    keyboardRangeBaseRef.current = null;
    const next = new Set(ids);
    const last = ids[ids.length - 1] ?? null;
    setAnchor(last, 'toggle');
    commitSelection(next, 'toggle');
  }, [commitSelection, setAnchor]);

  const clear = useCallback(() => {
    keyboardRangeBaseRef.current = null;
    setAnchor(null, 'clear');
    commitSelection(new Set(), 'clear');
  }, [commitSelection, setAnchor]);

  const selectAll = useCallback(() => {
    if (selectionMode === 'none') return;
    keyboardRangeBaseRef.current = null;
    const ids = selectionMode === 'single' ? selectableIdsRef.current.slice(0, 1) : selectableIdsRef.current;
    const last = ids[ids.length - 1] ?? null;
    setAnchor(last, 'select-all');
    commitSelection(new Set(ids), 'select-all');
  }, [commitSelection, selectionMode, setAnchor]);

  const replaceRange = useCallback((fromId: string, toId: string, reason: CollectionInteractionReason) => {
    const ids = selectableIdsRef.current;
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from === -1 || to === -1) {
      commitSelection(new Set([toId]), reason);
      return;
    }
    commitSelection(new Set([
      ...(keyboardRangeBaseRef.current ?? []),
      ...ids.slice(Math.min(from, to), Math.max(from, to) + 1),
    ]), reason);
  }, [commitSelection]);

  const selectRange = useCallback((fromId: string, toId: string) => {
    const ids = selectableIdsRef.current;
    if (selectionMode === 'none' || !ids.includes(toId)) return;
    keyboardRangeBaseRef.current = null;
    const resolvedFromId = ids.includes(fromId)
      ? fromId
      : activeIdRef.current && ids.includes(activeIdRef.current)
        ? activeIdRef.current
        : toId;
    setAnchor(toId, 'range');
    if (selectionMode === 'single') {
      commitSelection(new Set([toId]), 'range');
      return;
    }
    const from = ids.indexOf(resolvedFromId);
    const to = ids.indexOf(toId);
    if (from === -1 || to === -1) {
      commitSelection(new Set([toId]), 'range');
    } else {
      const next = new Set(selectedIdsRef.current);
      for (const id of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(id);
      commitSelection(next, 'range');
    }
  }, [commitSelection, selectionMode, setAnchor]);

  useEffect(() => {
    const allowed = new Set(selectableIds);
    if (keyboardRangeBaseRef.current) {
      keyboardRangeBaseRef.current = new Set(Array.from(keyboardRangeBaseRef.current).filter((id) => allowed.has(id)));
    }
    const pruned = new Set(Array.from(selectedIdsRef.current).filter((id) => allowed.has(id)));
    if (!setsEqual(pruned, selectedIdsRef.current)) commitSelection(pruned, 'items-changed');
    const active = activeIdRef.current;
    if (active && !allowed.has(active)) {
      // Dropped once: a controller that keeps the item active (still open beside the list) is not told again on
      // every list change, which would set its state on each render.
      if (droppedActiveIdRef.current !== active) {
        droppedActiveIdRef.current = active;
        setActive(null, 'items-changed');
      }
    } else {
      droppedActiveIdRef.current = null;
    }
    if (anchorIdRef.current && !allowed.has(anchorIdRef.current)) {
      setAnchor(null, 'items-changed');
    }
  }, [commitSelection, selectableIds, setActive, setAnchor]);

  const pendingRevealRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (pendingRevealRef.current !== null) cancelAnimationFrame(pendingRevealRef.current);
  }, []);
  const focusItem = useCallback((id: string) => {
    if (pendingRevealRef.current !== null) {
      cancelAnimationFrame(pendingRevealRef.current);
      pendingRevealRef.current = null;
    }
    const find = () => {
      const nodes = containerRef.current?.querySelectorAll<HTMLElement>(`[${COLLECTION_ITEM_ATTRIBUTE}]`);
      return nodes ? Array.from(nodes).find(
        (candidate) => candidate.getAttribute(COLLECTION_ITEM_ATTRIBUTE) === id && isInteractionElementVisible(candidate),
      ) ?? null : null;
    };
    const focus = (node: HTMLElement) => {
      node.focus({ preventScroll: true });
      node.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    };
    const node = find();
    if (node) { focus(node); return; }
    // A view that draws only the items on screen: ask it to draw this one, then focus it once it is there.
    // Another focus, the active item moving on, or the person putting focus somewhere else (a field, another
    // surface) drops the wait.
    if (!revealItemRef.current || typeof requestAnimationFrame !== 'function') return;
    // Focus is read in the page and, for a view drawn in a shadow root, inside that root too: the page only sees
    // the root's host there.
    const ownerDocument = containerRef.current?.ownerDocument;
    const root = containerRef.current?.getRootNode();
    const focusPlace = () => [
      ownerDocument?.activeElement ?? null,
      root && root !== ownerDocument && 'activeElement' in root ? (root as ShadowRoot).activeElement : null,
    ] as const;
    const before = focusPlace();
    revealItemRef.current(id);
    let frames = REVEAL_FOCUS_FRAMES;
    const retry = () => {
      pendingRevealRef.current = null;
      if (activeIdRef.current !== id) return;
      const now = focusPlace();
      if ((now[0] && now[0] !== before[0] && now[0] !== ownerDocument?.body) || (now[1] && now[1] !== before[1])) return;
      const revealed = find();
      if (revealed) { focus(revealed); return; }
      if (--frames > 0) pendingRevealRef.current = requestAnimationFrame(retry);
    };
    pendingRevealRef.current = requestAnimationFrame(retry);
  }, []);

  const focusPointerItem = useCallback((id: string) => {
    setActive(id, 'activate');
    focusItem(id);
  }, [focusItem, setActive]);

  const selectPointerRange = useCallback((id: string) => {
    const rangeAnchor = anchorIdRef.current ?? activeIdRef.current ?? id;
    const ids = selectableIdsRef.current;
    const from = ids.indexOf(rangeAnchor);
    const to = ids.indexOf(id);
    const range = new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
    const base = keyboardRangeBaseRef.current ?? new Set(Array.from(selectedIdsRef.current).filter((selected) => !range.has(selected)));
    keyboardRangeBaseRef.current = base;
    setAnchor(rangeAnchor, 'range');
    replaceRange(rangeAnchor, id, 'range');
    focusPointerItem(id);
  }, [focusPointerItem, replaceRange, setAnchor]);

  const moveActive = useCallback((direction: CollectionNavigationDirection, extend = false) => {
    const ids = selectableIdsRef.current;
    // An empty list may still lead somewhere through the resolver (items that left it).
    if (ids.length === 0 && (extend || !resolveNextIdRef.current)) return;
    const current = activeIdRef.current;
    const forward = direction === 'next' || direction === 'down' || direction === 'right';
    // Range gestures follow the displayed order, independent of asymmetric grid geometry.
    let next = extend ? null : resolveNextIdRef.current?.({
      direction,
      currentId: current,
      items: itemsRef.current,
      orderedIds: ids,
    }) ?? null;
    if (next && !extend && next !== current && !ids.includes(next)
      && !itemsRef.current.some((item) => getIdRef.current(item) === next)) {
      // The resolver led to an item the list no longer shows (one the person visited that has since left it): it
      // becomes the active item without a row to focus, and the next step goes on from it through the resolver.
      keyboardRangeBaseRef.current = new Set();
      travelRef.current = forward ? 'next' : 'previous';
      droppedActiveIdRef.current = next;
      setAnchor(next, 'navigate');
      setActive(next, 'navigate', true);
      return;
    }
    const place = activePlaceRef.current;
    if (!next && current && place?.id === current && !ids.includes(current)) {
      // The active item left the list (it is still open beside it): the nearest item still listed that way.
      const present = new Set(ids);
      const at = place.ids.indexOf(current);
      const way = forward ? place.ids.slice(at + 1) : place.ids.slice(0, at).reverse();
      next = way.find((id) => present.has(id)) ?? null;
    }
    if (!next) {
      const currentIndex = current ? ids.indexOf(current) : -1;
      const nextIndex = currentIndex === -1
        ? forward ? 0 : ids.length - 1
        : Math.min(ids.length - 1, Math.max(0, currentIndex + (forward ? 1 : -1)));
      next = ids[nextIndex] ?? null;
    }
    if (!next || next === current) return;
    const stableAnchor = anchorIdRef.current ?? current ?? next;
    if (extend) {
      keyboardRangeBaseRef.current ??= new Set(
        Array.from(selectedIdsRef.current).filter((id) => id !== stableAnchor),
      );
      if (!anchorIdRef.current) {
        setAnchor(stableAnchor, 'range');
      }
      replaceRange(stableAnchor, next, 'range');
    } else {
      keyboardRangeBaseRef.current = new Set();
      setAnchor(next, 'navigate');
    }
    // Set before the change is reported, so the page reads the way of this very move (a wrap included).
    travelRef.current = forward ? 'next' : 'previous';
    setActive(next, extend ? 'range' : 'navigate');
    const nextId = next;
    requestAnimationFrame(() => focusItem(nextId));
  }, [focusItem, replaceRange, setActive, setAnchor]);

  const keyboard = useMemo<CollectionKeyboardShortcuts>(
    () => ({ ...DEFAULT_SHORTCUTS, ...(shortcutOverrides || {}) }),
    [shortcutOverrides],
  );
  const keyDefinitions = useMemo<ShortcutDefinition[]>(() => {
    const definitions: ShortcutDefinition[] = [];
    const add = (
      id: string,
      label: string,
      keys: string | string[] | false,
      onTrigger: () => void,
    ) => {
      if (!keys) return;
      definitions.push({ id, label, keys, onTrigger });
    };
    const extendRight = filterShortcutKeys(keyboard.extendNext, (key) => key.toLowerCase().endsWith('arrowright'));
    const extendDown = filterShortcutKeys(keyboard.extendNext, (key) => !key.toLowerCase().endsWith('arrowright'));
    const extendLeft = filterShortcutKeys(keyboard.extendPrevious, (key) => key.toLowerCase().endsWith('arrowleft'));
    const extendUp = filterShortcutKeys(keyboard.extendPrevious, (key) => !key.toLowerCase().endsWith('arrowleft'));
    // An empty collection has nothing to dismiss. Let the enclosing surface
    // own Escape (for example Desktop's final Inbox navigation layer).
    // Bound only while something is selected, so the engine clears it whether or not a selected item is drawn.
    if (selectedIds.size > 0 && keyboard.clear) {
      definitions.push({ id: 'collection.clear', label: 'Clear selection', keys: keyboard.clear, onTrigger: clear, whileSelected: true });
    }
    add('collection.select-all', 'Select all visible items', selectionMode === 'none' ? false : keyboard.selectAll, selectAll);
    add('collection.toggle', 'Toggle active item', selectionMode === 'none' ? false : keyboard.toggle, () => {
      const id = activeIdRef.current ?? anchorIdRef.current;
      if (id) toggle(id);
    });
    add('collection.extend-down', 'Extend selection down', selectionMode !== 'multiple' ? false : extendDown, () => moveActive('down', true));
    add('collection.extend-right', 'Extend selection right', selectionMode !== 'multiple' ? false : extendRight, () => moveActive('right', true));
    add('collection.extend-up', 'Extend selection up', selectionMode !== 'multiple' ? false : extendUp, () => moveActive('up', true));
    add('collection.extend-left', 'Extend selection left', selectionMode !== 'multiple' ? false : extendLeft, () => moveActive('left', true));
    add('collection.next', 'Next item', keyboard.next, () => moveActive('next'));
    add('collection.previous', 'Previous item', keyboard.previous, () => moveActive('previous'));
    add('collection.up', 'Move up', keyboard.up, () => moveActive('up'));
    add('collection.down', 'Move down', keyboard.down, () => moveActive('down'));
    add('collection.left', 'Move left', keyboard.left, () => moveActive('left'));
    add('collection.right', 'Move right', keyboard.right, () => moveActive('right'));
    add('collection.activate', 'Open active item', keyboard.activate, () => {
      const id = activeIdRef.current ?? selectableIdsRef.current[0];
      if (id) activate(id);
    });
    return definitions;
  }, [activate, clear, keyboard, moveActive, selectAll, selectedIds.size, selectionMode, toggle]);
  const isAvailable = useCallback(() => isInteractionElementVisible(containerRef.current), []);
  useEffect(() => {
    const owner = shortcutCollectionOwnerRef.current!;
    const container = containerElement;
    const view = container?.ownerDocument.defaultView ?? null;
    const Observer = view?.MutationObserver;
    // The check reads every ancestor's computed style, which lays the page out at once. An ancestor's `style` changes on
    // every frame of a move (the root's viewport and notice variables while a phone keyboard rides), so the check waits
    // for that frame to be drawn and runs once for all the changes in it, never in the middle of the page's own writes.
    // A key press reads `isAvailable` itself, so the collection never answers keys while hidden in between.
    let frame = 0;
    let timer = 0;
    const check = () => {
      frame = 0;
      timer = 0;
      if (!isAvailable()) releaseShortcutCollection(owner);
    };
    const observer = Observer && view ? new Observer(() => {
      if (frame || timer) return;
      if (typeof view.requestAnimationFrame === 'function') {
        frame = view.requestAnimationFrame(() => { frame = 0; timer = view.setTimeout(check, 0); });
      } else {
        timer = view.setTimeout(check, 0);
      }
    }) : null;
    let element: Element | null = container;
    while (element) {
      observer?.observe(element, { attributes: true, attributeFilter: ['hidden', 'inert', 'aria-hidden', 'style', 'class'] });
      const root: Node = element.getRootNode();
      element = element.parentElement ?? ('host' in root ? (root as ShadowRoot).host : null);
    }
    return () => {
      observer?.disconnect();
      if (frame) view?.cancelAnimationFrame(frame);
      if (timer) view?.clearTimeout(timer);
      releaseShortcutCollection(owner);
    };
  }, [containerElement, isAvailable]);

  useShortcuts(keyDefinitions, {
    enabled: enabled && bindKeyboardShortcuts,
    scope: shortcutScope,
    priority: shortcutPriority,
    collectionOwnerId: shortcutCollectionOwnerRef.current,
    isAvailable,
  });

  const activateCollectionShortcuts = useCallback(() => {
    activateShortcutCollection(shortcutCollectionOwnerRef.current!);
  }, []);

  // The marquee (drag from empty space) is the shared one the toolkit list uses too.
  const marquee = useMarqueeSelection({
    enabled: enabled && enableDragSelect && selectionMode === 'multiple',
    itemAttribute: COLLECTION_ITEM_ATTRIBUTE,
    isSelectable: (id) => selectableIdsRef.current.includes(id),
    onSelect: (ids) => {
      commitSelection(new Set(ids), 'drag');
      const last = ids[ids.length - 1] ?? null;
      setAnchor(last, 'drag');
    },
    onClear: clear,
    threshold: dragThreshold,
    interactiveSelector: INTERACTIVE_SELECTOR,
  });
  const dragRect = marquee.rect;
  const { armSuppressNextClick, onMouseDown: handleContainerMouseDown, onClickCapture: handleContainerClickCapture } = marquee;

  const onRowMouseDown = useCallback((id: string) => (event: ReactMouseEvent) => {
    if (!enabled || event.button !== 0 || event.shiftKey || !(event.metaKey || event.ctrlKey)) return;
    const target = event.target as HTMLElement | null;
    const interactiveTarget = target?.closest(INTERACTIVE_SELECTOR);
    if (interactiveTarget && interactiveTarget !== event.currentTarget) return;
    event.preventDefault();
    event.stopPropagation();
    toggle(id);
    focusPointerItem(id);
    armSuppressNextClick();
  }, [armSuppressNextClick, enabled, focusPointerItem, toggle]);

  const onCheckboxClick = useCallback((id: string) => (event: ReactMouseEvent) => {
    event.stopPropagation();
    if (!enabled) return;
    if (event.shiftKey && selectionMode === 'multiple') {
      selectPointerRange(id);
    } else {
      toggle(id);
      focusPointerItem(id);
    }
  }, [enabled, focusPointerItem, selectPointerRange, selectionMode, toggle]);

  const getRowProps = useCallback((id: string) => ({
    [COLLECTION_ITEM_ATTRIBUTE]: id,
    [LEGACY_ROW_ATTRIBUTE]: id,
  }), []);

  const longPress = useLongPressSelection((id) => {
    if (!enabled || selectionMode === 'none') return;
    activateCollectionShortcuts();
    toggle(id);
    focusPointerItem(id);
  });
  const getItemProps = useCallback((id: string) => ({
    ...(enableLongPressSelection ? longPress(id) : {}),
    [COLLECTION_ITEM_ATTRIBUTE]: id,
    [LEGACY_ROW_ATTRIBUTE]: id,
    tabIndex: activeIdRef.current === id || (!activeIdRef.current && selectableIdsRef.current[0] === id) ? 0 : -1,
    'aria-selected': selectedIdsRef.current.has(id),
    'aria-disabled': !selectableIdSetRef.current.has(id),
    'data-notis-active': (activeIdRef.current === id ? 'true' : 'false') as 'true' | 'false',
    onFocus: () => {
      activateCollectionShortcuts();
      setActive(id, 'activate');
    },
    onMouseDown: onRowMouseDown(id),
    onClick: (event: ReactMouseEvent) => {
      if (!enabled || event.defaultPrevented) return;
      if (!selectableIdsRef.current.includes(id)) return;
      const target = event.target as HTMLElement | null;
      const interactiveTarget = target?.closest(INTERACTIVE_SELECTOR);
      if (interactiveTarget && interactiveTarget !== event.currentTarget) return;
      if (event.shiftKey && selectionMode === 'multiple') {
        event.preventDefault();
        selectPointerRange(id);
        return;
      }
      if (event.metaKey || event.ctrlKey) return;
      if (clearSelectionOnPlainClick) clear();
      activate(id);
    },
    onKeyDown: (event: ReactKeyboardEvent) => {
      if (!enabled || event.key !== ' ' || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (selectionMode === 'none') activate(id);
      else toggle(id);
    },
  }), [activate, activateCollectionShortcuts, clear, clearSelectionOnPlainClick, enabled, enableLongPressSelection, longPress, onRowMouseDown, selectPointerRange, selectionMode, setActive, toggle]);

  const getCheckboxProps = useCallback((id: string) => ({
    isSelected: selectedIdsRef.current.has(id),
    disabled: !enabled || !selectableIdSetRef.current.has(id),
    onClick: onCheckboxClick(id),
  }), [enabled, onCheckboxClick]);

  const getSelectedItems = useCallback(() => getItemsForIds(selectedIdsRef.current), [getItemsForIds]);
  const travelDirection = useCallback(() => travelRef.current, []);
  const move = useCallback((direction: CollectionNavigationDirection) => moveActive(direction), [moveActive]);
  const isSelected = useCallback((id: string) => selectedIds.has(id), [selectedIds]);

  const actionContext = useMemo<CollectionActionContext<T>>(() => ({
    selectedIds: Array.from(selectedIds),
    selectedItems: getItemsForIds(selectedIds),
    clearSelection: clear,
  }), [clear, getItemsForIds, selectedIds]);
  const resolvedActions = useMemo<ResolvedCollectionAction[]>(() => actionDefinitions.map((action) => {
    const defaults = collectionActionDefaults(action.intent);
    const disabled = typeof action.disabled === 'function' ? action.disabled(actionContext) : action.disabled;
    const shortcut = action.shortcut === false ? undefined : action.shortcut ?? defaults.shortcut;
    return {
      id: action.id,
      label: action.label ?? defaults.label ?? action.id,
      icon: action.icon,
      shortcut,
      destructive: action.destructive ?? action.intent === 'delete',
      disabled: !enabled || disabled,
      pending: action.pending,
      onRun: () => { if (!enabled || disabled || action.pending) return; return action.onRun(actionContext); },
    };
  }), [actionContext, actionDefinitions, enabled]);

  // Optimistic filtering can remove the last selected row before a request settles.
  // Keep pending keys on the visible controller, independently of toolbar mounting.
  useShortcuts(resolvedActions.flatMap((action): ShortcutDefinition[] => (
    action.shortcut && (action.pending || action.disabled)
      ? [{ id: `collection.pending.${action.id}`, keys: action.shortcut, allowRepeat: true, onTrigger: () => undefined }]
      : []
  )), {
    enabled: bindKeyboardShortcuts && resolvedActions.some((action) => action.pending),
    scope: shortcutScope,
    priority: shortcutPriority + 25,
    collectionOwnerId: shortcutCollectionOwnerRef.current!,
    isAvailable,
  });

  const getActionBarProps = useCallback(() => ({
    selectedCount: selectedIds.size,
    actions: resolvedActions,
    collectionOwnerId: shortcutCollectionOwnerRef.current!,
    isAvailable,
    // Pending work may disable collection gestures but must retain its action keys.
    shortcutsEnabled: bindKeyboardShortcuts && (enabled || resolvedActions.some((action) => action.pending)),
    onClearSelection: enabled ? clear : undefined,
  }), [selectedIds.size, resolvedActions, isAvailable, enabled, bindKeyboardShortcuts, clear]);

  const getContainerProps = useCallback(() => ({
    ref: setContainerRef,
    onMouseDown: (event: ReactMouseEvent) => {
      activateCollectionShortcuts();
      handleContainerMouseDown(event);
    },
    onFocusCapture: activateCollectionShortcuts,
    onClickCapture: handleContainerClickCapture,
    style: { userSelect: 'none' as const },
  }), [activateCollectionShortcuts, handleContainerClickCapture, handleContainerMouseDown, setContainerRef]);

  return {
    selectedIds,
    selectedCount: selectedIds.size,
    activeId,
    anchorId,
    headId: activeId,
    lastClickedId: anchorId,
    dragRect,
    actions: resolvedActions,
    travelDirection,
    move,
    getActionBarProps,
    isSelected,
    getSelectedItems,
    setActive,
    activate,
    toggle,
    select,
    clear,
    selectAll,
    selectRange,
    onCheckboxClick,
    onRowMouseDown,
    getRowProps,
    getItemProps,
    getCheckboxProps,
    getContainerProps,
  };
}
