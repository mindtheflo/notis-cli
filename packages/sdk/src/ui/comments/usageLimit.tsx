/**
 * A comment thread snoozed on a usage limit (NOT-504), drawn on its card in every comments list and in the open thread:
 *
 * - `UsageLimitStrip`: a compact amber strip, the same visual language as the Manager's snooze card. An hourglass and
 *   "Usage limit reached · Resets 14:20" (the viewer's own time; "Waiting for usage to come back" when the provider
 *   gave no reset), then a quieter line "{engine} is out of usage. Snoozed until the reset." with "· {n} held" while
 *   comments wait, then Resume now, Resume at reset (a toggle), Switch to Auto (only where the server allows it) and a
 *   quiet Stop. The actions wrap, so the strip fits a narrow Comments panel and a 390 px phone. Never red, never a
 *   spinner: a pressed action shows as pending on its own button until the host answers.
 * - `UsageLimitReplyNote`: one muted line above the reply box, "Your reply waits until {engine} is back at 14:20, or
 *   Resume now.", so a reply sent while snoozed is sent on purpose (it is held, then sent when the agent resumes).
 * - `usageLimitHeldReply`: whether a reply is one of those held, for its "Held until reset" label.
 */

import React, { useEffect, useRef, useState } from 'react';
import type { Locale } from '../../words';
import { Button } from '../blocks';
import { Icon } from '../icons';
import { Tooltip } from '../overlay';
import type { CommentRecord } from './commentModel';
import type { CommentWordKey } from './commentWords';
import type { UsageLimitAction, UsageLimitSnooze } from './usageLimitTypes';

type Say = (key: CommentWordKey, vars?: Readonly<Record<string, string | number>>) => string;
/** Runs one action on the thread; rejects when the host refused it. */
export type UsageLimitRun = (action: UsageLimitAction, autoResume?: boolean) => Promise<void>;

function stop(event: { stopPropagation(): void }) { event.stopPropagation(); }

/** The locale the reset time is written in: the viewer's own ("en-GB" writes 14:20) when it is the pane's language. */
function timeLocaleFor(locale: Locale): string {
  const own = typeof navigator !== 'undefined' && typeof navigator.language === 'string' ? navigator.language : '';
  return own && own.toLowerCase().split('-')[0] === locale ? own : locale;
}

function dayKey(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/**
 * The reset as the strip says it, in the viewer's time: "14:20" today, "Mon 14:20" within the week, "18 Dec, 14:20"
 * later. Null without a (valid) reset time. `timeLocale` and `timeZone` are test seams.
 */
export function formatUsageLimitReset(iso: string | null | undefined, locale: Locale,
  { now = Date.now(), timeLocale, timeZone }: { now?: number; timeLocale?: string; timeZone?: string } = {}): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const tag = timeLocale ?? timeLocaleFor(locale);
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', timeZone };
  if (dayKey(at, timeZone) === dayKey(new Date(now), timeZone)) return new Intl.DateTimeFormat(tag, time).format(at);
  const within = at.getTime() - now < 6 * 86_400_000 && at.getTime() > now;
  return new Intl.DateTimeFormat(tag, within ? { ...time, weekday: 'short' } : { ...time, day: 'numeric', month: 'short' }).format(at);
}

const LEVEL_WORD: Readonly<Record<string, CommentWordKey>> = { low: 'runtimeModeLow', medium: 'runtimeModeMedium', high: 'runtimeModeHigh' };

/** "High", "Élevé": the intelligence level in the words of the agent's runtime card; the raw value otherwise. */
export function usageLimitLevel(say: Say, intelligence: string | null | undefined): string {
  const value = (intelligence ?? '').trim().toLowerCase();
  const key = LEVEL_WORD[value];
  if (key) return say(key);
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : '';
}

/** "Continues on Codex · High": where Switch to Auto would continue, or null when the server named nowhere. */
export function usageLimitSwitchHint(say: Say, snooze: UsageLimitSnooze): string | null {
  const candidate = snooze.fallback_candidate;
  if (!candidate) return null;
  const engine = candidate.engine_label || candidate.harness || candidate.provider;
  if (!engine) return null;
  const level = usageLimitLevel(say, candidate.intelligence || snooze.intelligence);
  return level ? say('usageLimitContinuesOn', { engine, level }) : engine;
}

/** "Usage limit reached · Resets 14:20", or "· Waiting for usage to come back" without a reset time. */
export function usageLimitHeadline(say: Say, snooze: UsageLimitSnooze, locale: Locale,
  options?: Parameters<typeof formatUsageLimitReset>[2]): string {
  const time = formatUsageLimitReset(snooze.reset_at, locale, options);
  return `${say('usageLimitTitle')} · ${time ? say('usageLimitResets', { time }) : say('usageLimitWaiting')}`;
}

/**
 * Whether `comment` is a reply held while the thread is snoozed (sent when the agent resumes): the person's own words
 * (no agent), still there, while something is held. A held comment the server lists names it by its record key
 * (`comment_record_key`), the decisive key when present; else by its id (`id`, `interaction_id`) or its words within
 * its own thread (`comment_root_id`). Without a list, any such reply written since the snooze began.
 */
export function usageLimitHeldReply(snooze: UsageLimitSnooze | null | undefined, comment: CommentRecord): boolean {
  if (!snooze || snooze.queued_count <= 0 || comment.agent || comment.status === 'Deleted') return false;
  if (snooze.queued_messages) {
    const held = snooze.queued_messages.filter(item => (item.kind ?? 'comment') === 'comment');
    const words = comment.body.trim();
    const root = comment.thread || comment.id || comment.recordKey;
    return held.some((item) => {
      if (item.comment_record_key) return item.comment_record_key === comment.recordKey;
      if (item.id === comment.recordKey || item.interaction_id === comment.recordKey) return true;
      if (item.comment_root_id && root && item.comment_root_id !== root) return false;
      return Boolean(words) && typeof item.text === 'string' && item.text.trim() === words;
    });
  }
  const since = Date.parse(snooze.snoozed_at);
  const at = Date.parse(comment.createdAt ?? '');
  return Number.isFinite(since) && Number.isFinite(at) && at >= since;
}

/** One action at a time: the pressed one shows as pending, a refusal says so in place. */
function useUsageLimitRun(run: UsageLimitRun | null) {
  const [pending, setPending] = useState<UsageLimitAction | null>(null);
  const [failed, setFailed] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const press = async (action: UsageLimitAction, autoResume?: boolean): Promise<boolean> => {
    if (!run || pending) return false;
    setPending(action);
    setFailed(false);
    try {
      await run(action, autoResume);
      return true;
    } catch {
      if (live.current) setFailed(true);
      return false;
    } finally {
      if (live.current) setPending(null);
    }
  };
  return { pending, failed, press };
}

/** The strip's own rules: a pane in the host's shadow root and a card in the page both read them. */
export const USAGE_LIMIT_CSS = `
.nui-usage-limit { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 8px 10px; border-radius: 8px; background: hsl(var(--foreground) / .04); }
.nui-usage-limit-head { display: inline-flex; align-self: flex-start; align-items: flex-start; gap: 6px; max-width: 100%; margin: 0; padding: 2px 8px; border-radius: 6px; background: rgb(245 158 11 / .16); color: #92400e; font-size: 12px; line-height: 16px; font-weight: 500; overflow-wrap: anywhere; }
:is(.dark, [data-notis-theme="dark"]) .nui-usage-limit-head, :host([data-notis-theme="dark"]) .nui-usage-limit-head { color: #fbbf24; }
.nui-usage-limit-head > .nui-icon { flex: none; width: 14px; height: 14px; margin-top: 1px; }
.nui-usage-limit-body, .nui-usage-limit-reply { margin: 0; color: hsl(var(--muted-foreground)); font-size: 12px; line-height: 16px; overflow-wrap: anywhere; }
.nui-usage-limit-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.nui-usage-limit-actions > .nui-btn { flex: 0 1 auto; min-width: 0; max-width: 100%; height: auto; min-height: 28px; white-space: normal; text-align: start; }
.nui-usage-limit-actions > .nui-btn[data-action="cancel"] { margin-inline-start: auto; color: hsl(var(--muted-foreground)); }
.nui-usage-limit-actions > .nui-btn[aria-busy="true"] { opacity: .7; cursor: progress; }
.nui-usage-limit-error { display: flex; align-items: center; gap: 4px; margin: 0; color: hsl(var(--foreground)); font-size: 12px; line-height: 16px; }
.nui-usage-limit-reply { margin-bottom: 2px; }
.nui-usage-limit-link { display: inline; padding: 0; border: 0; background: none; font: inherit; color: hsl(var(--foreground)); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
.nui-usage-limit-link:disabled { opacity: .6; cursor: progress; }
.nui-usage-limit-held { flex: none; margin-inline-start: 6px; color: hsl(var(--muted-foreground)); font-size: inherit; }
@media (max-width: 1023px) {
  .nui-usage-limit-head, .nui-usage-limit-body, .nui-usage-limit-reply, .nui-usage-limit-error { font-size: 13px; line-height: 18px; }
  .nui-usage-limit-actions > .nui-btn { min-height: 44px; padding: 0 14px; font-size: 15px; }
}
`;

export interface UsageLimitStripProps {
  snooze: UsageLimitSnooze;
  say: Say;
  locale: Locale;
  /** The host's action on this thread; null: the strip only says what happened. */
  run: UsageLimitRun | null;
  /** Test seams for the reset time. */
  now?: number;
  timeLocale?: string;
  timeZone?: string;
}

/** The amber strip on a snoozed comment thread's card. */
export function UsageLimitStrip({ snooze, say, locale, run, now, timeLocale, timeZone }: UsageLimitStripProps) {
  const { pending, failed, press } = useUsageLimitRun(run);
  // Resume at reset moves at once; the next read of the marks says what the server kept.
  const [autoResume, setAutoResume] = useState(snooze.auto_resume);
  useEffect(() => { setAutoResume(snooze.auto_resume); }, [snooze.auto_resume]);
  const headline = usageLimitHeadline(say, snooze, locale, { now, timeLocale, timeZone });
  const hint = snooze.can_switch_to_auto ? usageLimitSwitchHint(say, snooze) : null;
  const busy = (action: UsageLimitAction) => (pending === action ? 'true' : undefined);
  const toggle = async () => {
    const next = !autoResume;
    setAutoResume(next);
    if (!await press('toggle_auto_resume', next)) setAutoResume(!next);
  };
  const switchLabel = say('usageLimitSwitchAuto');
  return (
    <div className="nui-usage-limit" data-part="usage-limit" role="group" aria-label={say('usageLimitTitle')}
      onClick={stop} onKeyDown={stop}>
      <style>{USAGE_LIMIT_CSS}</style>
      <p className="nui-usage-limit-head" data-part="usage-limit-head" data-tone="warning">
        <Icon name="hourglass" /><span>{headline}</span>
      </p>
      <p className="nui-usage-limit-body" data-part="usage-limit-body">
        {say('usageLimitBody', { engine: snooze.engine_label })}
        {snooze.queued_count > 0 ? <span data-part="usage-limit-held">{` · ${say('usageLimitHeld', { n: snooze.queued_count })}`}</span> : null}
      </p>
      {run ? (
        <div className="nui-usage-limit-actions" data-part="usage-limit-actions">
          <Button size="sm" data-action="resume_now" aria-busy={busy('resume_now')} disabled={Boolean(pending)}
            onClick={() => void press('resume_now')}>{say('usageLimitResumeNow')}</Button>
          <Button size="sm" pressed={autoResume} data-action="toggle_auto_resume" aria-busy={busy('toggle_auto_resume')}
            disabled={Boolean(pending)} onClick={() => void toggle()}>{say('usageLimitAutoResume')}</Button>
          {snooze.can_switch_to_auto ? (
            <Tooltip label={hint ?? switchLabel} disabled={!hint}>
              <Button size="sm" data-action="switch_to_auto" data-hint={hint ?? undefined} aria-busy={busy('switch_to_auto')}
                aria-label={hint ? `${switchLabel}, ${hint}` : undefined} disabled={Boolean(pending)}
                onClick={() => void press('switch_to_auto')}>{switchLabel}</Button>
            </Tooltip>
          ) : null}
          <Button size="sm" variant="ghost" data-action="cancel" aria-busy={busy('cancel')} disabled={Boolean(pending)}
            onClick={() => void press('cancel')}>{say('usageLimitStop')}</Button>
        </div>
      ) : null}
      {failed ? (
        <p className="nui-usage-limit-error" data-part="usage-limit-error" role="alert">
          <Icon name="info" />{say('usageLimitFailed')}
        </p>
      ) : null}
    </div>
  );
}

export interface UsageLimitReplyNoteProps {
  snooze: UsageLimitSnooze;
  say: Say;
  locale: Locale;
  run: UsageLimitRun | null;
  now?: number;
  timeLocale?: string;
  timeZone?: string;
}

/** Above a snoozed thread's reply box: the reply waits for the reset, or Resume now. */
export function UsageLimitReplyNote({ snooze, say, locale, run, now, timeLocale, timeZone }: UsageLimitReplyNoteProps) {
  const { pending, failed, press } = useUsageLimitRun(run);
  const time = formatUsageLimitReset(snooze.reset_at, locale, { now, timeLocale, timeZone });
  const sentence = time ? say('usageLimitReplyWaitsAt', { engine: snooze.engine_label, time })
    : say('usageLimitReplyWaits', { engine: snooze.engine_label });
  const [before, after = ''] = sentence.split('{resume}');
  const resume = say('usageLimitResumeNow');
  return (
    <p className="nui-usage-limit-reply" data-part="usage-limit-reply" onClick={stop} onKeyDown={stop}>
      {before}
      {run ? (
        <button type="button" className="nui-usage-limit-link" data-action="resume_now" aria-busy={pending ? 'true' : undefined}
          disabled={Boolean(pending)} onClick={() => void press('resume_now')}>{resume}</button>
      ) : resume}
      {after}
      {failed ? <span role="alert">{` ${say('usageLimitFailed')}`}</span> : null}
    </p>
  );
}
