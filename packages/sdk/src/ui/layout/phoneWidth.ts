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

/** True on a web iPhone / iPod (Safari, Chrome, Home Screen PWA), outside native iOS and Desktop Electron. */
export function isWebIPhoneNow(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as Window & {
    electronAPI?: { isElectron?: boolean };
    notisNative?: { isNativeIOS?: boolean };
  };
  if (win.electronAPI?.isElectron || win.notisNative?.isNativeIOS) return false;
  const ua = win.navigator?.userAgent ?? '';
  if (/iPad/i.test(ua)) return false;
  return /iPhone|iPod/i.test(ua);
}

/**
 * Hydration-safe web-iPhone check: starts `false` during SSR/hydration so server and initial client markup
 * match, then flips synchronously before paint via `useIsoLayoutEffect` so unfolded web iPhones (e.g. iPhone
 * Duo at 669–951 px) stay stacked without breaking narrow desktop or iPad split containers (LAY-243).
 */
export function useWebIPhone(): boolean {
  const [webIPhone, setWebIPhone] = useState(false);
  useIsoLayoutEffect(() => {
    setWebIPhone(isWebIPhoneNow());
  }, []);
  return webIPhone;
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
