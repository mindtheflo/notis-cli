import { dom } from '../testDom';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { fillWords, pick, type Locale } from '../../words';
import type { CommentRecord } from './commentModel';
import { COMMENT_WORDS, type CommentWordKey } from './commentWords';
import { commentThreadMarks, setCommentThreadMarks, setCommentUsageLimitAction, useCommentUsageLimitAction } from './hostPanel';
import {
  formatUsageLimitReset, usageLimitHeadline, usageLimitHeldReply, usageLimitLevel, usageLimitSwitchHint, UsageLimitReplyNote,
  UsageLimitStrip, type UsageLimitRun,
} from './usageLimit';
import { usageLimitSnoozeOf, type UsageLimitAction, type UsageLimitSnooze } from './usageLimitTypes';
import * as ui from '..';

const doc = dom.window.document;

const sayIn = (locale: Locale) => (key: CommentWordKey, vars?: Readonly<Record<string, string | number>>) =>
  pick(vars ? fillWords(COMMENT_WORDS[key], vars) : COMMENT_WORDS[key], locale);

const NOW = Date.parse('2026-12-13T11:00:00Z');
const TIME = { now: NOW, timeLocale: 'en-GB', timeZone: 'UTC' };

const SNOOZE: UsageLimitSnooze = {
  status: 'snoozed', provider: 'anthropic', harness: 'claude_code', engine_label: 'Claude Code', model: null, intelligence: 'high',
  quota_kind: 'session', snoozed_at: '2026-12-13T10:00:00Z', reset_at: '2026-12-13T14:20:00Z', next_check_at: null,
  auto_resume: true, can_switch_to_auto: true,
  fallback_candidate: { provider: 'openai', harness: 'codex', intelligence: 'medium', engine_label: 'Codex' },
  routing_pinned: true, queued_count: 2, reason: null, thread_id: 'thread-1',
};

let root: Root | null = null;
async function mount(node: ReactNode): Promise<HTMLElement> {
  if (root) await act(async () => { root!.unmount(); });
  doc.body.innerHTML = '<div id="host"></div>';
  const host = doc.getElementById('host')!;
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  return host;
}
async function click(element: Element) {
  await act(async () => { (element as HTMLElement).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
}
const action = (host: Element, name: UsageLimitAction) => host.querySelector(`[data-action="${name}"]`) as HTMLButtonElement | null;

test('a pause moves a thread to Later, Back to Focus keeps the pause, and neither state counts as Running', () => {
  setCommentThreadMarks({ later: ['a', 'c'], running: ['b', 'c'], snoozed: { c: SNOOZE } });
  const marks = commentThreadMarks()!;
  assert.deepEqual([...marks.later].sort(), ['a', 'c'], 'snoozed threads show under Later');
  assert.deepEqual([...marks.running], ['b'], 'and never under Running');
  assert.equal(marks.snoozed!.c!.engine_label, 'Claude Code');
  // The same marks read again (a new object) keep the store as it is; a snooze that changed is heard.
  setCommentThreadMarks({ later: ['a', 'c'], running: ['b', 'c'], snoozed: { c: { ...SNOOZE } } });
  assert.equal(commentThreadMarks(), marks);
  setCommentThreadMarks({ later: ['a'], running: ['b', 'c'], snoozed: { c: SNOOZE } });
  const restored = commentThreadMarks()!;
  assert.deepEqual([...restored.later], ['a']);
  assert.deepEqual([...restored.running], ['b']);
  assert.equal(restored.snoozed!.c, SNOOZE);
  setCommentThreadMarks({ later: ['a'], running: ['b'], snoozed: { c: { ...SNOOZE, auto_resume: false } } });
  assert.notEqual(commentThreadMarks(), restored);
  assert.equal(commentThreadMarks()!.snoozed!.c!.auto_resume, false);
  // A host that sends no snoozes (an older server) still works.
  setCommentThreadMarks({ later: [], running: ['b'] });
  assert.deepEqual(commentThreadMarks()!.snoozed, {});
  setCommentThreadMarks(null);
  assert.equal(commentThreadMarks(), null);
});

test('the usage-limit action store and the public exports', async () => {
  const seen: Array<ReturnType<typeof useCommentUsageLimitAction>> = [];
  function Probe() { seen.push(useCommentUsageLimitAction()); return null; }
  await mount(<Probe />);
  assert.equal(seen.at(-1), null);
  const run = async () => undefined;
  await act(async () => { setCommentUsageLimitAction(run); });
  assert.equal(seen.at(-1), run);
  await act(async () => { setCommentUsageLimitAction(null); });
  assert.equal(seen.at(-1), null);
  for (const name of ['setCommentUsageLimitAction', 'useCommentUsageLimitAction', 'UsageLimitStrip', 'usageLimitSnoozeOf', 'usageLimitSnoozesOf']) {
    assert.equal(typeof (ui as Record<string, unknown>)[name], 'function', name);
  }
});

test('the reset reads in the viewer\'s own time: today, within the week, later; none without a valid time', () => {
  assert.equal(formatUsageLimitReset('2026-12-13T14:20:00Z', 'en', TIME), '14:20');
  assert.equal(formatUsageLimitReset('2026-12-13T14:20:00Z', 'fr', { ...TIME, timeLocale: 'fr-FR' }), '14:20');
  assert.match(formatUsageLimitReset('2026-12-13T14:20:00Z', 'en', { ...TIME, timeLocale: 'en-US' })!, /^2:20\sPM$/);
  assert.match(formatUsageLimitReset('2026-12-15T09:05:00Z', 'en', TIME)!, /^Tue,? 0?9:05$/);
  assert.match(formatUsageLimitReset('2026-12-15T09:05:00Z', 'fr', { ...TIME, timeLocale: 'fr-FR' })!, /^mar\.? 0?9:05$/);
  assert.match(formatUsageLimitReset('2027-01-02T09:05:00Z', 'en', TIME)!, /2 Jan/);
  assert.equal(formatUsageLimitReset(null, 'en', TIME), null);
  assert.equal(formatUsageLimitReset('soon', 'en', TIME), null);
});

test('the headline, the level and the Switch to Auto hint, in English and French', () => {
  const en = sayIn('en');
  const fr = sayIn('fr');
  assert.equal(usageLimitHeadline(en, SNOOZE, 'en', TIME), 'Usage limit reached · Resets 14:20');
  assert.equal(usageLimitHeadline(fr, SNOOZE, 'fr', { ...TIME, timeLocale: 'fr-FR' }), 'Limite d’utilisation atteinte · Reprise à 14:20');
  assert.equal(usageLimitHeadline(en, { ...SNOOZE, reset_at: null }, 'en', TIME), 'Usage limit reached · Waiting for usage to come back');
  assert.equal(usageLimitHeadline(fr, { ...SNOOZE, reset_at: null }, 'fr', TIME), 'Limite d’utilisation atteinte · En attente du retour de l’utilisation');
  assert.equal(usageLimitLevel(en, 'high'), 'High');
  // The words of the agent's runtime card, not new ones.
  assert.equal(usageLimitLevel(fr, 'low'), COMMENT_WORDS.runtimeModeLow.fr);
  assert.equal(usageLimitLevel(fr, 'medium'), COMMENT_WORDS.runtimeModeMedium.fr);
  assert.equal(usageLimitLevel(fr, 'high'), COMMENT_WORDS.runtimeModeHigh.fr);
  assert.equal(usageLimitSwitchHint(en, SNOOZE), 'Continues on Codex · Medium');
  assert.equal(usageLimitSwitchHint(fr, SNOOZE), `Continue sur Codex · ${COMMENT_WORDS.runtimeModeMedium.fr}`);
  assert.equal(usageLimitSwitchHint(en, { ...SNOOZE, fallback_candidate: { provider: 'openai' } }), 'Continues on openai · High',
    'no level on the candidate: the snoozed thread\'s own');
  assert.equal(usageLimitSwitchHint(en, { ...SNOOZE, fallback_candidate: null }), null);
});

test('the strip on a snoozed card: amber head, the quiet line with what is held, four actions that wrap, never red, never a spinner', async () => {
  const host = await mount(<UsageLimitStrip snooze={SNOOZE} say={sayIn('en')} locale="en" run={async () => undefined} {...TIME} />);
  const strip = host.querySelector('[data-part="usage-limit"]')!;
  assert.equal(strip.getAttribute('role'), 'group');
  assert.equal(strip.getAttribute('aria-label'), 'Usage limit reached');
  assert.equal(strip.querySelector('[data-part="usage-limit-head"]')!.textContent, 'Usage limit reached · Resets 14:20');
  assert.ok(strip.querySelector('[data-part="usage-limit-head"] svg.nui-icon'), 'the hourglass');
  assert.equal(strip.querySelector('[data-part="usage-limit-body"]')!.textContent, 'Claude Code is out of usage. Snoozed until the reset. · 2 held');
  assert.deepEqual([...strip.querySelectorAll('[data-action]')].map(button => [button.getAttribute('data-action'), button.textContent]), [
    ['resume_now', 'Resume now'], ['toggle_auto_resume', 'Resume at reset'], ['switch_to_auto', 'Switch to Auto'], ['cancel', 'Stop'],
  ]);
  assert.equal(action(strip, 'toggle_auto_resume')!.getAttribute('aria-pressed'), 'true', 'Resume at reset reflects auto_resume');
  assert.equal(action(strip, 'switch_to_auto')!.getAttribute('data-hint'), 'Continues on Codex · Medium');
  assert.equal(action(strip, 'switch_to_auto')!.getAttribute('aria-label'), 'Switch to Auto, Continues on Codex · Medium');
  assert.equal(action(strip, 'cancel')!.getAttribute('data-variant'), 'ghost', 'Stop is quiet');
  const css = strip.querySelector('style')!.textContent!;
  assert.match(css, /\.nui-usage-limit-actions \{[^}]*flex-wrap: wrap/, 'the actions wrap in a narrow panel and at 390 px');
  assert.match(css, /\.nui-usage-limit-head \{[^}]*background: rgb\(245 158 11 \/ \.16\); color: #92400e/, 'amber-500/16 and amber-800, as the Manager');
  assert.match(css, /:host\(\[data-notis-theme="dark"\]\) \.nui-usage-limit-head \{ color: #fbbf24; \}/, 'amber-400 in dark mode');
  assert.match(css, /@media \(max-width: 1023px\) \{[^}]*font-size: 13px[^}]*\}\s*\.nui-usage-limit-actions > \.nui-btn \{ min-height: 44px/, 'phone sizes');
  assert.doesNotMatch(css, /destructive|danger|spin|animation/);
  // French.
  const fr = await mount(<UsageLimitStrip snooze={{ ...SNOOZE, reset_at: null, queued_count: 0, can_switch_to_auto: false, auto_resume: false }}
    say={sayIn('fr')} locale="fr" run={async () => undefined} {...TIME} />);
  assert.equal(fr.querySelector('[data-part="usage-limit-head"]')!.textContent, 'Limite d’utilisation atteinte · En attente du retour de l’utilisation');
  assert.equal(fr.querySelector('[data-part="usage-limit-body"]')!.textContent, 'Claude Code n’a plus d’utilisation. En veille jusqu’à la reprise.');
  assert.deepEqual([...fr.querySelectorAll('[data-action]')].map(button => button.textContent),
    ['Reprendre maintenant', 'Reprendre à la réinitialisation', 'Arrêter'], 'no Switch to Auto where the server does not allow it');
  assert.equal(action(fr, 'toggle_auto_resume')!.getAttribute('aria-pressed'), 'false');
  assert.equal(fr.querySelector('[data-part="usage-limit-held"]'), null);
  // Without a host action the strip only informs.
  const quiet = await mount(<UsageLimitStrip snooze={SNOOZE} say={sayIn('en')} locale="en" run={null} {...TIME} />);
  assert.ok(quiet.querySelector('[data-part="usage-limit-head"]'));
  assert.equal(quiet.querySelector('[data-action]'), null);
});

test('the strip\'s actions: one at a time, pending on the pressed button, Resume at reset moves at once and back when refused', async () => {
  const calls: Array<[UsageLimitAction, boolean | undefined]> = [];
  let settle: (() => void) | null = null;
  let refuse: ((error: Error) => void) | null = null;
  const run: UsageLimitRun = (name, autoResume) => {
    calls.push([name, autoResume]);
    return new Promise<void>((resolve, reject) => { settle = resolve; refuse = reject; });
  };
  const host = await mount(<UsageLimitStrip snooze={SNOOZE} say={sayIn('en')} locale="en" run={run} {...TIME} />);
  await click(action(host, 'resume_now')!);
  assert.deepEqual(calls, [['resume_now', undefined]]);
  assert.equal(action(host, 'resume_now')!.getAttribute('aria-busy'), 'true');
  assert.equal(action(host, 'cancel')!.disabled, true, 'one action at a time');
  assert.equal(action(host, 'cancel')!.getAttribute('aria-busy'), null);
  await act(async () => { settle!(); });
  assert.equal(action(host, 'resume_now')!.getAttribute('aria-busy'), null);
  assert.equal(action(host, 'cancel')!.disabled, false);
  // Resume at reset: off at once, with the new value; refused, it is on again and the strip says so.
  await click(action(host, 'toggle_auto_resume')!);
  assert.deepEqual(calls.at(-1), ['toggle_auto_resume', false]);
  assert.equal(action(host, 'toggle_auto_resume')!.getAttribute('aria-pressed'), 'false');
  await act(async () => { refuse!(new Error('refused')); });
  assert.equal(action(host, 'toggle_auto_resume')!.getAttribute('aria-pressed'), 'true');
  assert.equal(host.querySelector('[data-part="usage-limit-error"]')!.getAttribute('role'), 'alert');
  assert.match(host.querySelector('[data-part="usage-limit-error"]')!.textContent!, /That did not go through\. Try again\./);
  // Switch to Auto and Stop send their own action.
  await click(action(host, 'switch_to_auto')!);
  assert.deepEqual(calls.at(-1), ['switch_to_auto', undefined]);
  assert.equal(host.querySelector('[data-part="usage-limit-error"]'), null, 'a new try clears the word');
  await act(async () => { settle!(); });
  await click(action(host, 'cancel')!);
  assert.deepEqual(calls.at(-1), ['cancel', undefined]);
  await act(async () => { settle!(); });
});

test('the reply box line of a snoozed thread says the reply waits, with Resume now, in English and French', async () => {
  const calls: UsageLimitAction[] = [];
  const host = await mount(<UsageLimitReplyNote snooze={SNOOZE} say={sayIn('en')} locale="en"
    run={async name => { calls.push(name); }} {...TIME} />);
  const note = host.querySelector('[data-part="usage-limit-reply"]')!;
  assert.equal(note.textContent, 'Your reply waits until Claude Code is back at 14:20, or Resume now.');
  await click(note.querySelector('[data-action="resume_now"]')!);
  assert.deepEqual(calls, ['resume_now']);
  const fr = await mount(<UsageLimitReplyNote snooze={{ ...SNOOZE, reset_at: null }} say={sayIn('fr')} locale="fr" run={null} {...TIME} />);
  assert.equal(fr.querySelector('[data-part="usage-limit-reply"]')!.textContent, 'Ta réponse attend le retour de Claude Code, ou Reprendre maintenant.');
  const frAt = await mount(<UsageLimitReplyNote snooze={SNOOZE} say={sayIn('fr')} locale="fr" run={null} {...TIME} timeLocale="fr-FR" />);
  assert.equal(frAt.querySelector('[data-part="usage-limit-reply"]')!.textContent, 'Ta réponse attend le retour de Claude Code à 14:20, ou Reprendre maintenant.');
});

test('when server snooze status is resuming, strip and reply note lock actions and mark Resume now busy', async () => {
  const resuming = { ...SNOOZE, status: 'resuming' as const };
  const strip = await mount(<UsageLimitStrip snooze={resuming} say={sayIn('en')} locale="en" run={async () => undefined} {...TIME} />);
  assert.equal(action(strip, 'resume_now')!.getAttribute('aria-busy'), 'true');
  for (const name of ['resume_now', 'toggle_auto_resume', 'switch_to_auto', 'cancel'] as const) {
    assert.equal(action(strip, name)!.disabled, true, `${name} stays disabled while resuming`);
  }
  const note = await mount(<UsageLimitReplyNote snooze={resuming} say={sayIn('en')} locale="en" run={async () => undefined} {...TIME} />);
  const link = note.querySelector<HTMLButtonElement>('[data-action="resume_now"]')!;
  assert.equal(link.disabled, true);
  assert.equal(link.getAttribute('aria-busy'), 'true');
});

test('UsageLimitStrip and UsageLimitReplyNote share one in-flight action lock per snooze', async () => {
  const dispatched: UsageLimitAction[] = [];
  let finish: (() => void) | null = null;
  const run: UsageLimitRun = (name) => {
    dispatched.push(name);
    return new Promise<void>((resolve) => { finish = resolve; });
  };
  const shared = { ...SNOOZE, thread_id: 'thread-shared-lock', comment_root_ids: ['root-shared-1'] };
  const host = await mount(
    <>
      <UsageLimitStrip snooze={shared} say={sayIn('en')} locale="en" run={run} {...TIME} />
      <UsageLimitReplyNote snooze={shared} say={sayIn('en')} locale="en" run={run} {...TIME} />
    </>,
  );
  const stopBtn = host.querySelector<HTMLButtonElement>('[data-part="usage-limit-actions"] [data-action="cancel"]')!;
  const replyResumeBtn = host.querySelector<HTMLButtonElement>('[data-part="usage-limit-reply"] [data-action="resume_now"]')!;
  assert.equal(replyResumeBtn.disabled, false);

  await click(stopBtn);
  assert.deepEqual(dispatched, ['cancel']);
  assert.equal(replyResumeBtn.disabled, true, 'reply note Resume now must lock while strip Stop is in flight');
  assert.equal(replyResumeBtn.getAttribute('aria-busy'), null, 'reply note must not show resume_now busy during cancel');

  // Even a direct click while locked must not dispatch a second concurrent action.
  await click(replyResumeBtn);
  assert.deepEqual(dispatched, ['cancel']);

  await act(async () => { finish!(); });
  assert.equal(replyResumeBtn.disabled, false, 'reply note unlocks once Stop settles');

  // Adding another comment root to the same snoozed thread must NOT break the shared lock.
  const grown = { ...shared, comment_root_ids: ['root-shared-1', 'root-shared-2'] };
  await click(stopBtn);
  assert.deepEqual(dispatched, ['cancel', 'cancel']);
  await act(async () => {
    root!.render(
      <>
        <UsageLimitStrip snooze={grown} say={sayIn('en')} locale="en" run={run} {...TIME} />
        <UsageLimitReplyNote snooze={grown} say={sayIn('en')} locale="en" run={run} {...TIME} />
      </>,
    );
  });
  const grownReplyBtn = host.querySelector<HTMLButtonElement>('[data-part="usage-limit-reply"] [data-action="resume_now"]')!;
  assert.equal(grownReplyBtn.disabled, true, 'added comment root must preserve shared in-flight lock');
  await click(grownReplyBtn);
  assert.deepEqual(dispatched, ['cancel', 'cancel']);
  await act(async () => { finish!(); });
  assert.equal(grownReplyBtn.disabled, false);
});

test('a rejected toggle from an older snooze does not corrupt a newer snooze instance', async () => {
  let rejectOld: ((err: Error) => void) | null = null;
  const run: UsageLimitRun = () => new Promise<void>((_resolve, reject) => { rejectOld = reject; });
  const s1 = { ...SNOOZE, thread_id: 'thread-iso', snoozed_at: '2026-12-13T10:00:00Z', auto_resume: false };
  const s2 = { ...SNOOZE, thread_id: 'thread-iso', snoozed_at: '2026-12-13T11:00:00Z', auto_resume: true };
  const host = await mount(<UsageLimitStrip snooze={s1} say={sayIn('en')} locale="en" run={run} {...TIME} />);
  await click(action(host, 'toggle_auto_resume')!);
  assert.equal(action(host, 'toggle_auto_resume')!.getAttribute('aria-pressed'), 'true');
  // A fresh snooze instance replaces s1 before s1's toggle rejects.
  await act(async () => {
    root!.render(<UsageLimitStrip snooze={s2} say={sayIn('en')} locale="en" run={run} {...TIME} />);
  });
  assert.equal(action(host, 'toggle_auto_resume')!.getAttribute('aria-pressed'), 'true');
  assert.equal(action(host, 'toggle_auto_resume')!.disabled, false, 'new snooze must not inherit old snooze lock');
  await act(async () => { rejectOld!(new Error('old snooze gone')); });
  assert.equal(action(host, 'toggle_auto_resume')!.getAttribute('aria-pressed'), 'true',
    'rejected toggle from s1 must not flip s2 auto_resume to false');
  assert.equal(host.querySelector('[data-part="usage-limit-error"]'), null,
    'rejected toggle from s1 must not display an alert on s2');
});

test('Held until reset: the person\'s replies the server holds, by id or words, else those written since the snooze', () => {
  const reply = (over: Partial<CommentRecord>) => ({ recordKey: 'c9', body: 'Also fix the footer', createdAt: '2026-12-13T10:05:00Z',
    agent: null, status: 'Open', ...over }) as unknown as CommentRecord;
  assert.equal(usageLimitHeldReply(SNOOZE, reply({})), true, 'written since the snooze, something held');
  assert.equal(usageLimitHeldReply(SNOOZE, reply({ createdAt: '2026-12-13T09:00:00Z' })), false, 'written before');
  assert.equal(usageLimitHeldReply({ ...SNOOZE, queued_count: 0 }, reply({})), false, 'nothing held');
  assert.equal(usageLimitHeldReply(SNOOZE, reply({ agent: { name: 'Claude' } as CommentRecord['agent'] })), false, 'an agent\'s words');
  assert.equal(usageLimitHeldReply(null, reply({})), false);
  const listed = { ...SNOOZE, queued_messages: [{ id: 'q1', text: 'Also fix the footer', created_at: '2026-12-13T10:05:00Z', kind: 'comment' as const }] };
  assert.equal(usageLimitHeldReply(listed, reply({})), true, 'the same words');
  assert.equal(usageLimitHeldReply(listed, reply({ body: 'Something else' })), false, 'not listed');
  assert.equal(usageLimitHeldReply({ ...listed, queued_messages: [{ ...listed.queued_messages[0]!, id: 'c9', text: 'x' }] }, reply({ body: 'Something else' })), true, 'its id');
  assert.equal(usageLimitHeldReply({ ...listed, queued_messages: [{ ...listed.queued_messages[0]!, kind: 'message' as const }] }, reply({})), false,
    'a held chat message never labels a comment');
});

test('a snooze read off the wire: tolerant of missing fields, null for anything else', () => {
  assert.equal(usageLimitSnoozeOf(null), null);
  assert.equal(usageLimitSnoozeOf({ status: 'running' }), null);
  const bare = usageLimitSnoozeOf({ status: 'snoozed', harness: 'codex' })!;
  assert.equal(bare.engine_label, 'codex');
  assert.equal(bare.auto_resume, true);
  assert.equal(bare.reset_at, null);
  assert.equal(bare.quota_kind, 'unknown');
  assert.equal(usageLimitSnoozeOf({ ...SNOOZE, queued_count: -3 })!.queued_count, 0);
  assert.equal(usageLimitSnoozeOf({ status: 'resuming', harness: 'codex' })!.status, 'resuming');
});

test('the switch hint reads the flat fallback fields the server writes (build_usage_limit_snooze_payload)', () => {
  const wire = {
    active: true, status: 'snoozed', provider: 'claude', harness: 'claude_code', intelligence: 'high', engine_label: 'Claude Code',
    auto_resume: true, routing_pinned: true, can_switch_to_auto: true, snoozed_at: '2026-12-13T10:00:00Z', queued_count: 0,
    fallback_provider: 'codex', fallback_harness: 'codex', fallback_engine_label: 'Codex', fallback_intelligence: 'high',
  };
  const snooze = usageLimitSnoozeOf(wire)!;
  assert.deepEqual(snooze.fallback_candidate, { provider: 'codex', harness: 'codex', intelligence: 'high', engine_label: 'Codex' });
  assert.equal(usageLimitSwitchHint(sayIn('en'), snooze), 'Continues on Codex · High');
  // The nested shape still reads; nothing named reads as no hint; an ended snooze is none.
  assert.equal(usageLimitSnoozeOf({ status: 'snoozed', fallback_candidate: { provider: 'codex', engine_label: 'Codex' } })!.fallback_candidate?.engine_label, 'Codex');
  assert.equal(usageLimitSwitchHint(sayIn('en'), usageLimitSnoozeOf({ status: 'snoozed' })!), null);
  assert.equal(usageLimitSnoozeOf({ ...wire, active: false }), null);
});

test('Held until reset matches each held comment by its stable record key, its thread, and stays compatible with ids', () => {
  const reply = (over: Partial<CommentRecord>) => ({ id: 'c9', recordKey: 'c9', thread: 'r1', body: 'Also fix the footer',
    createdAt: '2026-12-13T10:05:00Z', agent: null, status: 'Open', ...over }) as unknown as CommentRecord;
  const wire = (items: unknown[]) => usageLimitSnoozeOf({ ...SNOOZE, queued_count: items.length, queued_messages: items })!;
  // The workflow's held item: interaction id, then the comment's stable keys and its own words.
  const held = wire([{ interaction_id: 'i-1', comment_record_key: 'c9', comment_root_id: 'r1', comment_space_id: 's1',
    text: 'Generated wake body', created_at: '2026-12-13T10:05:00Z' }]);
  assert.equal(held.queued_messages?.[0]?.id, 'i-1', 'the interaction id is the item id');
  assert.equal(held.queued_messages?.[0]?.kind, 'comment', 'an item naming a comment is a comment');
  assert.equal(usageLimitHeldReply(held, reply({})), true, 'its record key');
  assert.equal(usageLimitHeldReply(held, reply({ id: 'c8', recordKey: 'c8' })), false, 'the record key decides: same words, other reply');
  // Two replies batched in one wake: both labelled, each by its own key.
  const batch = wire([
    { id: 'i-2', comment_record_key: 'c1', comment_root_id: 'r1', text: 'First', kind: 'comment' },
    { id: 'i-2', comment_record_key: 'c2', comment_root_id: 'r1', text: 'Second', kind: 'comment' },
  ]);
  assert.equal(batch.queued_count, 2);
  assert.equal(usageLimitHeldReply(batch, reply({ id: 'c1', recordKey: 'c1', body: 'First' })), true);
  assert.equal(usageLimitHeldReply(batch, reply({ id: 'c2', recordKey: 'c2', body: 'Second' })), true);
  // Words alone only match within the item's own thread.
  const words = wire([{ id: 'i-3', comment_root_id: 'r2', text: 'Also fix the footer', kind: 'comment' }]);
  assert.equal(usageLimitHeldReply(words, reply({})), false, 'same words in another thread');
  assert.equal(usageLimitHeldReply(words, reply({ thread: 'r2' })), true, 'same words in its thread');
  // An older server: the interaction id only.
  assert.equal(usageLimitHeldReply(wire([{ interaction_id: 'c9', text: '', kind: 'comment' }]), reply({ body: 'x' })), true);
});

test.after(async () => {
  if (root) await act(async () => { root!.unmount(); });
  setCommentThreadMarks(null);
  setCommentUsageLimitAction(null);
});
