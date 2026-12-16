import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { usageError } from '../runtime/errors.js';
import { httpRequest } from '../runtime/transport.js';
import { nextIdempotencyKey, parseJson, parseMaybeJson } from './helpers.js';

const MAX_COMMENT_FILE_BYTES = 8 * 1024 * 1024;
const THREAD_STATUSES = new Set(['open', 'done', 'all']);
const ANCHOR_MODES = new Set(['page', 'text', 'point', 'box', 'items', 'time']);
const NEEDS_KINDS = new Set(['none', 'check', 'choice', 'input']);
const HARNESSES = new Set([
  'notis', 'codex', 'claude', 'kimi', 'grok', 'copilot', 'opencode_go', 'muse', 'cursor_agent', 'kiro', 'antigravity',
  'none',
]);

const spaceArgument = { token: '[space-id]', key: 'spaceId', description: 'Exact Space ID (omit when passing --conversation).' };
const commentArgument = { token: '<comment-id>', key: 'commentId', description: 'Exact comment ID (first comment ID for thread-level actions).' };
const optionalSpaceOption = { flags: '--space <space-id>', description: 'Optional Space ID to pin the comment to one Space.' };
const optionalConversationOption = { flags: '--conversation <thread-id>', description: 'Conversation thread ID for comments inside a conversation.' };

function compact(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

function requireText(value, flag) {
  if (typeof value !== 'string' || !value.trim()) {
    throw usageError(`Pass ${flag} with non-empty text.`);
  }
  return value;
}

function parseWholeNumber(value, flag, { min = 0, max = null } = {}) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw usageError(`Pass ${flag} as a whole number${max !== null ? ` from ${min} to ${max}` : ` of at least ${min}`}.`);
  }
  const parsed = Number(value);
  if (parsed < min || (max !== null && parsed > max)) {
    throw usageError(`Pass ${flag} as a whole number${max !== null ? ` from ${min} to ${max}` : ` of at least ${min}`}.`);
  }
  return parsed;
}

function parseNumber(value, flag, { min = null, max = null, above = null } = {}) {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (typeof value !== 'string' || !value.trim() || !Number.isFinite(parsed)) {
    throw usageError(`Pass ${flag} as a finite number.`);
  }
  if ((min !== null && parsed < min) || (max !== null && parsed > max) || (above !== null && parsed <= above)) {
    throw usageError(`${flag} is out of range.`);
  }
  return parsed;
}

function parsePage(value, { allowAll = false } = {}) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim()) {
    throw usageError(`Pass --page with a record key, "home"${allowAll ? ' or "all"' : ''}.`);
  }
  const trimmed = value.trim();
  if (trimmed === 'home') return null;
  if (trimmed === 'all') {
    if (!allowAll) throw usageError('Pass --page with a record key or "home".');
    return 'all';
  }
  return trimmed;
}

function parseOptionDetails(entries, jsonValue) {
  const details = {};
  if (jsonValue !== undefined) {
    const parsed = parseJson(jsonValue, '--option-details');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw usageError('--option-details must be a JSON object mapping each option to a short line.');
    }
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== 'string') {
        throw usageError(`--option-details value for "${key}" must be a string.`);
      }
      details[key] = value;
    }
  }
  for (const entry of entries || []) {
    const eq = String(entry).indexOf('=');
    if (eq <= 0) {
      throw usageError('Pass --option-detail as "Option=Short detail".');
    }
    const key = entry.slice(0, eq).trim();
    const text = entry.slice(eq + 1).trim();
    if (!key) throw usageError('Pass --option-detail as "Option=Short detail".');
    details[key] = text;
  }
  return Object.keys(details).length ? details : undefined;
}

function buildQuestionFields(options) {
  const needs = options.needs;
  if (needs !== undefined && !NEEDS_KINDS.has(needs)) {
    throw usageError('Pass --needs as one of: none, check, choice, input.');
  }
  const choices = Array.isArray(options.option) && options.option.length ? options.option : undefined;
  const recommended = options.recommended;
  const optionDetails = parseOptionDetails(options.optionDetail, options.optionDetails);
  const effectiveNeeds = needs ?? (choices ? 'choice' : undefined);
  if (effectiveNeeds === 'choice' && (!choices || choices.length === 0)) {
    throw usageError('A choice question needs at least one --option <text>.');
  }
  if ((recommended !== undefined || optionDetails !== undefined) && effectiveNeeds !== 'choice') {
    throw usageError('--recommended and --option-detail require --needs choice.');
  }
  if (recommended !== undefined && choices && !choices.includes(recommended.trim())) {
    throw usageError('--recommended must match one of the passed --option values exactly.');
  }
  return compact({
    needs: effectiveNeeds,
    options: choices,
    recommended,
    option_details: optionDetails,
  });
}

function buildAnchorFields(options) {
  const anchorMode = options.anchorMode;
  if (anchorMode !== undefined && !ANCHOR_MODES.has(anchorMode)) {
    throw usageError('Pass --anchor-mode as one of: page, text, point, box, items, time.');
  }
  const anchorKeys = Array.isArray(options.anchorKey) && options.anchorKey.length ? options.anchorKey : undefined;
  const x = parseNumber(options.x, '--x', { min: 0, max: 1 });
  const y = parseNumber(options.y, '--y', { min: 0, max: 1 });
  const w = parseNumber(options.w, '--w', { above: 0, max: 1 });
  const h = parseNumber(options.h, '--h', { above: 0, max: 1 });
  const timeStart = parseNumber(options.timeStart, '--time-start', { min: 0 });
  const timeEnd = parseNumber(options.timeEnd, '--time-end', { min: 0 });
  if (timeStart !== undefined && timeEnd !== undefined && timeEnd < timeStart) {
    throw usageError('--time-end must be greater than or equal to --time-start.');
  }
  return compact({
    anchor_mode: anchorMode,
    anchor_keys: anchorKeys,
    quote: options.quote,
    prefix: options.prefix,
    suffix: options.suffix,
    field: options.field,
    x,
    y,
    w,
    h,
    time_start: timeStart,
    time_end: timeEnd,
  });
}

function readCommentFiles(filePaths) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) return [];
  if (filePaths.length > 10) {
    throw usageError('Attach at most 10 files per comment.');
  }
  return filePaths.map((filePath) => {
    let stats;
    try {
      stats = statSync(filePath);
    } catch (error) {
      throw usageError(`Could not read attachment "${filePath}": ${error.message}`);
    }
    if (!stats.isFile()) {
      throw usageError(`Attachment "${filePath}" is not a regular file.`);
    }
    if (stats.size === 0) {
      throw usageError(`Attachment "${filePath}" is empty.`);
    }
    if (stats.size > MAX_COMMENT_FILE_BYTES) {
      throw usageError(`Attachment "${filePath}" exceeds the 8 MB comment file limit.`);
    }
    let buffer;
    try {
      buffer = readFileSync(filePath);
    } catch (error) {
      throw usageError(`Could not read attachment "${filePath}": ${error.message}`);
    }
    if (buffer.length === 0) {
      throw usageError(`Attachment "${filePath}" is empty.`);
    }
    if (buffer.length > MAX_COMMENT_FILE_BYTES) {
      throw usageError(`Attachment "${filePath}" exceeds the 8 MB comment file limit.`);
    }
    return { name: basename(filePath), size: buffer.length, content_base64: buffer.toString('base64') };
  });
}

async function uploadCommentFiles(ctx, target, preparedFiles) {
  if (!Array.isArray(preparedFiles) || preparedFiles.length === 0) return undefined;
  const targetBody = typeof target === 'string'
    ? { space_id: target }
    : compact({ space_id: target?.spaceId, conversation_id: target?.conversationId });
  const uploaded = [];
  for (const file of preparedFiles) {
    const result = await httpRequest({
      runtime: ctx.runtime,
      method: 'POST',
      path: '/portal_comments',
      body: {
        mode: 'upload',
        ...targetBody,
        name: file.name,
        size: file.size,
        content_base64: file.content_base64,
      },
    });
    if (!result.payload?.file) {
      throw new Error(`Comment file upload for "${file.name}" did not return file metadata.`);
    }
    uploaded.push(result.payload.file);
  }
  return uploaded;
}

async function postComments(ctx, mode, body = {}, { mutating = false, humanSummary } = {}) {
  const result = await httpRequest({
    runtime: ctx.runtime,
    method: 'POST',
    path: '/portal_comments',
    body: compact({ mode, ...body }),
  });
  return ctx.output.emitSuccess({
    command: ctx.spec.command_path.join(' '),
    data: result.payload,
    humanSummary: humanSummary ? humanSummary(result.payload) : JSON.stringify(result.payload, null, 2),
    meta: { mutating, request_id: result.requestId },
  });
}

function snippet(text, max = 100) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (!flat) return '(no text)';
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function commentHeader(comment) {
  const author = comment?.author?.name || 'Unknown';
  const tags = [];
  if (comment?.status && comment.status !== 'open') tags.push(comment.status);
  if (comment?.needs && comment.needs !== 'none') {
    tags.push(comment.answer ? `${comment.needs}: ${comment.answer}` : `needs:${comment.needs}`);
  }
  const suffix = tags.length ? ` [${tags.join(', ')}]` : '';
  return `${comment?.id || '?'} · ${author}${suffix}: ${snippet(comment?.body)}`;
}

function formatOpenThreads(payload) {
  const spaces = payload?.spaces || [];
  const conversations = payload?.conversations || [];
  if (!spaces.length && !conversations.length) return 'No matching comment threads.';
  const lines = [];
  for (const space of spaces) {
    lines.push(`${space.name || 'Space'} (${space.space_id})`);
    for (const page of space.pages || []) {
      const pageLabel = page.page_key ? `${page.title || 'Page'} (${page.page_key})` : 'Space home';
      lines.push(`  ${pageLabel}`);
      for (const entry of page.threads || []) {
        const flags = [];
        if (entry.waiting) flags.push('waiting');
        if (entry.later) flags.push('later');
        if (entry.replies) flags.push(`${entry.replies} ${entry.replies === 1 ? 'reply' : 'replies'}`);
        const badge = flags.length ? ` (${flags.join(', ')})` : '';
        lines.push(`    - ${commentHeader(entry.comment)}${badge}`);
        if (entry.comment?.options?.length && !entry.comment?.answer) {
          lines.push(`      options: ${entry.comment.options.join(' | ')}`);
        }
      }
    }
  }
  for (const conv of conversations) {
    lines.push(`${conv.title || 'Conversation'} (${conv.conversation_id})`);
    for (const entry of conv.threads || []) {
      const flags = [];
      if (entry.waiting) flags.push('waiting');
      if (entry.later) flags.push('later');
      if (entry.replies) flags.push(`${entry.replies} ${entry.replies === 1 ? 'reply' : 'replies'}`);
      const badge = flags.length ? ` (${flags.join(', ')})` : '';
      lines.push(`  - ${commentHeader(entry.comment)}${badge}`);
      if (entry.comment?.options?.length && !entry.comment?.answer) {
        lines.push(`    options: ${entry.comment.options.join(' | ')}`);
      }
    }
  }
  lines.push(`Total: ${payload?.total ?? 0}${payload?.truncated ? ' (truncated; filter with --waiting, --later, --thread, --space or --conversation)' : ''}`);
  return lines.join('\n');
}

function formatSpaceComments(payload) {
  const comments = payload?.comments || [];
  if (!comments.length) {
    const counts = payload?.counts ? ` (open: ${payload.counts.open}, done: ${payload.counts.done})` : '';
    return `No comments.${counts}`;
  }
  const lines = comments.map((comment) => {
    const indent = comment.thread_root_id ? '  ↳ ' : '- ';
    return `${indent}${commentHeader(comment)}`;
  });
  if (payload?.counts) {
    lines.push(`Counts: ${payload.counts.open} open, ${payload.counts.done} done (revision ${payload.revision ?? 0})`);
  }
  if (typeof payload?.next === 'string' && payload.next) {
    lines.push(`More threads: rerun with --before '${payload.next.replaceAll("'", "'\\''")}'`);
  }
  return lines.join('\n');
}

function formatWaiting(payload) {
  const total = payload?.total ?? 0;
  const spaces = Object.entries(payload?.spaces || {});
  const conversations = Object.entries(payload?.conversations || {});
  if (!total || (!spaces.length && !conversations.length)) return '0 waiting comment threads.';
  const lines = [`${total} waiting comment ${total === 1 ? 'thread' : 'threads'} across ${spaces.length} ${spaces.length === 1 ? 'Space' : 'Spaces'}${conversations.length ? ` and ${conversations.length} ${conversations.length === 1 ? 'conversation' : 'conversations'}` : ''}:`];
  for (const [spaceId, count] of spaces.sort((a, b) => b[1] - a[1])) {
    const pageCount = Object.keys(payload?.pages?.[spaceId] || {}).length || 1;
    lines.push(`- ${spaceId}: ${count} waiting across ${pageCount} ${pageCount === 1 ? 'page' : 'pages'}`);
  }
  for (const [convId, count] of conversations.sort((a, b) => b[1] - a[1])) {
    lines.push(`- conversation ${convId}: ${count} waiting`);
  }
  return lines.join('\n');
}

function formatThread(payload) {
  const comments = payload?.comments || [];
  if (!comments.length) return 'Comment thread not found.';
  return comments.map((comment, index) => {
    const prefix = index === 0 ? '' : '  ↳ ';
    const lines = [`${prefix}${commentHeader(comment)}`];
    if (comment?.options?.length) {
      const opts = comment.options.map((opt) => (opt === comment.recommended ? `${opt} (recommended)` : opt));
      lines.push(`${prefix}  options: ${opts.join(' | ')}`);
    }
    if (comment?.answer) {
      lines.push(`${prefix}  answer: ${comment.answer}`);
    }
    return lines.join('\n');
  }).join('\n');
}

function formatSingleComment(payload) {
  return payload?.comment ? commentHeader(payload.comment) : JSON.stringify(payload, null, 2);
}

function filterOpenThreadsBySpace(payload, spaceId, pageFilter) {
  const spaces = (payload?.spaces || [])
    .filter((space) => space.space_id === spaceId)
    .map((space) => {
      if (pageFilter === undefined || pageFilter === 'all') return space;
      return {
        ...space,
        pages: (space.pages || []).filter((page) => (page.page_key ?? null) === pageFilter),
      };
    })
    .filter((space) => (space.pages || []).length > 0);
  const total = spaces.reduce(
    (sum, space) => sum + (space.pages || []).reduce((pageSum, page) => pageSum + (page.threads || []).length, 0),
    0,
  );
  const filtered = { ...payload, spaces, total };
  if ('conversations' in filtered) {
    filtered.conversations = [];
  }
  return filtered;
}

const questionOptions = [
  { flags: '--needs <none|check|choice|input>', description: 'What the person must do: check, choose one of --option, or type an answer.' },
  { flags: '--option <text>', description: 'One choice for --needs choice (repeatable, up to 20).', collect: true },
  { flags: '--recommended <option>', description: 'The option you recommend (must match one of --option exactly).' },
  { flags: '--option-detail <option=detail>', description: 'One short detail line under an option (repeatable).', collect: true },
  { flags: '--option-details <json>', description: 'JSON object mapping option names to short detail lines.' },
];

const attachmentOption = {
  flags: '--file <path>',
  description: 'Local file to upload and attach to the comment (repeatable, up to 10 files, 8 MB each).',
  collect: true,
};

export const commentsCommandSpecs = [
  {
    command_path: ['comments', 'list'],
    summary: 'List comment threads across all Spaces and conversations, for one conversation thread, or inside one Space/conversation.',
    when_to_use: 'Inspect open, waiting (Focus), Later, Done, or conversation-linked comment threads with the same filters as the Portal.',
    args_schema: {
      arguments: [],
      options: [
        { flags: '--space <space-id>', description: 'List comments of one Space (paginated by thread, or all comments of one --page).' },
        { flags: '--conversation <thread-id>', description: 'List comments written inside one conversation.' },
        { flags: '--page <record-key|home|all>', description: 'Page of the Space: a record key, "home" for the Space home, or "all" (default).' },
        { flags: '--thread <thread-id>', description: 'Filter to comment threads linked to one of your conversation threads.' },
        { flags: '--waiting', description: 'Focus: list only open comment threads waiting for you (not Later), without truncation by non-waiting threads.' },
        { flags: '--later', description: 'Later: list only open comment threads you put off with Later.' },
        { flags: '--done', description: 'With --thread: include archived (Done) comment threads linked to that conversation too.' },
        { flags: '--status <open|done|all>', description: 'With --space or --conversation: thread status filter (open by default).' },
        { flags: '--limit <count>', description: 'With --space or --conversation: maximum comment threads to return (1 to 200; default 50).' },
        { flags: '--before <cursor>', description: 'With --space or --conversation: pagination cursor from the previous response’s next field.' },
        { flags: '--since-revision <n>', description: 'With --space or --conversation: read only comments changed after this revision number.' },
        { flags: '--root <comment-id>', description: 'With --space or --conversation: fetch only specific comment thread(s) by comment ID (repeatable).', collect: true },
        { flags: '--include <comment-id>', description: 'With --space or --conversation: include specific comment thread(s) regardless of status/page (repeatable).', collect: true },
      ],
    },
    examples: [
      'notis comments list --waiting',
      'notis comments list --thread <thread-id>',
      'notis comments list --thread <thread-id> --done',
      'notis comments list --space <space-id> --status open --limit 50',
      'notis comments list --space <space-id> --page home',
      'notis comments list --conversation <thread-id>',
    ],
    mutates: false,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    async handler(ctx) {
      const { options } = ctx;
      const waiting = Boolean(options.waiting);
      const later = Boolean(options.later);
      const done = Boolean(options.done);
      const threadId = options.thread;
      const spaceId = options.space;
      const conversationId = options.conversation;
      if (spaceId && conversationId) {
        throw usageError('Pass either --space <space-id> or --conversation <thread-id>, not both.');
      }
      if (waiting && later) {
        throw usageError('Choose either --waiting or --later, not both.');
      }
      if (done && (waiting || later)) {
        throw usageError('--done cannot be combined with --waiting or --later (waiting and later only apply to open threads).');
      }
      if (done && !threadId) {
        throw usageError('--done requires --thread <thread-id>. For one Space or conversation, pass --space/--conversation with --status done (or all).');
      }
      if (options.status !== undefined && !THREAD_STATUSES.has(options.status)) {
        throw usageError('Pass --status as open, done or all.');
      }
      const limit = parseWholeNumber(options.limit, '--limit', { min: 1, max: 200 });
      const sinceRevision = parseWholeNumber(options.sinceRevision, '--since-revision', { min: 0 });
      const roots = Array.isArray(options.root) && options.root.length ? options.root : undefined;
      const include = Array.isArray(options.include) && options.include.length ? options.include : undefined;
      const hasTargetOnlyFlags = Boolean(
        options.status !== undefined || limit !== undefined || options.before !== undefined
        || sinceRevision !== undefined || roots || include,
      );
      if (!spaceId && !conversationId && (hasTargetOnlyFlags || options.page !== undefined)) {
        throw usageError('--page, --status, --limit, --before, --since-revision, --root and --include require --space <space-id> or --conversation <thread-id>.');
      }

      // Cross-target, conversation-filtered, waiting, or later view -> open_threads
      if ((!spaceId && !conversationId) || threadId || waiting || later) {
        if (hasTargetOnlyFlags) {
          throw usageError('--status, --limit, --before, --since-revision, --root and --include cannot be combined with --thread, --waiting or --later.');
        }
        const pageFilter = options.page !== undefined ? parsePage(options.page, { allowAll: true }) : undefined;
        const result = await httpRequest({
          runtime: ctx.runtime,
          method: 'POST',
          path: '/portal_comments',
          body: compact({
            mode: 'open_threads',
            thread_id: threadId,
            space_id: spaceId,
            conversation_id: conversationId,
            done: done || undefined,
            waiting: waiting || undefined,
            later: later || undefined,
          }),
        });
        const data = spaceId ? filterOpenThreadsBySpace(result.payload, spaceId, pageFilter) : result.payload;
        return ctx.output.emitSuccess({
          command: ctx.spec.command_path.join(' '),
          data,
          humanSummary: formatOpenThreads(data),
          meta: { mutating: false, request_id: result.requestId },
        });
      }

      if (conversationId) {
        if (!options.status && limit === undefined && !options.before && !roots && !include) {
          return postComments(ctx, 'list', {
            conversation_id: conversationId,
            since_revision: sinceRevision,
          }, { humanSummary: formatSpaceComments });
        }
        return postComments(ctx, 'threads', {
          conversation_id: conversationId,
          status: options.status,
          limit,
          before: options.before,
          roots,
          include,
          since_revision: sinceRevision,
        }, { humanSummary: formatSpaceComments });
      }

      // Single-Space page-whole read vs bounded threads read (matching Portal & LOCAL_NOTIS_SPACE_COMMENT_THREADS)
      const pageKey = options.page !== undefined ? parsePage(options.page, { allowAll: true }) : 'all';
      if (pageKey !== 'all' && !options.status && limit === undefined && !options.before && !roots && !include) {
        return postComments(ctx, 'list', {
          space_id: spaceId,
          page_key: pageKey,
          since_revision: sinceRevision,
        }, { humanSummary: formatSpaceComments });
      }
      return postComments(ctx, 'threads', {
        space_id: spaceId,
        page_key: pageKey,
        status: options.status,
        limit,
        before: options.before,
        roots,
        include,
        since_revision: sinceRevision,
      }, { humanSummary: formatSpaceComments });
    },
  },
  {
    command_path: ['comments', 'waiting'],
    summary: 'Count unanswered comment threads waiting for you across all Spaces, pages and conversations.',
    when_to_use: 'Quickly see which Spaces, pages and conversations have comments waiting for you, matching the Portal sidebar counts.',
    args_schema: { arguments: [], options: [] },
    examples: ['notis comments waiting', 'notis comments waiting --json'],
    mutates: false,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      return postComments(ctx, 'waiting', {}, { humanSummary: formatWaiting });
    },
  },
  {
    command_path: ['comments', 'read'],
    summary: 'Read one full comment thread (first comment and all replies).',
    when_to_use: 'Inspect every message, question, option, answer and attachment in one comment thread by its root or any reply ID.',
    args_schema: { arguments: [commentArgument], options: [] },
    examples: ['notis comments read <comment-id>'],
    mutates: false,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      return postComments(ctx, 'thread', { comment_id: ctx.args.commentId }, { humanSummary: formatThread });
    },
  },
  {
    command_path: ['comments', 'create'],
    summary: 'Start a new comment thread on a Space, page, or conversation.',
    when_to_use: 'Post a new comment or question (check, choice or input) on a Space page or inside a conversation. Requires a named agent (--agent-name / NOTIS_AGENT_NAME or a managed session).',
    args_schema: {
      arguments: [spaceArgument],
      options: [
        optionalConversationOption,
        { flags: '--body <text>', description: 'Comment text (required unless --file is attached).' },
        { flags: '--page <record-key|home>', description: 'Target page record key, or "home" for the Space home (default).' },
        { flags: '--view <path>', description: 'Optional view path the page shows in.' },
        { flags: '--anchor-mode <page|text|point|box|items|time>', description: 'Anchor mode (default page).' },
        { flags: '--quote <text>', description: 'Quoted passage for --anchor-mode text.' },
        { flags: '--prefix <text>', description: 'Text before --quote for --anchor-mode text.' },
        { flags: '--suffix <text>', description: 'Text after --quote for --anchor-mode text.' },
        { flags: '--field <name>', description: 'Field name for --anchor-mode text.' },
        { flags: '--anchor-key <uuid>', description: 'Anchored record key (repeatable for --anchor-mode items).', collect: true },
        { flags: '--x <0..1>', description: 'Horizontal coordinate (0 to 1) for point or box.' },
        { flags: '--y <0..1>', description: 'Vertical coordinate (0 to 1) for point or box.' },
        { flags: '--w <0..1>', description: 'Box width (0 to 1) for box.' },
        { flags: '--h <0..1>', description: 'Box height (0 to 1) for box.' },
        { flags: '--time-start <seconds>', description: 'Start timestamp in seconds for --anchor-mode time.' },
        { flags: '--time-end <seconds>', description: 'End timestamp in seconds for --anchor-mode time.' },
        ...questionOptions,
        attachmentOption,
        { flags: '--request-id <id>', description: 'Stable idempotency key; reuse on retry so the comment is never written twice.' },
      ],
    },
    examples: [
      'notis comments create <space-id> --body "Ready for review."',
      'notis comments create --conversation <thread-id> --body "Please clarify step 2."',
      'notis comments create <space-id> --page <record-key> --body "Ship today?" --needs choice --option "Ship" --option "Wait" --recommended "Ship"',
    ],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    async handler(ctx) {
      const { options, args } = ctx;
      const spaceId = args.spaceId;
      const conversationId = options.conversation;
      if (Boolean(spaceId) === Boolean(conversationId)) {
        throw usageError('Pass either <space-id> or --conversation <thread-id>, not both.');
      }
      const files = options.file || [];
      if ((!options.body || !options.body.trim()) && files.length === 0) {
        throw usageError('Pass --body <text> or at least one --file <path>.');
      }
      const question = buildQuestionFields(options);
      const anchor = buildAnchorFields(options);
      const pageKey = options.page !== undefined ? parsePage(options.page) : undefined;
      const preparedFiles = readCommentFiles(files);
      const attachments = await uploadCommentFiles(ctx, { spaceId, conversationId }, preparedFiles);
      const requestId = options.requestId || nextIdempotencyKey(ctx.globalOptions || {});
      return postComments(ctx, 'insert', {
        space_id: spaceId,
        conversation_id: conversationId,
        page_key: pageKey,
        view: options.view,
        body: options.body ?? '',
        ...anchor,
        ...question,
        attachments,
        request_id: requestId,
      }, { mutating: true, humanSummary: formatSingleComment });
    },
  },
  {
    command_path: ['comments', 'reply'],
    summary: 'Reply to an existing comment thread.',
    when_to_use: 'Post a reply in a comment thread (optionally answering a question via --answer-to or asking a follow-up). Reopens archived threads.',
    args_schema: {
      arguments: [commentArgument],
      options: [
        { flags: '--body <text>', description: 'Reply text (required unless --file is attached).' },
        optionalSpaceOption,
        optionalConversationOption,
        { flags: '--answer-to <comment-id>', description: 'Comment ID of the question in this thread that this reply answers.' },
        ...questionOptions,
        attachmentOption,
        { flags: '--request-id <id>', description: 'Stable idempotency key; reuse on retry.' },
      ],
    },
    examples: [
      'notis comments reply <comment-id> --body "Done and verified."',
      'notis comments reply <comment-id> --answer-to <question-id> --body "Tuesday at 10:00"',
    ],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    async handler(ctx) {
      const { options, args } = ctx;
      const files = options.file || [];
      if ((!options.body || !options.body.trim()) && files.length === 0) {
        throw usageError('Pass --body <text> or at least one --file <path>.');
      }
      const question = buildQuestionFields(options);
      const preparedFiles = readCommentFiles(files);
      let spaceId = options.space;
      let conversationId = options.conversation;
      let rootId = args.commentId;
      let attachments;
      if (preparedFiles.length > 0) {
        if (!spaceId && !conversationId) {
          const threadRes = await httpRequest({
            runtime: ctx.runtime,
            method: 'POST',
            path: '/portal_comments',
            body: { mode: 'thread', comment_id: args.commentId },
          });
          const root = threadRes.payload?.comments?.[0];
          if (!root?.space_id && !root?.conversation_thread_id) {
            throw usageError('Could not resolve the comment thread’s Space or conversation for file upload; pass --space or --conversation.');
          }
          spaceId = root.space_id || undefined;
          conversationId = root.conversation_thread_id || undefined;
          rootId = root.id || rootId;
        }
        attachments = await uploadCommentFiles(ctx, { spaceId, conversationId }, preparedFiles);
      }
      const requestId = options.requestId || nextIdempotencyKey(ctx.globalOptions || {});
      return postComments(ctx, 'reply', {
        space_id: spaceId,
        conversation_id: conversationId,
        root_id: rootId,
        body: options.body ?? '',
        answer_to: options.answerTo,
        ...question,
        attachments,
        request_id: requestId,
      }, { mutating: true, humanSummary: formatSingleComment });
    },
  },
  {
    command_path: ['comments', 'answer'],
    summary: 'Record an answer on a comment question (check, choice or input).',
    when_to_use: 'Answer a comment’s question with the chosen option or text. Agents can close their own questions once decided.',
    args_schema: {
      arguments: [commentArgument],
      options: [
        { flags: '--answer <text>', description: 'The answer value (must match one of the options for needs=choice).' },
        optionalSpaceOption,
        optionalConversationOption,
      ],
    },
    examples: ['notis comments answer <comment-id> --answer "Ship"'],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      const answer = requireText(ctx.options.answer, '--answer');
      return postComments(ctx, 'answer', {
        id: ctx.args.commentId,
        answer,
        space_id: ctx.options.space,
        conversation_id: ctx.options.conversation,
      }, { mutating: true, humanSummary: formatSingleComment });
    },
  },
  {
    command_path: ['comments', 'edit'],
    summary: 'Edit the body of a comment you wrote.',
    when_to_use: 'Correct or update the text of an existing comment you authored.',
    args_schema: {
      arguments: [commentArgument],
      options: [
        { flags: '--body <text>', description: 'Replacement comment text.' },
        optionalSpaceOption,
        optionalConversationOption,
      ],
    },
    examples: ['notis comments edit <comment-id> --body "Updated wording."'],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      const body = requireText(ctx.options.body, '--body');
      return postComments(ctx, 'edit', {
        id: ctx.args.commentId,
        body,
        space_id: ctx.options.space,
        conversation_id: ctx.options.conversation,
      }, { mutating: true, humanSummary: formatSingleComment });
    },
  },
  {
    command_path: ['comments', 'delete'],
    summary: 'Delete a comment (soft delete; first comments move to the Bin).',
    when_to_use: 'Delete a comment you authored (or, as a person with edit rights, another comment in the Space or conversation).',
    args_schema: { arguments: [commentArgument], options: [optionalSpaceOption, optionalConversationOption] },
    examples: ['notis comments delete <comment-id>'],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      return postComments(ctx, 'delete', {
        id: ctx.args.commentId,
        space_id: ctx.options.space,
        conversation_id: ctx.options.conversation,
      }, { mutating: true, humanSummary: formatSingleComment });
    },
  },
  {
    command_path: ['comments', 'restore'],
    summary: 'Restore a deleted comment back to open.',
    when_to_use: 'Undo deleting a comment.',
    args_schema: { arguments: [commentArgument], options: [optionalSpaceOption, optionalConversationOption] },
    examples: ['notis comments restore <comment-id>'],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      return postComments(ctx, 'restore', {
        id: ctx.args.commentId,
        space_id: ctx.options.space,
        conversation_id: ctx.options.conversation,
      }, { mutating: true, humanSummary: formatSingleComment });
    },
  },
  {
    command_path: ['comments', 'archive'],
    summary: 'Mark a comment thread Done (archived).',
    when_to_use: 'Archive an open comment thread by its first comment ID (people only; agents are refused by policy).',
    args_schema: { arguments: [commentArgument], options: [optionalSpaceOption, optionalConversationOption] },
    examples: ['notis comments archive <comment-id>'],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      return postComments(ctx, 'archive', {
        root_id: ctx.args.commentId,
        space_id: ctx.options.space,
        conversation_id: ctx.options.conversation,
      }, { mutating: true, humanSummary: formatSingleComment });
    },
  },
  {
    command_path: ['comments', 'unarchive'],
    summary: 'Reopen an archived (Done) comment thread.',
    when_to_use: 'Move a Done comment thread back to open (people only; agents are refused by policy).',
    args_schema: { arguments: [commentArgument], options: [optionalSpaceOption, optionalConversationOption] },
    examples: ['notis comments unarchive <comment-id>'],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      return postComments(ctx, 'unarchive', {
        root_id: ctx.args.commentId,
        space_id: ctx.options.space,
        conversation_id: ctx.options.conversation,
      }, { mutating: true, humanSummary: formatSingleComment });
    },
  },
  {
    command_path: ['comments', 'later'],
    summary: 'Put an open comment thread off to Later, or bring it back with --undo.',
    when_to_use: 'Defer an open comment thread out of Focus into Later (for you only), or bring it back immediately.',
    args_schema: {
      arguments: [commentArgument],
      options: [
        { flags: '--undo', description: 'Bring the thread back from Later immediately (sends later: false).' },
        optionalSpaceOption,
        optionalConversationOption,
      ],
    },
    examples: [
      'notis comments later <comment-id>',
      'notis comments later <comment-id> --undo',
    ],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      return postComments(ctx, 'later', {
        root_id: ctx.args.commentId,
        later: !ctx.options.undo,
        space_id: ctx.options.space,
        conversation_id: ctx.options.conversation,
      }, {
        mutating: true,
        humanSummary: (payload) => (payload?.later_at
          ? `Deferred ${payload.root_id} to Later (${payload.later_at}).`
          : `Brought ${payload?.root_id || ctx.args.commentId} back from Later.`),
      });
    },
  },
  {
    command_path: ['comments', 'links'],
    summary: 'Inspect which conversation threads one or more comment threads go to.',
    when_to_use: 'Check the ordered conversation links (primary first) or outside-agent claims for comment threads.',
    args_schema: {
      arguments: [{ token: '<comment-id...>', key: 'commentIds', description: 'One or more first-comment IDs (up to 200).' }],
      options: [optionalSpaceOption, optionalConversationOption],
    },
    examples: ['notis comments links <comment-id>', 'notis comments links <comment-id-1> <comment-id-2>'],
    mutates: false,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      const ids = Array.isArray(ctx.args.commentIds) ? ctx.args.commentIds : [ctx.args.commentIds].filter(Boolean);
      if (ids.length === 0 || ids.length > 200) {
        throw usageError('Pass between 1 and 200 comment IDs.');
      }
      return postComments(ctx, 'links', {
        root_ids: ids,
        space_id: ctx.options.space,
        conversation_id: ctx.options.conversation,
      });
    },
  },
  {
    command_path: ['comments', 'link'],
    summary: 'Link a comment thread to an existing conversation thread or a new thread on a harness.',
    when_to_use: 'Route replies on a comment thread to a specific Notis conversation thread, a new harness thread, or none.',
    args_schema: {
      arguments: [commentArgument],
      options: [
        { flags: '--thread <thread-id>', description: 'Link to an existing conversation thread ID of yours.' },
        { flags: '--new-thread <harness>', description: 'Start a new thread on this harness with the next reply (e.g. notis, codex, claude, none).' },
        { flags: '--no-primary', description: 'Add after existing links instead of putting it first.' },
        optionalSpaceOption,
        optionalConversationOption,
      ],
    },
    examples: [
      'notis comments link <comment-id> --thread <thread-id>',
      'notis comments link <comment-id> --new-thread codex',
    ],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      const { options, args } = ctx;
      const hasThread = Boolean(options.thread);
      const hasNew = Boolean(options.newThread);
      if (hasThread === hasNew) {
        throw usageError('Pass exactly one of --thread <thread-id> or --new-thread <harness>.');
      }
      if (hasNew && !HARNESSES.has(options.newThread)) {
        throw usageError(`Pass --new-thread as one of: ${[...HARNESSES].join(', ')}.`);
      }
      return postComments(ctx, 'link', {
        root_id: args.commentId,
        thread_id: options.thread,
        new_thread: options.newThread,
        primary: options.primary !== false,
        space_id: options.space,
        conversation_id: options.conversation,
      }, { mutating: true });
    },
  },
  {
    command_path: ['comments', 'unlink'],
    summary: 'Remove a conversation thread link from a comment thread.',
    when_to_use: 'Disconnect a linked conversation thread (or pending new-thread link with --pending) from a comment thread.',
    args_schema: {
      arguments: [commentArgument],
      options: [
        { flags: '--thread <thread-id>', description: 'Linked conversation thread ID to remove.' },
        { flags: '--pending', description: 'Remove the pending new-thread link (thread_id: null).' },
        optionalSpaceOption,
        optionalConversationOption,
      ],
    },
    examples: [
      'notis comments unlink <comment-id> --thread <thread-id>',
      'notis comments unlink <comment-id> --pending',
    ],
    mutates: true,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      const { options, args } = ctx;
      const hasThread = Boolean(options.thread);
      const pending = Boolean(options.pending);
      if (hasThread === pending) {
        throw usageError('Pass exactly one of --thread <thread-id> or --pending.');
      }
      return postComments(ctx, 'unlink', {
        root_id: args.commentId,
        thread_id: pending ? null : options.thread,
        space_id: options.space,
        conversation_id: options.conversation,
      }, { mutating: true });
    },
  },
  {
    command_path: ['comments', 'page-link'],
    summary: 'Get the Portal path that opens a comment thread on its page or conversation.',
    when_to_use: 'Get the exact page link and in-place view link for a comment thread (root or reply ID).',
    args_schema: { arguments: [commentArgument], options: [optionalSpaceOption, optionalConversationOption] },
    examples: ['notis comments page-link <comment-id>'],
    mutates: false,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      return postComments(ctx, 'page_link', {
        root_id: ctx.args.commentId,
        space_id: ctx.options.space,
        conversation_id: ctx.options.conversation,
      }, {
        humanSummary: (payload) => (payload?.view_link && payload.view_link !== payload.link
          ? `link: ${payload.link}\nview_link: ${payload.view_link}`
          : String(payload?.link || '')),
      });
    },
  },
  {
    command_path: ['comments', 'marks'],
    summary: 'List a Space’s or conversation’s open comment threads marked Later or currently Running.',
    when_to_use: 'Match the Portal Comments switch’s Later and Running views for one Space or conversation.',
    args_schema: { arguments: [spaceArgument], options: [optionalConversationOption] },
    examples: ['notis comments marks <space-id>', 'notis comments marks --conversation <thread-id>'],
    mutates: false,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      const spaceId = ctx.args.spaceId;
      const conversationId = ctx.options.conversation;
      if (Boolean(spaceId) === Boolean(conversationId)) {
        throw usageError('Pass either <space-id> or --conversation <thread-id>, not both.');
      }
      return postComments(ctx, 'thread_marks', { space_id: spaceId, conversation_id: conversationId });
    },
  },
  {
    command_path: ['comments', 'viewer'],
    summary: 'Inspect your comment permissions, people and outside agents for a Space or conversation.',
    when_to_use: 'Check whether you can edit/comment on a Space or conversation and see who can be @mentioned there.',
    args_schema: { arguments: [spaceArgument], options: [optionalConversationOption] },
    examples: ['notis comments viewer <space-id>', 'notis comments viewer --conversation <thread-id>'],
    mutates: false,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      const spaceId = ctx.args.spaceId;
      const conversationId = ctx.options.conversation;
      if (Boolean(spaceId) === Boolean(conversationId)) {
        throw usageError('Pass either <space-id> or --conversation <thread-id>, not both.');
      }
      return postComments(ctx, 'viewer', { space_id: spaceId, conversation_id: conversationId });
    },
  },
  {
    command_path: ['comments', 'best-match'],
    summary: 'Find the conversation thread a new comment on a Space, page, or conversation would route to.',
    when_to_use: 'Preview the Portal’s default routing target for a new comment before creating or linking one.',
    args_schema: {
      arguments: [spaceArgument],
      options: [
        optionalConversationOption,
        { flags: '--page <record-key>', description: 'Optional record key of the page.' },
        { flags: '--page-context <json>', description: 'Optional page context JSON object.' },
      ],
    },
    examples: [
      'notis comments best-match <space-id>',
      'notis comments best-match <space-id> --page <record-key>',
      'notis comments best-match --conversation <thread-id>',
    ],
    mutates: false,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      const spaceId = ctx.args.spaceId;
      const conversationId = ctx.options.conversation;
      if (Boolean(spaceId) === Boolean(conversationId)) {
        throw usageError('Pass either <space-id> or --conversation <thread-id>, not both.');
      }
      const pageContext = parseMaybeJson(ctx.options.pageContext, '--page-context');
      if (pageContext !== undefined && (!pageContext || typeof pageContext !== 'object' || Array.isArray(pageContext))) {
        throw usageError('--page-context must be a JSON object.');
      }
      return postComments(ctx, 'best_match', {
        space_id: spaceId,
        conversation_id: conversationId,
        record_key: ctx.options.page !== undefined ? parsePage(ctx.options.page) : undefined,
        page_context: pageContext,
      });
    },
  },
  {
    command_path: ['comments', 'thread-ranks'],
    summary: 'List your conversation threads ranked by recent use (the Portal thread picker order).',
    when_to_use: 'Order conversation threads the same way the Portal’s comment thread picker does.',
    args_schema: { arguments: [], options: [] },
    examples: ['notis comments thread-ranks'],
    mutates: false,
    idempotent: true,
    require_auth: true,
    backend_call: { type: 'http', path: '/portal_comments' },
    handler(ctx) {
      return postComments(ctx, 'thread_ranks', {});
    },
  },
];
