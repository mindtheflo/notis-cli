import { useEffect, useState } from 'react';
import { useIsoLayoutEffect } from '../util';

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

/**
 * On `<html>` while a phone record page is open (a record covering its list, with its own bar: Back, title, ⋯). The
 * host reads it to put away its own floating buttons over the Space (Back, Search, Share), so the record's bar is the
 * one way back (Flo, 2026-12-09, comment 2894fa3c: "I'm not fine with the two back buttons").
 */
export const PHONE_RECORD_PAGE_ATTRIBUTE = 'data-notis-record-page';

let recordPages = 0;

/** Marks `<html>` with PHONE_RECORD_PAGE_ATTRIBUTE while `on`; several open record pages share the mark. */
export function usePhoneRecordPage(on: boolean): void {
  useIsoLayoutEffect(() => {
    if (!on || typeof document === 'undefined') return undefined;
    recordPages += 1;
    document.documentElement.setAttribute(PHONE_RECORD_PAGE_ATTRIBUTE, '');
    return () => {
      recordPages = Math.max(0, recordPages - 1);
      if (!recordPages) document.documentElement.removeAttribute(PHONE_RECORD_PAGE_ATTRIBUTE);
    };
  }, [on]);
}
