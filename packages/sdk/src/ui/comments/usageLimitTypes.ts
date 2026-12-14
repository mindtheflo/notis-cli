/**
 * Usage limit snoozes on comment threads (NOT-504), as the server sends them in `portal_comments` mode `thread_marks`
 * (`snoozed: {root_id: UsageLimitSnooze}`). When the agent working on a comment thread runs out of usage on a pinned
 * harness or model, the thread is snoozed: it shows under Later, never as Running and never as failed, and the comments
 * written meanwhile are held and sent when the agent resumes (`queued_count`, `queued_messages` of kind `comment`).
 *
 * The shapes match the frozen backend contract (`.context/usage-limit-ui-brief.md`, section 2) and the Manager's.
 */

/**
 * One message or comment held while the agent is snoozed, sent when it resumes. A held comment names the comment it
 * holds by stable keys (`comment_record_key`, its thread's `comment_root_id`, `comment_space_id`) and its own words
 * (`text`); an older server only gave the wake's interaction id (`id`, or `interaction_id`).
 */
export interface UsageLimitQueuedMessage {
  id: string;
  text: string;
  created_at: string;
  kind?: 'message' | 'comment';
  interaction_id?: string | null;
  comment_record_key?: string | null;
  comment_root_id?: string | null;
  comment_space_id?: string | null;
}

/** Where Switch to Auto would continue the work. */
export interface UsageLimitFallbackCandidate {
  provider: string;
  harness?: string;
  intelligence?: string;
  engine_label?: string;
}

/** A thread snoozed on a usage limit. */
export interface UsageLimitSnooze {
  status: 'snoozed' | 'resuming';
  provider: string;
  harness: string;
  /** "Claude Code", "Codex", "Antigravity". */
  engine_label: string;
  model?: string | null;
  /** "low" | "medium" | "high". */
  intelligence: string;
  /** "session" | "weekly" | "claude_gpt" | "daily" | "credits" | "unknown". */
  quota_kind: string;
  /** ISO-8601 UTC. */
  snoozed_at: string;
  /** ISO-8601 UTC, or null when the provider did not say. */
  reset_at?: string | null;
  next_check_at?: string | null;
  /** Resume at reset (default true). */
  auto_resume: boolean;
  can_switch_to_auto: boolean;
  fallback_candidate?: UsageLimitFallbackCandidate | null;
  routing_pinned: boolean;
  queued_count: number;
  queued_messages?: UsageLimitQueuedMessage[];
  comment_root_ids?: string[];
  reason?: string | null;
  /** Present on `thread_marks.snoozed[root_id]`. */
  thread_id?: string;
}

/** What a person can do on a snoozed thread (`portal_comments` mode `usage_limit_action`). */
export type UsageLimitAction = 'resume_now' | 'switch_to_auto' | 'toggle_auto_resume' | 'cancel';

export const USAGE_LIMIT_ACTIONS: readonly UsageLimitAction[] = Object.freeze(['resume_now', 'switch_to_auto', 'toggle_auto_resume', 'cancel']);

const nonEmpty = (field: unknown): string | null => (typeof field === 'string' && field.trim() ? field.trim() : null);

/** One held item off the wire, or null without any key to know it by. */
function queuedMessageOf(value: unknown): UsageLimitQueuedMessage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const interactionId = nonEmpty(item.interaction_id);
  const recordKey = nonEmpty(item.comment_record_key);
  const id = nonEmpty(item.id) ?? interactionId ?? recordKey;
  if (!id) return null;
  const rootId = nonEmpty(item.comment_root_id);
  const spaceId = nonEmpty(item.comment_space_id);
  // A held comment wake names its comment; an item without a kind that does is a comment too.
  const kind = item.kind === 'comment' || item.kind === 'message' ? item.kind
    : recordKey || rootId ? 'comment' : undefined;
  return {
    id,
    text: typeof item.text === 'string' ? item.text : '',
    created_at: typeof item.created_at === 'string' ? item.created_at : '',
    ...(kind ? { kind } : {}),
    ...(interactionId ? { interaction_id: interactionId } : {}),
    ...(recordKey ? { comment_record_key: recordKey } : {}),
    ...(rootId ? { comment_root_id: rootId } : {}),
    ...(spaceId ? { comment_space_id: spaceId } : {}),
  };
}

/**
 * Where Switch to Auto would continue. The server writes it flat (`fallback_provider`, `fallback_harness`,
 * `fallback_engine_label`, `fallback_intelligence`, usage_limit_policy.build_usage_limit_snooze_payload); a nested
 * `fallback_candidate` is read too. The same wire format as the Portal banner (`portal/src/lib/usageLimit.ts`).
 */
function fallbackCandidateOf(row: Record<string, unknown>): UsageLimitFallbackCandidate | null {
  const nested = row.fallback_candidate && typeof row.fallback_candidate === 'object' && !Array.isArray(row.fallback_candidate)
    ? row.fallback_candidate as Record<string, unknown> : null;
  const raw: Record<string, unknown> | null = nonEmpty(row.fallback_provider)
    ? { provider: row.fallback_provider, harness: row.fallback_harness, engine_label: row.fallback_engine_label,
      intelligence: row.fallback_intelligence }
    : nested;
  const provider = raw ? nonEmpty(raw.provider) : null;
  if (!raw || !provider) return null;
  const harness = nonEmpty(raw.harness);
  const intelligence = nonEmpty(raw.intelligence);
  const engineLabel = nonEmpty(raw.engine_label);
  return {
    provider,
    ...(harness ? { harness } : {}),
    ...(intelligence ? { intelligence: intelligence.toLowerCase() } : {}),
    ...(engineLabel ? { engine_label: engineLabel } : {}),
  };
}

/** A snooze as read off the wire, or null when `value` is not one (a field missing or of the wrong type). */
export function usageLimitSnoozeOf(value: unknown): UsageLimitSnooze | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const status = row.status === 'snoozed' || row.status === 'resuming' ? row.status : null;
  if (!status || row.active === false) return null;
  const text = (field: unknown) => (typeof field === 'string' ? field : '');
  const queued = Array.isArray(row.queued_messages)
    ? row.queued_messages.map(queuedMessageOf).filter((item): item is UsageLimitQueuedMessage => item !== null)
    : undefined;
  const count = typeof row.queued_count === 'number' && Number.isFinite(row.queued_count) ? Math.max(0, Math.floor(row.queued_count)) : (queued?.length ?? 0);
  return {
    status,
    provider: text(row.provider),
    harness: text(row.harness),
    engine_label: text(row.engine_label) || text(row.harness) || text(row.provider),
    model: typeof row.model === 'string' ? row.model : null,
    intelligence: text(row.intelligence),
    quota_kind: text(row.quota_kind) || 'unknown',
    snoozed_at: text(row.snoozed_at),
    reset_at: typeof row.reset_at === 'string' && row.reset_at ? row.reset_at : null,
    next_check_at: typeof row.next_check_at === 'string' && row.next_check_at ? row.next_check_at : null,
    auto_resume: row.auto_resume !== false,
    can_switch_to_auto: row.can_switch_to_auto === true,
    fallback_candidate: fallbackCandidateOf(row),
    routing_pinned: row.routing_pinned === true,
    queued_count: count,
    ...(queued ? { queued_messages: queued } : {}),
    ...(Array.isArray(row.comment_root_ids) ? { comment_root_ids: row.comment_root_ids.filter((id): id is string => typeof id === 'string') } : {}),
    reason: typeof row.reason === 'string' ? row.reason : null,
    ...(typeof row.thread_id === 'string' ? { thread_id: row.thread_id } : {}),
  };
}

/** The snoozes of a `thread_marks` answer's `snoozed` field, by first comment id; `{}` when it has none. */
export function usageLimitSnoozesOf(value: unknown): Record<string, UsageLimitSnooze> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, UsageLimitSnooze> = {};
  for (const [id, row] of Object.entries(value as Record<string, unknown>)) {
    const snooze = usageLimitSnoozeOf(row);
    if (snooze) out[id] = snooze;
  }
  return out;
}
