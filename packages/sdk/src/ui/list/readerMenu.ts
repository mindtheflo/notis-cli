import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReaderAction } from './ListReader';

/**
 * Items a page inside a reader adds to the reader bar's More menu ("…"): the host's document page adds Version history
 * there, so a note or record opened in a Space (side peek, center peek, full page) lists it beside the Space's own
 * actions. Outside a reader the hook does nothing.
 */
type Register = (items: readonly ReaderAction[]) => () => void;

// Scoped to the reader drawing the page. A different or retained reader can still be open in the same window.
export const PhoneReaderContext = createContext(false);

export const ReaderMenuContext = createContext<Register | null>(null);

/** Adds `items` to the More menu of the reader this node renders in, while mounted. Pass a memoized array, or null. */
export function useReaderMenuItems(items: readonly ReaderAction[] | null): void {
  const register = useContext(ReaderMenuContext);
  useEffect(() => (register && items?.length ? register(items) : undefined), [register, items]);
}

/** The reader's side: the items its page added, newest registration last, and the register function to provide. */
export function useReaderMenuRegistry(): [readonly ReaderAction[], Register] {
  const entries = useRef(new Map<object, readonly ReaderAction[]>());
  const [items, setItems] = useState<readonly ReaderAction[]>([]);
  const register = useCallback<Register>((next) => {
    const token = {};
    const map = entries.current;
    const publish = () => {
      // One item per id: a page mounted twice (a remount during a swap) shows its item once.
      const byId = new Map<string, ReaderAction>();
      for (const list of map.values()) for (const item of list) byId.set(item.id, item);
      setItems([...byId.values()]);
    };
    map.set(token, next);
    publish();
    return () => { map.delete(token); publish(); };
  }, []);
  return [items, register];
}
