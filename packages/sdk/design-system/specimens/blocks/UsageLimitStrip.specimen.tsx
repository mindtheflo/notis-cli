import { defineSpecimen, FIXED_NOW, type SpecimenRenderContext } from '../../specimen';
import {
  COMMENT_WORDS, UsageLimitReplyNote, UsageLimitStrip, type UsageLimitSnooze, type UsageLimitStripProps,
} from '../../../src/ui/index';
import { fillWords, pick } from '../../../src/words/index';

const paused: UsageLimitSnooze = {
  status: 'snoozed', provider: 'anthropic', harness: 'claude_code', engine_label: 'Claude Code',
  intelligence: 'high', quota_kind: 'session', routing_pinned: true, queued_count: 2,
  snoozed_at: '2026-06-15T09:00:00Z', reset_at: '2026-06-15T14:20:00Z', auto_resume: true,
  can_switch_to_auto: true,
  fallback_candidate: { provider: 'openai', harness: 'codex', intelligence: 'high', engine_label: 'Codex' },
};

function thread({ lang }: SpecimenRenderContext, snooze: UsageLimitSnooze) {
  const props: UsageLimitStripProps = {
    snooze, locale: lang, now: FIXED_NOW, timeZone: 'UTC', timeLocale: lang === 'fr' ? 'fr-FR' : 'en-GB',
    say: (key, vars) => pick(vars ? fillWords(COMMENT_WORDS[key], vars) : COMMENT_WORDS[key], lang),
    run: async () => undefined,
  };
  return (
    <div style={{ maxWidth: 360, display: 'grid', gap: 12 }}>
      <UsageLimitStrip {...props} />
      <UsageLimitReplyNote {...props} />
    </div>
  );
}

export const specimen = defineSpecimen({
  id: 'usage-limit-strip',
  name: 'UsageLimitStrip',
  group: 'blocks',
  from: '@notis/sdk/ui',
  covers: ['UsageLimitStrip', 'UsageLimitReplyNote'],
  summary: 'A paused comment thread shows when the agent can resume and what happens to a new reply.',
  states: [
    {
      id: 'held-replies',
      label: 'Two replies waiting for the reset, with a same-level switch to Auto available',
      render: ctx => thread(ctx, paused),
    },
    {
      id: 'unknown-reset',
      label: 'No reset time or alternative engine, with automatic resume off',
      render: ctx => thread(ctx, {
        ...paused, reset_at: null, auto_resume: false, queued_count: 0, can_switch_to_auto: false, fallback_candidate: null,
      }),
    },
  ],
});
