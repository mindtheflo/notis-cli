import { useEffect, useState } from 'react';

/** A phone's width (toolkit.css uses the same query): the comment bar leaves its card, a record opens as its own page. */
export const PHONE_WIDTH = '(max-width: 480px)';

export function phoneWidthNow(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.(PHONE_WIDTH).matches === true;
}

/** True at phone width while `active`, following the screen as it turns or a panel resizes. */
export function usePhoneWidth(active = true): boolean {
  const [phone, setPhone] = useState(phoneWidthNow);
  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(PHONE_WIDTH);
    const sync = () => setPhone(media.matches);
    sync();
    media.addEventListener?.('change', sync);
    return () => media.removeEventListener?.('change', sync);
  }, [active]);
  return active && phone;
}
