import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { COMMAND_SPECS, GROUP_SUMMARIES } from '../src/command-specs/index.js';

function context(path, options = {}, args = {}, globalOptions = {}) {
  const spec = COMMAND_SPECS.find((value) => value.command_path.join(' ') === path);
  assert.ok(spec, path);
  return {
    spec,
    options,
    args,
    globalOptions,
    runtime: {
      credentialKind: 'env',
      profileName: 'comments-unit-only',
      jwt: 'fixture-not-a-real-credential',
      apiBase: 'https://fixture.invalid',
      timeoutMs: 1000,
      cliVersion: 'fixture',
    },
    output: { emitSuccess: (value) => value },
  };
}

function recordFetch(t, responder = () => ({ ok: true })) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = request.body ? JSON.parse(request.body) : undefined;
    const call = { url, method: request.method, body };
    calls.push(call);
    const payload = typeof responder === 'function' ? responder(call, calls.length - 1) : responder;
    return new Response(JSON.stringify(payload), { status: 200 });
  });
  return calls;
}

async function run(path, options = {}, args = {}, globalOptions = {}) {
  const ctx = context(path, options, args, globalOptions);
  return ctx.spec.handler(ctx);
}

test('all 20 comments commands and group summary are registered', () => {
  const paths = COMMAND_SPECS.map((spec) => spec.command_path.join(' '));
  for (const path of [
    'comments list',
    'comments waiting',
    'comments read',
    'comments create',
    'comments reply',
    'comments answer',
    'comments edit',
    'comments delete',
    'comments restore',
    'comments archive',
    'comments unarchive',
    'comments later',
    'comments links',
    'comments link',
    'comments unlink',
    'comments page-link',
    'comments marks',
    'comments viewer',
    'comments best-match',
    'comments thread-ranks',
  ]) {
    assert.ok(paths.includes(path), path);
  }
  assert.ok(GROUP_SUMMARIES.comments);
});

test('comments list routes across open_threads, waiting, later, thread, space-filtered open_threads, space threads, and single-page list', async (t) => {
  const openThreadsPayload = {
    spaces: [
      {
        space_id: 'sp-1',
        name: 'Tickets',
        pages: [
          {
            page_key: 'rec-1',
            title: 'Bug 1',
            threads: [
              {
                comment: { id: 'c-1', author: { name: 'Fred' }, body: 'Ship today?', needs: 'choice', options: ['Yes', 'No'] },
                replies: 1,
                waiting: true,
                later: false,
              },
            ],
          },
          {
            page_key: null,
            title: 'Tickets',
            threads: [
              {
                comment: { id: 'c-2', author: { name: 'Fred' }, body: 'Home question' },
                replies: 0,
                waiting: true,
                later: false,
              },
            ],
          },
        ],
      },
      {
        space_id: 'sp-2',
        name: 'Notes',
        pages: [
          {
            page_key: null,
            title: 'Notes',
            threads: [
              {
                comment: { id: 'c-3', author: { name: 'Ada' }, body: 'Other space' },
                replies: 0,
                waiting: true,
                later: false,
              },
            ],
          },
        ],
      },
    ],
    total: 3,
    truncated: false,
  };
  const calls = recordFetch(t, (call) => {
    if (call.body.mode === 'open_threads') {
      if (call.body.space_id) {
        return {
          ...openThreadsPayload,
          conversations: [
            {
              conversation_id: 'thr-conv-1',
              title: 'Launch plan',
              threads: [
                {
                  comment: { id: 'c-conv-1', author: { name: 'Flo' }, body: 'Conversation note' },
                  replies: 0,
                  waiting: true,
                  later: false,
                },
              ],
            },
          ],
          total: 4,
        };
      }
      return openThreadsPayload;
    }
    return {
      comments: [{ id: 'c-10', author: { name: 'Flo' }, body: 'Top', thread_root_id: null }],
      counts: { open: 1, done: 0 },
      revision: 7,
      next: '2026-12-07T10:00:00Z~c-10',
    };
  });

  // 1. Default cross-Space open_threads
  const all = await run('comments list');
  assert.equal(calls[0].url, 'https://fixture.invalid/portal_comments');
  assert.deepEqual(calls[0].body, { mode: 'open_threads' });
  assert.match(all.humanSummary, /Tickets \(sp-1\)/);
  assert.match(all.humanSummary, /options: Yes \| No/);
  assert.match(all.humanSummary, /Total: 3/);

  // 2. Focus (--waiting) and Later (--later)
  await run('comments list', { waiting: true });
  assert.deepEqual(calls[1].body, { mode: 'open_threads', waiting: true });
  await run('comments list', { later: true });
  assert.deepEqual(calls[2].body, { mode: 'open_threads', later: true });

  // 3. Conversation-filtered (--thread, with --done and --waiting)
  await run('comments list', { thread: 'thr-1', done: true });
  assert.deepEqual(calls[3].body, { mode: 'open_threads', thread_id: 'thr-1', done: true });
  await run('comments list', { thread: 'thr-1', waiting: true });
  assert.deepEqual(calls[4].body, { mode: 'open_threads', thread_id: 'thr-1', waiting: true });

  // 4. Space + --waiting sends space_id to open_threads, filters page client-side, and strips conversations
  const spaceWaiting = await run('comments list', { space: 'sp-1', waiting: true, page: 'home' });
  assert.deepEqual(calls[5].body, { mode: 'open_threads', space_id: 'sp-1', waiting: true });
  assert.equal(spaceWaiting.data.total, 1);
  assert.equal(spaceWaiting.data.spaces.length, 1);
  assert.equal(spaceWaiting.data.spaces[0].pages[0].page_key, null);
  assert.deepEqual(spaceWaiting.data.conversations ?? [], []);
  assert.doesNotMatch(spaceWaiting.humanSummary, /Launch plan/);

  // 5. Single-Space whole-page read uses mode: 'list'
  await run('comments list', { space: 'sp-1', page: 'home', sinceRevision: '3' });
  assert.deepEqual(calls[6].body, { mode: 'list', space_id: 'sp-1', page_key: null, since_revision: 3 });

  // 6. Single-Space paginated read uses mode: 'threads'
  const paged = await run('comments list', {
    space: 'sp-1',
    status: 'done',
    limit: '25',
    before: '2026-12-07T10:00:00Z~c-10',
    root: ['c-1', 'c-2'],
    include: ['c-3'],
  });
  assert.deepEqual(calls[7].body, {
    mode: 'threads',
    space_id: 'sp-1',
    page_key: 'all',
    status: 'done',
    limit: 25,
    before: '2026-12-07T10:00:00Z~c-10',
    roots: ['c-1', 'c-2'],
    include: ['c-3'],
  });
  assert.match(paged.humanSummary, /More threads: rerun with --before '2026-12-07T10:00:00Z~c-10'/);
});

test('comments waiting and read send exact payloads and format human summaries', async (t) => {
  const calls = recordFetch(t, (call) => {
    if (call.body.mode === 'waiting') {
      return { total: 5, spaces: { 'sp-1': 4, 'sp-2': 1 }, pages: { 'sp-1': { 'rec-1': 3, '': 1 }, 'sp-2': { '': 1 } } };
    }
    return {
      comments: [
        { id: 'c-1', author: { name: 'Fred' }, body: 'Ship?', needs: 'choice', options: ['Yes', 'No'], recommended: 'Yes' },
        { id: 'c-2', author: { name: 'Flo' }, body: 'Yes', thread_root_id: 'c-1', answer: 'Yes' },
      ],
    };
  });

  const waiting = await run('comments waiting');
  assert.deepEqual(calls[0].body, { mode: 'waiting' });
  assert.match(waiting.humanSummary, /5 waiting comment threads across 2 Spaces/);
  assert.match(waiting.humanSummary, /sp-1: 4 waiting across 2 pages/);

  const thread = await run('comments read', {}, { commentId: 'c-2' });
  assert.deepEqual(calls[1].body, { mode: 'thread', comment_id: 'c-2' });
  assert.match(thread.humanSummary, /options: Yes \(recommended\) \| No/);
  assert.match(thread.humanSummary, /↳ c-2 · Flo: Yes/);
});

test('comments create and reply send anchors, question options, request_id, and uploaded attachments', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'notis-comments-test-'));
  const filePath = join(dir, 'note.txt');
  writeFileSync(filePath, 'hello attachment');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const calls = recordFetch(t, (call) => {
    if (call.body.mode === 'upload') {
      return { file: { path: 'comments/sp-1/note.txt', name: call.body.name, size: call.body.size, type: 'text/plain' } };
    }
    if (call.body.mode === 'thread') {
      return { comments: [{ id: 'c-root', space_id: 'sp-resolved' }] };
    }
    return { comment: { id: 'c-new', author: { name: 'Fred' }, body: call.body.body } };
  });

  await run(
    'comments create',
    {
      body: 'Pick one',
      page: 'rec-9',
      view: 'detail',
      anchorMode: 'text',
      quote: 'hello',
      prefix: 'say ',
      suffix: ' world',
      field: 'body',
      needs: 'choice',
      option: ['Ship', 'Wait'],
      recommended: 'Ship',
      optionDetail: ['Ship=Go now'],
      optionDetails: '{"Wait":"Hold for tomorrow"}',
      file: [filePath],
      requestId: 'req-create-1',
    },
    { spaceId: 'sp-1' },
  );

  assert.equal(calls[0].body.mode, 'upload');
  assert.equal(calls[0].body.space_id, 'sp-1');
  assert.equal(calls[0].body.name, 'note.txt');
  assert.equal(calls[0].body.content_base64, Buffer.from('hello attachment').toString('base64'));
  assert.deepEqual(calls[1].body, {
    mode: 'insert',
    space_id: 'sp-1',
    page_key: 'rec-9',
    view: 'detail',
    body: 'Pick one',
    anchor_mode: 'text',
    quote: 'hello',
    prefix: 'say ',
    suffix: ' world',
    field: 'body',
    needs: 'choice',
    options: ['Ship', 'Wait'],
    recommended: 'Ship',
    option_details: { Wait: 'Hold for tomorrow', Ship: 'Go now' },
    attachments: [{ path: 'comments/sp-1/note.txt', name: 'note.txt', size: 16, type: 'text/plain' }],
    request_id: 'req-create-1',
  });

  // Reply with --file and no --space resolves space_id via mode: 'thread' first
  await run(
    'comments reply',
    {
      body: 'Attached proof',
      answerTo: 'c-q',
      file: [filePath],
      requestId: 'req-reply-1',
    },
    { commentId: 'c-reply-id' },
  );

  assert.deepEqual(calls[2].body, { mode: 'thread', comment_id: 'c-reply-id' });
  assert.equal(calls[3].body.mode, 'upload');
  assert.equal(calls[3].body.space_id, 'sp-resolved');
  assert.deepEqual(calls[4].body, {
    mode: 'reply',
    space_id: 'sp-resolved',
    root_id: 'c-root',
    body: 'Attached proof',
    answer_to: 'c-q',
    attachments: [{ path: 'comments/sp-1/note.txt', name: 'note.txt', size: 16, type: 'text/plain' }],
    request_id: 'req-reply-1',
  });
});

test('comments answer, edit, delete, restore, archive, unarchive, and later send exact payloads', async (t) => {
  const calls = recordFetch(t, (call) => {
    if (call.body.mode === 'later') {
      return { root_id: call.body.root_id, later_at: call.body.later ? '2026-12-07T14:00:00Z' : null };
    }
    return { comment: { id: call.body.id || call.body.root_id, author: { name: 'Fred' }, body: 'ok' } };
  });

  await run('comments answer', { answer: 'Ship', space: 'sp-1' }, { commentId: 'c-1' });
  await run('comments edit', { body: 'Edited text' }, { commentId: 'c-1' });
  await run('comments delete', {}, { commentId: 'c-1' });
  await run('comments restore', { space: 'sp-1' }, { commentId: 'c-1' });
  await run('comments archive', {}, { commentId: 'c-1' });
  await run('comments unarchive', {}, { commentId: 'c-1' });
  const deferred = await run('comments later', {}, { commentId: 'c-1' });
  const resumed = await run('comments later', { undo: true }, { commentId: 'c-1' });

  assert.deepEqual(calls.map((c) => c.body), [
    { mode: 'answer', id: 'c-1', answer: 'Ship', space_id: 'sp-1' },
    { mode: 'edit', id: 'c-1', body: 'Edited text' },
    { mode: 'delete', id: 'c-1' },
    { mode: 'restore', id: 'c-1', space_id: 'sp-1' },
    { mode: 'archive', root_id: 'c-1' },
    { mode: 'unarchive', root_id: 'c-1' },
    { mode: 'later', root_id: 'c-1', later: true },
    { mode: 'later', root_id: 'c-1', later: false },
  ]);
  assert.match(deferred.humanSummary, /Deferred c-1 to Later/);
  assert.match(resumed.humanSummary, /Brought c-1 back from Later/);
});

test('comments links, link, unlink, page-link, marks, viewer, best-match, and thread-ranks send exact payloads', async (t) => {
  const calls = recordFetch(t, (call) => {
    if (call.body.mode === 'page_link') {
      return { link: '/tickets/tickets-sp1?ticket=rec-1&comment=c-1', view_link: '/tickets/tickets-sp1?comment=c-1' };
    }
    return { ok: true };
  });

  await run('comments links', {}, { commentIds: ['c-1', 'c-2'] });
  await run('comments link', { thread: 'thr-1' }, { commentId: 'c-1' });
  await run('comments link', { newThread: 'codex', primary: false }, { commentId: 'c-1' });
  await run('comments unlink', { thread: 'thr-1' }, { commentId: 'c-1' });
  await run('comments unlink', { pending: true }, { commentId: 'c-1' });
  const pageLink = await run('comments page-link', {}, { commentId: 'c-1' });
  await run('comments marks', {}, { spaceId: 'sp-1' });
  await run('comments viewer', {}, { spaceId: 'sp-1' });
  await run('comments best-match', { page: 'rec-1', pageContext: '{"title":"Bug"}' }, { spaceId: 'sp-1' });
  await run('comments best-match', { page: 'home' }, { spaceId: 'sp-1' });
  await run('comments thread-ranks');

  assert.deepEqual(calls.map((c) => c.body), [
    { mode: 'links', root_ids: ['c-1', 'c-2'] },
    { mode: 'link', root_id: 'c-1', thread_id: 'thr-1', primary: true },
    { mode: 'link', root_id: 'c-1', new_thread: 'codex', primary: false },
    { mode: 'unlink', root_id: 'c-1', thread_id: 'thr-1' },
    { mode: 'unlink', root_id: 'c-1', thread_id: null },
    { mode: 'page_link', root_id: 'c-1' },
    { mode: 'thread_marks', space_id: 'sp-1' },
    { mode: 'viewer', space_id: 'sp-1' },
    { mode: 'best_match', space_id: 'sp-1', record_key: 'rec-1', page_context: { title: 'Bug' } },
    { mode: 'best_match', space_id: 'sp-1', record_key: null },
    { mode: 'thread_ranks' },
  ]);
  assert.match(pageLink.humanSummary, /link: \/tickets\/tickets-sp1\?ticket=rec-1&comment=c-1/);
  assert.match(pageLink.humanSummary, /view_link: \/tickets\/tickets-sp1\?comment=c-1/);
});

test('comments commands reject invalid combinations and inputs before any HTTP request', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'notis-comments-bad-'));
  const emptyFile = join(dir, 'empty.txt');
  writeFileSync(emptyFile, '');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const calls = recordFetch(t);
  const badCases = [
    ['comments list', { waiting: true, later: true }, {}],
    ['comments list', { done: true }, {}],
    ['comments list', { thread: 't1', done: true, waiting: true }, {}],
    ['comments list', { thread: 't1', done: true, later: true }, {}],
    ['comments list', { status: 'archived', space: 'sp-1' }, {}],
    ['comments list', { limit: '0', space: 'sp-1' }, {}],
    ['comments list', { limit: '201', space: 'sp-1' }, {}],
    ['comments list', { status: 'open' }, {}],
    ['comments list', { page: 'home' }, {}],
    ['comments list', { space: 'sp-1', waiting: true, limit: '10' }, {}],
    ['comments create', {}, { spaceId: 'sp-1' }],
    ['comments create', { body: 'Hi', file: [emptyFile] }, { spaceId: 'sp-1' }],
    ['comments create', { body: 'Hi', needs: 'choice' }, { spaceId: 'sp-1' }],
    ['comments create', { body: 'Hi', needs: 'choice', option: ['A'], recommended: 'B' }, { spaceId: 'sp-1' }],
    ['comments create', { body: 'Hi', needs: 'check', recommended: 'A' }, { spaceId: 'sp-1' }],
    ['comments create', { body: 'Hi', anchorMode: 'invalid' }, { spaceId: 'sp-1' }],
    ['comments create', { body: 'Hi', timeStart: '10', timeEnd: '5' }, { spaceId: 'sp-1' }],
    ['comments reply', { body: '   ' }, { commentId: 'c-1' }],
    ['comments reply', { body: 'Hi', file: [join(dir, 'missing.txt')] }, { commentId: 'c-1' }],
    ['comments reply', { body: 'Hi', file: [emptyFile] }, { commentId: 'c-1' }],
    ['comments answer', {}, { commentId: 'c-1' }],
    ['comments edit', { body: '' }, { commentId: 'c-1' }],
    ['comments links', {}, { commentIds: [] }],
    ['comments link', {}, { commentId: 'c-1' }],
    ['comments link', { thread: 't1', newThread: 'notis' }, { commentId: 'c-1' }],
    ['comments link', { newThread: 'bogus' }, { commentId: 'c-1' }],
    ['comments unlink', {}, { commentId: 'c-1' }],
    ['comments unlink', { thread: 't1', pending: true }, { commentId: 'c-1' }],
    ['comments best-match', { pageContext: '[1,2]' }, { spaceId: 'sp-1' }],
  ];
  for (const [path, options, args] of badCases) {
    await assert.rejects(async () => run(path, options, args), `${path} ${JSON.stringify(options)}`);
  }
  assert.equal(calls.length, 0);
});

test('comments commands support --conversation across reads, writes, and metadata and reject --space + --conversation', async (t) => {
  const calls = recordFetch(t, (call) => {
    if (call.body.mode === 'open_threads') {
      return {
        spaces: [],
        conversations: [{
          conversation_id: 'thr-conv-1',
          title: 'Launch plan',
          threads: [{
            comment: { id: 'c-conv-1', author: { name: 'Flo' }, body: 'Review intro' },
            replies: 0,
            waiting: true,
          }],
        }],
        total: 1,
      };
    }
    if (call.body.mode === 'waiting') {
      return { total: 1, spaces: {}, conversations: { 'thr-conv-1': 1 } };
    }
    if (call.body.mode === 'page_link') {
      return { link: '/manage/thr-conv-1?comment=c-conv-1', view_link: '/manage/thr-conv-1?comment=c-conv-1' };
    }
    if (call.body.mode === 'thread') {
      return { root: { id: 'c-conv-1', conversation_thread_id: 'thr-conv-1', body: 'Root' }, replies: [] };
    }
    return { comment: { id: 'c-conv-1', author: { name: 'Flo' }, body: 'ok' }, comments: [] };
  });

  const listed = await run('comments list', { conversation: 'thr-conv-1' });
  await run('comments list', { conversation: 'thr-conv-1', status: 'open', limit: '50' });
  const waiting = await run('comments waiting', {});
  await run('comments create', { conversation: 'thr-conv-1', body: 'Clarify step 2', quote: 'step 2', anchorMode: 'text', requestId: 'req-conv-1' });
  await run('comments reply', { conversation: 'thr-conv-1', body: 'Done', requestId: 'req-conv-2' }, { commentId: 'c-conv-1' });
  await run('comments viewer', { conversation: 'thr-conv-1' });
  await run('comments marks', { conversation: 'thr-conv-1' });
  await run('comments best-match', { conversation: 'thr-conv-1' });
  const pageLink = await run('comments page-link', { conversation: 'thr-conv-1' }, { commentId: 'c-conv-1' });
  await run('comments later', { conversation: 'thr-conv-1' }, { commentId: 'c-conv-1' });

  assert.deepEqual(calls.map((c) => c.body), [
    { mode: 'list', conversation_id: 'thr-conv-1' },
    { mode: 'threads', conversation_id: 'thr-conv-1', status: 'open', limit: 50 },
    { mode: 'waiting' },
    { mode: 'insert', conversation_id: 'thr-conv-1', body: 'Clarify step 2', anchor_mode: 'text', quote: 'step 2', request_id: 'req-conv-1' },
    { mode: 'reply', conversation_id: 'thr-conv-1', root_id: 'c-conv-1', body: 'Done', request_id: 'req-conv-2' },
    { mode: 'viewer', conversation_id: 'thr-conv-1' },
    { mode: 'thread_marks', conversation_id: 'thr-conv-1' },
    { mode: 'best_match', conversation_id: 'thr-conv-1' },
    { mode: 'page_link', conversation_id: 'thr-conv-1', root_id: 'c-conv-1' },
    { mode: 'later', conversation_id: 'thr-conv-1', root_id: 'c-conv-1', later: true },
  ]);
  assert.match(waiting.humanSummary, /thr-conv-1/);
  assert.match(pageLink.humanSummary, /\/manage\/thr-conv-1\?comment=c-conv-1/);
  assert.equal(listed.data.comments.length, 0);

  // Reject passing both space and --conversation.
  await assert.rejects(async () => run('comments create', { conversation: 'thr-conv-1', body: 'Both' }, { spaceId: 'sp-1' }));
  await assert.rejects(async () => run('comments list', { space: 'sp-1', conversation: 'thr-conv-1' }));
});
