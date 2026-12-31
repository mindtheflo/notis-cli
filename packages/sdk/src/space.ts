/** Portable Space source contracts. Grants and account identities are host-owned. */
import type { HandoverPayload, NotisRuntime, NotisRuntimeUI, SubscribeDatabaseOptions, ToolInputSchema } from './runtime';
import type { NativeFilter, NativeMutationReceipt, NativeQuery } from './nativeData';
import { SdkQueryError, type QueryErrorKey } from './queryErrors';

export type SpaceJson = null | boolean | number | string | SpaceJson[] | { [key: string]: SpaceJson };

/** Exact server template format; slots are data, never JavaScript inference. */
export interface SpaceActionTemplate {
  tool: string;
  inputs: ToolInputSchema;
  arguments: Record<string, SpaceJson>;
  /** Only the Space's editors can call it; the public never sees it. Default: public. */
  editorsOnly?: true;
}

/**
 * Explorer reads with the signed-in viewer's own authority: everything that viewer can
 * already open, never the Space owner's or an action issuer's. Read-only, no grant, no
 * billing, never on a Site or anonymous link.
 */
export type SpaceViewerReadFamily = 'databases' | 'skills' | 'usage';
export type SpaceViewerReadOperation = 'list_databases' | 'get_database' | 'query_database' | 'list_skills' | 'get_skill' | 'read_usage';
export const SPACE_VIEWER_READ_OPERATIONS: Readonly<Record<SpaceViewerReadOperation, SpaceViewerReadFamily>> = Object.freeze({
  list_databases: 'databases', get_database: 'databases', query_database: 'databases', list_skills: 'skills', get_skill: 'skills', read_usage: 'usage',
});

/**
 * Space cloud computer access, declared as `cloudComputer` in `defineSpace`.
 * `read`: facts and the Space folder. `shell`: also commands, background jobs, file writes and services.
 * Always the signed-in viewer's own cloud computer, after that viewer allows it; never on a Site, a link or an
 * agent render.
 */
export type SpaceCloudComputerLevel = 'read' | 'shell';

/**
 * One agent a Space wakes, declared in `defineSpace({ agents })`.
 * `on: 'comments'`: the comments of this Space (a person's new comment, reply, answer or edit). `on: { database }`:
 * changes to one of its databases. `event` narrows to new items (`created`) or changes (`changed`).
 * `thread`: `best_match` (the person's thread linked to the item, else a new one linked to it) or `space`
 * (one thread per Space and person). `runtime`: hosted (`notis`) or a coding agent on the person's Cloud
 * Computer. `wake: 'sent'` wakes only for comments sent to the agent: replies to and answers on its own comments, an @ of
 * it, and a person's comment linked to one of their threads (the destination the comment box shows, SPC-2080).
 */
export interface SpaceAgentDeclaration {
  id: string;
  on: 'comments' | { database: string; event?: 'created' | 'changed' };
  event?: 'created' | 'changed';
  thread?: 'best_match' | 'space';
  runtime?: 'notis' | 'cloud_computer';
  skill?: string;
  wake?: 'all' | 'sent';
  /**
   * @deprecated Comments live in the Space's comment store, not in a database: comment agents (`on: 'comments'`) read
   * no columns. Kept for database agents of older Spaces.
   */
  columns?: { thread?: string; scope?: string; answer?: string; author?: string };
}
/** The thread an item (a record, or the Space itself) continues, from the Space's thread rule. */
export interface SpaceItemThread {
  /** Null when nothing matches yet: the first message creates the thread and links it to the item. */
  thread_id: string | null;
  rule: 'best_match' | 'space';
  /** How closely the thread matches: record, view_params, view, space; null when none. */
  level: 'record' | 'view_params' | 'view' | 'space' | null;
}
/** One Space agent's latest wake-up for the viewer (`useAgentQueue`). */
export interface SpaceAgentQueue {
  status: 'idle' | 'queued' | 'working' | 'failed' | 'done';
  thread_id: string | null;
  /** Items waiting in the quiet window. */
  pending: number;
  updated_at: string | null;
}
export interface SpaceAgentsStatus {
  declared: string[];
  queue?: SpaceAgentQueue;
}
/** Space-only transport of the thread resolver and the agents' queue. */
export interface SpaceThreadsTransport {
  resolve(input?: { recordKey?: string }): Promise<SpaceItemThread>;
  /** Open a thread in the host's side chat, optionally with an unsent draft. */
  open(threadId: string, options?: { draft?: string }): Promise<boolean>;
  agentStatus(agentId: string, scope?: string): Promise<SpaceAgentsStatus>;
}

/** Words shown to people: one string, or one per language (`en` required). */
export type SpaceThreadItemText = string | { en: string; fr?: string };
/**
 * A condition on the item's last read. `path` starts with `data.` (the read action's answer) or `item.`
 * (the attached inputs); `*` in a path flattens a list, and a condition on a list matches when any value does.
 */
export type SpaceThreadItemCondition =
  | { path: string; equals: string | number | boolean | null }
  | { path: string; in: Array<string | number | boolean | null> }
  | { path: string; exists: boolean }
  | { all: SpaceThreadItemCondition[] }
  | { any: SpaceThreadItemCondition[] }
  | { not: SpaceThreadItemCondition };
/** One state of a kind. States are tried in order; the first whose `when` matches wins, and the last has no `when`. */
export interface SpaceThreadItemState {
  id: string;
  label: SpaceThreadItemText;
  /** `phosphor:<kebab-name>`, shown on the panel and on the thread's row. */
  icon: string;
  when?: SpaceThreadItemCondition;
  /** Reaching this state opens the panel and brings the thread back to the inbox, unread. */
  needsYou?: boolean;
  /** Notis stops reading an item in a final state (merged, closed). Never also `needsYou`. */
  final?: boolean;
}
/**
 * A confirmation asked once, in a Notis dialog, before the action runs. Templates like `{item.number}` apply.
 * A plain string is the title. In two languages, give each part as `{ en, fr }` (SPC-289):
 * `{ title: { en, fr } }`, never the whole confirmation as `{ en, fr }`.
 */
export type SpaceThreadItemConfirm = string
  | { title: SpaceThreadItemText; body?: SpaceThreadItemText; button?: SpaceThreadItemText };
/** A button on the item, run with the person's own connection to the tool's app. */
export interface SpaceThreadItemAction {
  label: SpaceThreadItemText;
  /** A connected app tool, such as `GITHUB_MERGE_A_PULL_REQUEST`. Give `tool` or `function`, not both. */
  tool?: string;
  /**
   * One of this Space's `functions`, run for the person who clicked, with `ctx.item` set to the item. Its
   * `arguments` are the function's input.
   */
  function?: string;
  /** Templated arguments: a whole-string placeholder such as `'{item.number}'` keeps its type. */
  arguments?: Record<string, unknown>;
  confirm?: SpaceThreadItemConfirm;
  /** The states it is offered in; every state that is not final when omitted. */
  states?: string[];
  primary?: boolean;
}
/**
 * A kind of live item agents attach to a thread (`LOCAL_NOTIS_THREAD_ITEMS`), such as a pull request.
 * Notis reads it through `read.action`, about every minute while the thread is open and every 15 minutes
 * otherwise, until a final state. Declare it on the Space's root view:
 *
 * ```ts
 * threadItems: { pull_request: {
 *   label: 'Pull request',
 *   inputs: { type: 'object', additionalProperties: false, required: ['owner', 'repo', 'number'],
 *     properties: { owner: { type: 'string' }, repo: { type: 'string' }, number: { type: 'integer' } } },
 *   read: { action: 'read_pull_request' },
 *   title: '#{item.number} {data.title}',
 *   states: [
 *     { id: 'merged', when: { path: 'data.merged', equals: true }, icon: 'phosphor:git-merge', label: 'Merged', final: true },
 *     { id: 'ready', icon: 'phosphor:git-pull-request', label: 'Ready to merge', needsYou: true },
 *   ],
 *   actions: { merge: { label: 'Merge', tool: 'GITHUB_MERGE_A_PULL_REQUEST', primary: true,
 *     arguments: { owner: '{item.owner}', repo: '{item.repo}', pull_number: '{item.number}' },
 *     confirm: { title: 'Merge #{item.number}?', button: 'Merge' } } },
 *   page: { params: { pr: '{item.number}' } },
 * } }
 * ```
 */
export interface SpaceThreadItemKind {
  label: SpaceThreadItemText;
  description?: string;
  /** A closed object schema of scalar fields: what an agent gives to attach one item. */
  inputs: { type: 'object'; properties: Record<string, Record<string, unknown>>; required?: string[]; additionalProperties: false };
  /** A read action of this view; its inputs default to the item's inputs by name. */
  read: { action: string; inputs?: Record<string, unknown> };
  title: string;
  /** An https link to the item where it lives ("Open on GitHub"). */
  url?: string;
  states: SpaceThreadItemState[];
  /** Summarises a list of checks into "2 of 9 failing": the latest run per `name` counts. */
  checks?: { list: string; name: string; state: string; passed: string[]; failed: string[] };
  actions?: Record<string, SpaceThreadItemAction>;
  /** This view draws the item in the thread's panel; it receives these params plus the item through `useThreadItem`. */
  page?: { params?: Record<string, string> };
  /**
   * One of this Space's functions, whose `input` is `threadSettleInput`: Notis runs it once per item and Space
   * revision, as the thread's owner, when a read first lands in a `final` state. It may archive the thread
   * (`ctx.threads.archive`). A function that uses the Cloud Computer waits on the item until its owner allows.
   */
  settle?: { function: string };
}
/** An attached item as Notis last read it. */
export interface SpaceThreadItem {
  id: string;
  kind: string;
  kind_label?: SpaceThreadItemText | null;
  thread_id: string;
  space_id: string;
  space?: { id: string; name: string | null; icon: string | null; has_page: boolean };
  inputs: Record<string, unknown>;
  state: string | null;
  state_label: SpaceThreadItemText | null;
  icon: string | null;
  needs_you: boolean;
  final: boolean;
  title: string;
  url: string | null;
  checks: { total: number; passed: number; failed: number; running: number } | null;
  /** The actions offered in the current state. */
  /** `fingerprint` names the exact declaration shown; a confirmed run sends it back so a changed one is refused. */
  actions: Array<{ id: string; label: SpaceThreadItemText; primary: boolean;
    confirm?: { title: SpaceThreadItemText; body?: SpaceThreadItemText; button?: SpaceThreadItemText };
    fingerprint?: string }>;
  /** The kind's `page.params`, filled in for this item. */
  page_params?: Record<string, unknown> | null;
  /** The read action's last answer (only on the item a page draws). */
  data?: unknown;
  attached_at?: string | null;
  refreshed_at: string | null;
  /** The code of the last failed read, kept until a read succeeds. */
  error: string | null;
  /**
   * Set while a hook or a settle of the item's Space waits for its owner to allow the Space's use of their Cloud
   * Computer: the item needs them, and the host's Allow opens the approval for this `revision`.
   */
  approval?: { space_id: string; revision: number; level: 'read' | 'shell' | null; reason: string | null;
    since: string | null; functions: string[] } | null;
  /**
   * The settle Notis started for the item: the Space revision, the function, the state it settled in and how it
   * ended (`pending` while it runs, then `ran`, `waiting`, `failed` or `dropped`; `abandoned` after three tries).
   */
  settled?: { revision: number; function: string; state: string | null; at: string;
    status?: 'pending' | 'ran' | 'waiting' | 'failed' | 'dropped' | 'abandoned' } | null;
}
export interface SpaceThreadItemRun {
  /** False when the person cancelled the confirmation or the host cannot run actions. */
  ran: boolean;
  successful?: boolean;
  error?: string | null;
  item?: SpaceThreadItem;
}
/** Space-only transport of the item a thread's panel shows (`useThreadItem`). */
export interface SpaceThreadItemTransport {
  /** The item this page draws, or null when the page is not opened for one. */
  current(): Promise<SpaceThreadItem | null>;
  /** Run one of the item's actions; the host asks the person first when the action confirms. */
  run(itemId: string, actionId: string): Promise<SpaceThreadItemRun>;
}
/**
 * A Space's comments as the host Comments panel reads them: one comment controller of the view (a `CommentController`
 * from `useComments`, or a `PassageCommentController` from `usePassageComments` for kind 'passage'), with the options its
 * pane was given. The host reads `current()` again after each `subscribe` call-back.
 *
 * `revealRequest` (the controller's, 0 at first) goes up by one each time the person picks a comment on the page (a pin,
 * a highlight, a key on the page): the host opens its Comments panel, on Comments, at each increase. Picking a comment
 * inside the panel leaves it as it is. The source object stays the same for the life of the pane, whatever transport
 * object the host hands later.
 */
export interface SpaceCommentSource {
  readonly kind: 'pins' | 'passage';
  current(): { controller: unknown; options: Readonly<Record<string, unknown>>; revealRequest?: number };
  subscribe(listener: () => void): () => void;
  /**
   * The host hands the element of its Comments panel the source draws its threads in (inside a shadow root carrying
   * the toolkit styles), or null when the panel is closed, shows Chat or shows another source.
   */
  show(target: HTMLElement | null): void;
  /**
   * Starts a new comment on `anchor` in this source's own new comment box (a text selection's Comment, through
   * `startComment`). True when the source took it; false leaves it to the host's own composer.
   */
  start?(anchor: SpaceCommentAnchor): boolean;
}

/** What a comment points at (SPC-118): words of the text, a point or a box, items, a moment, or the whole page. */
export type SpaceCommentMode = 'text' | 'point' | 'box' | 'items' | 'time' | 'page';
/** A comment's state in the store: `archived` is shown as Done; `deleted` keeps the row for its "Comment deleted" line. */
export type SpaceCommentStatus = 'open' | 'archived' | 'deleted';
/** What an agent's comment asks of the reader. */
export type SpaceCommentNeeds = 'none' | 'check' | 'choice' | 'input';
/** The last change made to a comment, for Copy changes. */
export type SpaceCommentChange = 'created' | 'replied' | 'answered' | 'resolved' | 'reopened' | 'deleted' | 'edited';

/**
 * Where a comment sits, in the store's own words (snake_case, as `portal_comments` takes it). `anchor_keys`: the
 * record keys the comment is on (one for a point, a box or a whole anchor; 1..n for items). `x`, `y`, `w`, `h`: 0 to
 * 1 of the anchor's size (a point has no `w`/`h`). `time_start`/`time_end`: seconds into a recording. Text mode keeps
 * the quoted words (`quote`, at most 1000 characters, white space collapsed) with up to 40 characters before
 * (`prefix`) and after (`suffix`) to find them again, and `field` when the words are in one named field of the page.
 */
export interface SpaceCommentAnchor {
  mode: SpaceCommentMode;
  anchor_keys?: readonly string[];
  x?: number | null; y?: number | null; w?: number | null; h?: number | null;
  time_start?: number | null; time_end?: number | null;
  field?: string | null; quote?: string | null; prefix?: string | null; suffix?: string | null;
}

/**
 * A file shown with a comment. `url` is signed on each read (it expires: read the comments again for a new one); null
 * when the server could not sign it (the file is not shown until a later read signs it).
 */
export interface SpaceCommentAttachment { name: string; url: string | null; type?: string | null; size?: number | null; path?: string | null }

/**
 * A file uploaded for a comment not sent yet: pass it in `attachments` of an insert or a reply (the store keeps
 * `path`, `name`, `type` and `size`). `url` is null when the server could not sign it.
 */
export interface SpaceCommentFile { path: string; name: string; type: string; size: number; url: string | null; previewUrl?: string | null }

/**
 * One comment as the store returns it (the `portal_comments` wire row). `thread_root_id` is null on a thread's first
 * comment. `page_key` is the page (record) it belongs to; null: the Space home. A deleted comment has an empty `body`
 * and no attachments. `author.you` is true for the signed-in viewer's own comments; `agent` is the stamp of the agent
 * that wrote it (its `thread_id` only for the agent's owner), null for a person's comment.
 */
export interface SpaceCommentRow {
  id: string;
  space_id: string | null;
  conversation_thread_id?: string;
  view: string | null;
  page_key: string | null;
  thread_root_id: string | null;
  mode: SpaceCommentMode;
  anchor_keys: string[];
  x: number | null; y: number | null; w: number | null; h: number | null;
  time_start: number | null; time_end: number | null;
  field: string | null; quote: string | null; prefix: string | null; suffix: string | null;
  body: string;
  status: SpaceCommentStatus;
  needs: SpaceCommentNeeds;
  options: string[];
  /** A choice question's option its asker recommends (one of `options`). Absent or null: none. */
  recommended?: string | null;
  /** A choice question's line under an option, by option. Absent: none. */
  option_details?: Readonly<Record<string, string>>;
  answer: string | null;
  answered_at: string | null;
  answer_to: string | null;
  change: SpaceCommentChange | null;
  attachments: SpaceCommentAttachment[];
  author: { user_id: string; name: string; you: boolean };
  agent: { name: string; id?: string | null; thread_id?: string | null; row_id?: string | null;
    runtime?: Record<string, string | null> | null;
    /** An agent outside Notis: the thread it works in, the harness running it, and that it is outside (SPC-535). */
    thread_name?: string | null; harness?: string | null; outside?: boolean } | null;
  example: boolean;
  revision: number;
  created_at: string;
  changed_at: string;
  edited_at: string | null;
  deleted_at: string | null;
}

/**
 * Which comments a read covers: one page by its record key, `null` for the Space home (comments on no page), or
 * `'all'` for every comment of the Space.
 */
export type SpaceCommentPageKey = string | null | 'all';

/**
 * Which comment threads of the Space a pane reads (`SpaceCommentsTransport.threads`). The open threads always come,
 * whole. Deleted threads never come.
 */
export interface SpaceCommentThreadsInput {
  /**
   * How many Done threads the pane wants too, newest first (0 or absent: none). The host reads them a page at a time
   * and answers every one it holds; `moreDone` says whether older ones are left.
   */
  done?: number;
  /**
   * Only these threads (the ids of their first comments), whatever their status: nothing else of the Space is read.
   * For a host that shows a part of a Space's comments (those linked to one conversation).
   */
  only?: readonly string[] | null;
  /** Comments whose threads come too, whatever their status and their place in the list (a link to one comment). */
  include?: readonly string[];
  /**
   * The record page whose threads are read (its key); absent, null or 'all': the whole Space. Counts and pin numbers
   * are then the page's, and nothing of the Space's other pages is read.
   */
  page?: string | null;
}

/** What a bounded read answers. */
export interface SpaceCommentThreadsAnswer {
  /** The comments of the threads read, in no particular order: every thread whole. */
  comments: SpaceCommentRow[];
  revision: number;
  /**
   * How many threads the Space holds by status, counted by the server (deleted ones left out), so a pane that holds a
   * part of the Space still knows the totals. Null with `only`, and while the server has not said.
   */
  counts: { open: number; done: number } | null;
  /**
   * The pin number of the first comments that sit on a point or a zone, by comment id, counted by the server among
   * every first comment of their page (deleted ones keep theirs).
   */
  numbers: Readonly<Record<string, number>>;
  /** How many comments Copy changes would report with no checkpoint, counted by the server. Null when not known. */
  changes: number | null;
  /** True while Done threads older than the ones answered are left to read. */
  moreDone: boolean;
}

/** The page the host shows: its record (null on the Space home), the view slug, and its name when known. */
export interface SpaceCommentPage { recordKey: string | null; view?: string | null; name?: string | null }

/** A new thread's first comment. `request_id` makes a retry return the same comment; `id` (a uuid) is optional. */
export interface SpaceCommentInsert extends SpaceCommentAnchor {
  page_key: string | null;
  view?: string | null;
  body: string;
  needs?: SpaceCommentNeeds;
  options?: readonly string[];
  /** With `needs: 'choice'`: the option recommended, and a line under an option (by option). */
  recommended?: string | null;
  option_details?: Readonly<Record<string, string>>;
  attachments?: readonly SpaceCommentFile[];
  id?: string;
  request_id: string;
}

/**
 * A reply. `answer_to` names the input ask it answers. An archived thread comes back when the reply waits for someone.
 * `needs` and `options` make the reply a question, as on a first comment.
 */
export interface SpaceCommentReply {
  root_id: string;
  body: string;
  answer_to?: string | null;
  needs?: SpaceCommentNeeds;
  options?: readonly string[];
  recommended?: string | null;
  option_details?: Readonly<Record<string, string>>;
  attachments?: readonly SpaceCommentFile[];
  id?: string;
  request_id: string;
}

/**
 * Space-only host Comments panel and comment store: the comment threads of the page sit in the host's right panel,
 * beside the chat, instead of a pane inside the Space, and every read and write goes through the host to the Space's
 * one comment store (`portal_comments`). Absent on Sites, links, previews and older hosts: a Space then shows no
 * comments at all (no pane, no pins, no highlights, no Comment on a selection; Cite stays).
 *
 * Every write resolves with the stored row (the server stamps author, dates, `change` and `revision`) or rejects with
 * an Error whose `code` is the server's (`comment_forbidden`, `revision_conflict`, `comment_not_found`, ...).
 */
export interface SpaceCommentsTransport {
  /** Lists a source in the Comments panel until the returned call-back runs. */
  attach(source: SpaceCommentSource): () => void;
  /**
   * The signed-in viewer: their name (the author they write as; the server stamps it) and whether they may edit
   * the Space. Undefined while it is not known yet: comments cannot be sent until it is.
   */
  viewer?: SpaceCommentViewer;
  /**
   * The page the host shows (its record key, view and name): `useComments` and the passage highlights read its
   * comments by default. Absent: the Space home.
   */
  page?: SpaceCommentPage | null;
  /**
   * The comments of a page (`page`: its record key, null for the Space home, 'all' for the whole Space), deleted ones
   * included (they keep their "Comment deleted" line), with the store's revision. The host may answer from its own
   * copy of the store. The SDK never passes `since_revision` and reads every answer as the whole page: a host that
   * asks the server for changes only merges them into its copy and answers with the whole page.
   */
  list(input: { page: SpaceCommentPageKey; since_revision?: number }): Promise<{ comments: SpaceCommentRow[]; revision: number }>;
  /**
   * A bounded read of the Space's comment threads, for a pane that shows the whole Space: only the threads it lists,
   * each whole (its first comment and its replies), instead of every comment of the Space (`list` with 'all'). See
   * `SpaceCommentThreadsInput`. The host keeps its own copy and asks the server only for what the copy lacks and for
   * what changed since. Resolves null when the server cannot answer this read: the reader then uses `list`. Absent
   * on older hosts: `list` is used. `subscribe` with 'all' says when to read again.
   */
  threads?(input: SpaceCommentThreadsInput): Promise<SpaceCommentThreadsAnswer | null>;
  /**
   * Calls `listener` whenever the comments of `page` may have changed (a write here or elsewhere, the window coming
   * back into focus, the host's poll): the reader lists them again. Returns the call-back that stops it.
   */
  subscribe(input: { page: SpaceCommentPageKey }, listener: () => void): () => void;
  /** Starts a thread. */
  insert(input: SpaceCommentInsert): Promise<SpaceCommentRow>;
  /** Replies in a thread. */
  reply(input: SpaceCommentReply): Promise<SpaceCommentRow>;
  /** Saves new text for the viewer's own comment (the server marks it edited). */
  edit(input: { id: string; body: string }): Promise<SpaceCommentRow>;
  /** Archives a thread (Done): people only, on its first comment. */
  archive(input: { root_id: string }): Promise<SpaceCommentRow>;
  /** Brings an archived thread back to open. */
  unarchive(input: { root_id: string }): Promise<SpaceCommentRow>;
  /** Deletes one comment (status deleted, kept for its line and the Bin). A first comment deletes its whole thread. */
  remove(input: { id: string }): Promise<SpaceCommentRow>;
  /** Brings a deleted comment back (Undo, the Bin). */
  restore(input: { id: string }): Promise<SpaceCommentRow>;
  /** Answers a check, choice or input ask. */
  answer(input: { id: string; answer: string }): Promise<SpaceCommentRow>;
  /**
   * Uploads one picture or file for a comment not sent yet (signed-in people only; never on a Site, a link or a
   * preview). Throws a `SpaceFileError` with a code the pane words. Absent: comments take text only.
   */
  upload?(input: { file: Blob; name?: string; requestId?: string; onProgress?(sent: number, total: number): void;
    signal?: AbortSignal }): Promise<SpaceCommentFile>;
  /** The largest file `upload` takes, in bytes. Default `SPACE_FILE_MAX_BYTES`. */
  maxFileBytes?: number;
  /**
   * The words of a recording made with the comment box's microphone (signed-in people only; the host bills it to
   * them). Throws when nothing could be written out. Absent: the box has no microphone.
   */
  transcribe?(input: { audio: Blob; name?: string }): Promise<{ text: string }>;
  /**
   * Opens the host's new comment on `anchor` (Comment on a text selection): the Comments panel opens with the
   * comment's place shown in its box. The host first offers it to the source it shows (`SpaceCommentSource.start`).
   * `page_key` and `view` default to the page the host shows.
   */
  startComment?(anchor: SpaceCommentAnchor & { page_key?: string | null; view?: string | null }): void;
  /** Opens the Comments panel on one thread (a highlight clicked on the page), by any comment id of it. */
  revealComment?(id: string): void;
  /**
   * The text comments of the page whose words the highlights could not find any more ("Passage changed": the
   * thread stays open with its old quote). Called again whenever that set changes.
   */
  passagesChanged?(input: { page: string | null; ids: readonly string[] }): void;
  /**
   * The manager threads each comment thread is linked to (1..n, SPC-113), by root comment id. The first one is where
   * a reply goes ("Goes to"). A root missing from the answer has no link yet.
   */
  links?(input: { rootIds: readonly string[] }): Promise<Record<string, SpaceCommentThreadRef[]>>;
  /** The best-match thread for a new comment on this page (THR-024), the one the chat suggests; null starts a new one. */
  bestMatch?(input: { recordKey?: string | null }): Promise<SpaceCommentThreadRef | null>;
  /**
   * Calls `listener` when the thread a new comment goes to may have changed without a link (the person picked another
   * thread in the right panel): the pane asks `bestMatch` again. Returns the call that stops listening.
   */
  onBestMatchChange?(listener: () => void): () => void;
  /**
   * Opens the host @ thread picker (chips All, Threads, Harness, People, Spaces; SPC-119) under `anchor`. Resolves with
   * the pick, `{ newThread: harness }` for a "New Claude thread" style row, or null when dismissed.
   */
  pickThread?(input: { anchor: HTMLElement; current?: string | null; query?: string }): Promise<SpaceCommentThreadPick | null>;
  /**
   * Links a comment thread to a manager thread: after its first comment is saved (the To chip's thread), on Change, or
   * when a reply @-mentions another thread (`primary: false` adds it). Resolves with the thread replies now go to.
   */
  unlink?(input: { rootId: string; threadId: string | null }): Promise<boolean>;
  link?(input: { rootId: string; pick: SpaceCommentThreadPick; primary?: boolean }): Promise<SpaceCommentThreadRef | null>;
  /**
   * Forwards one comment, usually another person's, to a conversation of the viewer (`threadId`, one this comment
   * thread is linked to): its agent starts working from it. Only on the viewer's own action, since another person's
   * comment never wakes the viewer's agents by itself. Rejects when the comment could not be forwarded. Absent where
   * the host cannot (a conversation's own comments, a Site): the menus then offer nothing.
   */
  forward?(input: { id: string; rootId: string; threadId: string }): Promise<void>;
  /** Opens a manager thread in the chat (the panel switches to Chat). */
  openThread?(threadId: string): void;
  /**
   * Opens the page of one comment thread with that thread shown on it, for a host that draws the comments where their
   * page is not open (every Space's open comments, a conversation's comments): each card's "..." then offers Show on
   * page. Absent beside the page itself, where a tap on the card already shows its place.
   */
  showOnPage?(input: { rootId: string }): void;
  /**
   * The link that opens the Space page of one comment thread with it revealed (`comment=<root id>`, the link a push
   * or a chat pill opens), as a full address another person can open: Copy link on a thread card copies it. The host
   * may answer later (a promise). Null when there is no shareable address; without it the pane copies the page's own
   * address with that param.
   */
  commentLink?(input: { rootId: string }): string | null | Promise<string | null>;
  /**
   * Shows the page under the Comments panel (SPC-132): called when a point, box, items or time mode starts on a narrow
   * screen (under 768px wide), where the full-screen panel covers the page. The host closes its full-screen panel; the
   * page tool bar shows the mode's hint, and the panel opens again when the new comment starts. A host whose panel
   * does not cover the page ignores it.
   */
  showPage?(): void;
  /**
   * Names the mounted view this transport serves, the same object for its whole life. When a newer version of the
   * view takes its place, the host hands what the comments show (the selected thread, the filters, a new comment
   * being placed) from the old view's token to the new one's (`handOverCommentState`). Absent: nothing is handed.
   */
  viewToken?: object;
  /**
   * Whether a comment pane starts on Waiting for you (what waits for the viewer) rather than on the open comment threads:
   * the Portal passes the person's Focus mode setting, the one the Manager opens with. Absent: the open threads.
   */
  waitingFirst?: boolean;
}
/**
 * The viewer as comments see them. `id` (their user id), when the host gives it, tells their comments by the row's
 * author (`author.user_id`) when a row does not say `author.you`, so a renamed person keeps Edit and Delete. The host
 * maps the server's `viewer` answer (`{ user_id, name, can_edit_space, people }`) to this shape.
 */
export interface SpaceCommentViewer {
  name: string;
  canEditSpace: boolean;
  id?: string | null;
  /**
   * The names of the Space's people, for an editor: a comment whose @mentions name only them wakes no agent (SPC-1540),
   * and the new comment box says so. Absent: the box never says it.
   */
  people?: readonly string[];
}
/**
 * A manager thread a comment thread is linked to. `subagent` names the subagent a reply goes back to, when one wrote it.
 * `threadId: null` with `status: 'pending'` is a "New <harness> thread" pick not started yet: the first wake
 * starts it. `threadId: null` with a `via` and `status: 'elsewhere'`: a plain reply wakes an agent another person
 * runs, so no thread of the viewer's is named. `threadId: null` with `via: 'claimed'` and `outside: true`: an agent
 * outside Notis holds the comment thread (SPC-535), so a reply stays with it and wakes nobody; `title` and
 * `agentName` name it, `harness` picks its logo, `threadName` is the thread it said it works in and `readAt` when it
 * last read the thread (SPC-536; null: not yet).
 */
export interface SpaceCommentThreadRef {
  threadId: string | null;
  title: string;
  harness?: string | null;
  status?: string | null;
  subagent?: string | null;
  /**
   * Not a link: the thread a plain reply wakes ahead of the links. `started`: the agent that wrote the first comment
   * (its thread wins over every link while available); `replied`: with no link, the agent that replied last.
   */
  via?: 'started' | 'replied' | 'claimed';
  outside?: boolean;
  agentId?: string | null;
  agentName?: string | null;
  threadName?: string | null;
  readAt?: string | null;
}
/**
 * What the thread picker gives back: a thread (or a pending new one), a new thread on a harness, or `mention`, an agent
 * outside Notis picked from the Agents list (SPC-1546). Nothing is linked for it: its @ (the band name, "fred-and-the-
 * machine") is written into the comment, which reaches it the way any @ of it does (SPC-1540) and wakes nobody.
 */
export type SpaceCommentThreadPick = SpaceCommentThreadRef | { newThread: string } | { mention: string };
/**
 * A long-running program the Space keeps up on the viewer's cloud computer while the page is on screen (a dev
 * server, a media server). It runs with `bash -lc`, listens on `127.0.0.1:$PORT`, and gets `HOST`,
 * `NOTIS_SPACE_DIR`, `NOTIS_SPACE_ID` and `NOTIS_SERVICE_ID`. Reach it with `useCloudComputerService(id)`.
 */
export interface SpaceCloudComputerService {
  /** `/^[a-z][a-z0-9-]{0,39}$/`, unique in the Space. */
  id: string;
  /** Non-empty, at most 4096 characters. */
  command: string;
  /** A machine path (relative to /home/user or absolute inside it) or `{ space: '<rel>' }` in the Space folder. Default: the Space folder. */
  cwd?: string | { space: string };
  /** Readiness path, starting with `/`; default `/`. */
  ready?: string;
}
/** The object form of `cloudComputer`; `'read'` and `'shell'` mean `{ access: <level> }`. */
export interface SpaceCloudComputerDeclaration {
  access: SpaceCloudComputerLevel;
  /** Needs `access: 'shell'`; at most 4. */
  services?: readonly SpaceCloudComputerService[];
  /**
   * Where the page's commands and services run. `'viewer'`: the viewer's own Cloud Computer, with its files.
   * `'space'`: a dedicated clean Space sandbox. Omitted: the platform default for the Space owner.
   */
  scope?: 'viewer' | 'space';
  /**
   * Optional starting sandbox size hint for this Space (`'auto'` starts on Small and scales up on demand;
   * `'small' | 'default' | 'large' | 'xlarge'` requests a minimum tier). The Space owner's per-Space
   * compute setting overrides this hint.
   */
  size?: 'auto' | 'small' | 'default' | 'large' | 'xlarge';
}
export type SpaceCloudComputerJobOperation = 'job.status' | 'job.logs' | 'job.cancel';
/** A direct transfer session: the host uses these for `upload({ file })`; a page never calls them itself. */
export type SpaceCloudComputerTransferOperation = 'transfer.begin' | 'transfer.status' | 'transfer.commit' | 'transfer.abort';
export type SpaceCloudComputerOperation = 'facts' | 'run' | 'upload' | SpaceCloudComputerJobOperation | 'service.lease'
  | 'service.access' | 'folder' | SpaceCloudComputerTransferOperation | 'import';
/**
 * The signed-in viewer's own account in one connected app (`useConnection`). `available` is false where the host
 * cannot answer (Sites, shared links, verification, previews offline, older hosts). `status` is the newest account's
 * state (`ACTIVE`, `EXPIRED`, `FAILED`...), null when there is none. `account` is the GitHub login for GitHub, else
 * the name the person gave the account, else null. Never a credential.
 */
export interface SpaceConnection {
  toolkit: string;
  available: boolean;
  connected: boolean;
  account: string | null;
  status: string | null;
}
/**
 * The host's connected-app transport for a Space view: read the viewer's own account, and open the Portal's
 * connect flow. `connect` must be called from the person's own click (the host refuses otherwise) and resolves
 * once the account works, the person closed the window, or it timed out.
 */
export interface SpaceConnectionsTransport {
  read(toolkit: string): Promise<SpaceConnection>;
  connect(toolkit: string): Promise<SpaceConnection>;
}
/** A toolkit slug such as `github`. */
export const SPACE_TOOLKIT_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** One Vault key a Space declares in `defineSpace({ keys })` (SPC-134..139). */
export interface SpaceVaultKeyDeclaration {
  /** Short explanation shown in Install check, Vault settings, and `<MissingVaultKey />` (1–200 chars). */
  description: string;
  /**
   * True only when browser code in the Space page reads this key with `useVaultKey(name)` (e.g. a publishable key).
   * Keep server secrets `page: false` (the default) so they never reach the browser.
   */
  page?: boolean;
}
/** Valid Vault environment variable name (e.g. `STRIPE_PUBLISHABLE_KEY`). */
export const SPACE_VAULT_KEY_NAME = /^[A-Z_][A-Z0-9_]{0,127}$/;
/** Host answer to `spaceVault.readKey(name)` for a key declared `page: true`. */
export interface SpaceVaultKeyAnswer {
  status: 'ok' | 'missing' | 'site_disabled';
  name: string;
  description: string;
  value?: string;
  space_id?: string;
}
/** Space-only host transport for reading `page: true` Vault keys declared by this Space. */
export interface SpaceVaultTransport {
  readKey(name: string): Promise<SpaceVaultKeyAnswer>;
}
export interface SpaceCloudComputerStatus {
  level: SpaceCloudComputerLevel;
  approved: boolean;
  /**
   * Why it is not approved: never allowed yet, the Space changed since you allowed it, or a Store update
   * asks for more than its installed copy was allowed.
   */
  reason: 'approval_required' | 'source_changed' | 'access_raised' | null;
  /** While not approved: the code asking, as the host prompt shows it. It informs the person and decides nothing. */
  release?: SpaceCloudComputerRelease;
  /** While not approved, for code the Store installed for you: the installed copy one Allow covers. */
  copy?: SpaceCloudComputerCopy;
}
/** An installed Store copy: one Allow covers its root and every Space installed with it, and the updates you apply. */
export interface SpaceCloudComputerCopy {
  /** The copy's root Space, by its name in your account; null when it has none. */
  name: string | null;
  /** The highest level its Spaces ask for. */
  level: SpaceCloudComputerLevel | null;
  /** The names of its Spaces that ask for the Cloud Computer. */
  spaces: string[];
}
/** Who released the code asking into this Space, and whether it is an unreleased preview. */
export interface SpaceCloudComputerRelease {
  preview: boolean;
  /** You (with your agents and the CLI), or another person by first name or email; null when not recorded. */
  released_by: { you: boolean; name: string | null } | null;
  /** Copied in from another Space or the Store: the person named applied it and may not have written it. */
  copied: boolean;
}
export interface SpaceCloudComputerRunInput {
  command: string;
  /** A machine path, or `{ space: '<rel>' }` inside the Space folder (`''` is its root). Without it a run starts in /home/user. */
  cwd?: string | { space: string };
  /** With `detach`, bounds the background job: 1000 to 21600000 (6 h), default 3600000. */
  timeout_ms?: number; max_output_length?: number;
  /** Start the command as a background job and answer at once with `job_id` and `job`. */
  detach?: boolean;
  /**
   * One key per run, kept when the page retries that run: a key that already reached the cloud computer is
   * never run again (`cloud_computer_already_ran`). The host makes one when absent and keeps it for a retry
   * of the same run after an uncertain outcome.
   */
  request_id?: string;
}
export interface SpaceCloudComputerRunResult {
  status?: 'success' | 'error' | string; stdout?: string; stderr?: string; exit_code?: number;
  message?: string; code?: string; truncated?: boolean;
  /** A detached run: the background job it started. */
  job_id?: string; job?: SpaceCloudComputerJobStatus;
}
/** `lost`: the cloud computer stopped or forgot the job before it ended. */
export type JobState = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out' | 'lost';
export interface SpaceCloudComputerJobStatus {
  job_id: string; status: JobState; exit_code: number | null; started_at: string | null; ended_at: string | null; log_bytes: number;
}
export interface SpaceCloudComputerJobInput {
  job_id: string;
  /** `job.logs`: the first byte to read (default 0). */
  offset?: number;
  /** `job.logs`: 1 to 200000 bytes (default 65536). */
  max_bytes?: number;
}
export interface SpaceCloudComputerJobLogs {
  job_id: string; status: JobState; text: string; offset: number; next_offset: number;
  /** The job ended and every byte was read. */
  eof: boolean;
}
export type SpaceCloudComputerJobResult<O extends SpaceCloudComputerJobOperation> =
  O extends 'job.logs' ? SpaceCloudComputerJobLogs : SpaceCloudComputerJobStatus;
export interface SpaceCloudComputerLeaseInput {
  service: string;
  /** `true` renews the lease for 120 s and starts the service when needed; `false` stops renewing it. */
  visible: boolean;
  /** One id per view instance, kept for its life: 8 to 100 of `A-Z a-z 0-9 . _ : -`. */
  holder: string;
}
export interface SpaceCloudComputerLeaseResult {
  service: string;
  status: 'starting' | 'ready' | 'failed' | 'released';
  lease_expires_at: string | null;
  /** While starting: ask again after this many seconds. */
  retry_after_seconds: number | null;
  /**
   * While failed: a stable reason and what went wrong. While starting, `restoring` means the machine runs but is still
   * restoring its files after a pause (it can take minutes), and `launching` that the service runs on the machine and is
   * getting ready (the machine's own bound decides, so the view keeps waiting).
   */
  reason?: string; message?: string;
  /** The gate that serves the service, and the Bearer pass for it; null until the gate is on. */
  gate_url: string | null;
  pass: string | null;
  pass_expires_at: string | null;
  price: { hourly_usd: number | null; size: string | null };
}
export interface SpaceCloudComputerAccessInput {
  service: string;
  /** Service file paths (each starting with `/`, no query) to open in a media element: up to 50, one link each. */
  media?: string[];
  /** A one-time code the service frame exchanges for its own session. */
  frame?: boolean;
  /** With `frame`: where the frame lands. A root path (`/`) serves the service from the gate root. */
  path?: string;
}
/** One file of one service for ten minutes; seeking (Range) works. */
export interface SpaceCloudComputerMediaLink { path: string; url: string; expires_at: string }
/** Load `frame` in an iframe; when it posts `notis-gate-ready`, post `{ type: 'notis-gate-code', code }` to it. */
export interface SpaceCloudComputerFrameCode { frame: string; action: string; code: string; next: string; expires_at: string }
export interface SpaceCloudComputerAccessResult {
  service: string; gate_url: string | null; media: SpaceCloudComputerMediaLink[]; frame: SpaceCloudComputerFrameCode | null;
}
/** The folder this Space works in on the cloud computer: `mapped` when the person mapped it to an existing folder. */
export interface SpaceCloudComputerFolder { path: string; canonical_path: string; mapped: boolean }
export interface SpaceCloudComputerUploadInput {
  path: string; content: string; content_encoding?: 'base64' | 'utf-8'; overwrite?: boolean; mode?: number;
  /** As for a run: one key per upload, kept when retrying it. */
  request_id?: string;
}
export interface SpaceCloudComputerUploadResult { status?: string; path?: string; size?: number; message?: string; code?: string }

/**
 * A file a signed-in Editor attaches from a view to a database's files column (a comment's picture), uploaded
 * before the row that holds it is written. Stored privately in the EU: the row keeps `file`, and every read of
 * the row signs it for an hour, so it opens only for people (and agents) who can read that row.
 */
export interface SpaceFileUploadInput {
  /** The database binding alias the view declares (its `resources` key). */
  database: string;
  /** The files column the reference goes into. */
  column: string;
  file: Blob;
  /** The file's name with its extension. Default: the File's own name. */
  name?: string;
  /** One key per file: the same file sent again after an uncertain answer keeps it. Default: a new key per call. */
  requestId?: string;
  /** Bytes sent so far, for a progress bar. */
  onProgress?(sent: number, total: number): void;
  signal?: AbortSignal;
}
/** What a files column stores. */
export interface SpaceFileReference { name: string; url: string }
export interface SpaceFileUploadResult {
  /** Write this into the files column with the row's insert or update. */
  file: SpaceFileReference;
  /** A signed address to show the file before the row is read back (an hour), or null. */
  previewUrl: string | null;
  sizeBytes: number; contentType: string; sha256: string; requestId: string;
}
/** The database column takes files from this view, with the limits the host enforces. */
export interface SpaceFilesCheck { available: true; maxBytes: number; extensions: string[] }
/**
 * Codes a file upload fails with: `space_file_too_large`, `space_file_type_unsupported`, `space_file_empty`,
 * `space_file_column_missing`, `space_file_write_required`, `space_file_unconfirmed` (try again),
 * `space_file_offline` (no answer), `sign_in_required`, `editor_required`, or another server code.
 */
export class SpaceFileError extends Error {
  constructor(message: string, public readonly code: string, public readonly status = 0) {
    super(message); this.name = 'SpaceFileError';
  }
}
/** Host transport for files attached from a view. Absent on Sites, previews, verification harnesses and older hosts. */
export interface SpaceFilesTransport {
  check(database: string, column: string): Promise<SpaceFilesCheck>;
  upload(input: SpaceFileUploadInput): Promise<SpaceFileUploadResult>;
}
/** Extensions a files column accepts from a view, before the host's own check answers. */
export const SPACE_FILE_EXTENSIONS: readonly string[] = Object.freeze(['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'docx',
  'xlsx', 'pptx', 'odt', 'ods', 'odp', 'doc', 'xls', 'ppt', 'rtf', 'txt', 'md', 'csv', 'tsv', 'json']);
export const SPACE_FILE_MAX_BYTES = 8 * 1024 * 1024;
/**
 * A file the page holds (a `File` from an input or a drop, or any `Blob`) for the Space folder. Above 1 MiB its
 * parts go straight from the browser to the cloud computer, never through Notis servers; the machine checks its
 * sha256 before it replaces the file at `dest`.
 */
export interface SpaceCloudComputerFileUpload {
  file: Blob;
  /** `{ space: 'files/clip.mp4' }`: the file's path inside the Space folder. */
  dest: { space: string };
  /** Called as the file is read, sent and put in place. */
  onProgress?(progress: SpaceCloudComputerUploadProgress): void;
  /** Aborting cancels the upload and drops the parts already sent. */
  signal?: AbortSignal;
}
export interface SpaceCloudComputerUploadProgress {
  /** `preparing`: reading the file for its sha256. `finishing`: the machine checks it and puts it in place. */
  phase: 'preparing' | 'sending' | 'finishing' | 'done';
  path: string; sent_bytes: number; total_bytes: number;
}
export interface SpaceCloudComputerFileUploadResult {
  status: 'success'; path: string; size: number; sha256: string;
  /** Present when the file went through a direct transfer session. */
  session_id?: string;
}
/** Have the cloud computer download a public `http(s)` URL itself into the Space folder. */
export interface SpaceCloudComputerImportInput {
  url: string;
  /** `{ space: 'files/data.zip' }`: the file's path inside the Space folder. */
  dest: { space: string };
  /** When given, the download must match it. */
  sha256?: string;
  /** Default true. */
  overwrite?: boolean;
  /** As for a run: one key per import, kept when retrying it. */
  request_id?: string;
}
export interface SpaceCloudComputerImportResult {
  status?: 'success' | 'error' | string; path?: string; size?: number; sha256?: string;
  /** Bytes a previous unfinished download of the same URL had already fetched. */
  resumed_from?: number;
  code?: string; message?: string; retryable?: boolean;
}
/**
 * Host transport. Approval is only ever given in host UI the person clicks; the view can only ask. `lease`, `job`
 * and `folder` are absent from hosts that predate them.
 */
export interface SpaceCloudComputerTransport {
  /** Aborted when the host retires this revision but holds its view until the replacement is ready. */
  readonly revisionChanged?: AbortSignal;
  status(): Promise<SpaceCloudComputerStatus>;
  requestApproval(): Promise<SpaceCloudComputerStatus>;
  facts(options?: { refresh?: boolean }): Promise<import('./runtime').CloudComputerFacts>;
  run(input: SpaceCloudComputerRunInput): Promise<SpaceCloudComputerRunResult>;
  upload(input: SpaceCloudComputerUploadInput): Promise<SpaceCloudComputerUploadResult>;
  lease?(input: SpaceCloudComputerLeaseInput): Promise<SpaceCloudComputerLeaseResult>;
  /** Media links and frame codes for a ready service: what an element that cannot send a header needs. */
  access?(input: SpaceCloudComputerAccessInput): Promise<SpaceCloudComputerAccessResult>;
  job?<O extends SpaceCloudComputerJobOperation>(operation: O, input: SpaceCloudComputerJobInput): Promise<SpaceCloudComputerJobResult<O>>;
  folder?(): Promise<SpaceCloudComputerFolder>;
  /** A file from the page into the Space folder (`upload({ file })`); absent from hosts that predate it. */
  sendFile?(input: SpaceCloudComputerFileUpload): Promise<SpaceCloudComputerFileUploadResult>;
  importUrl?(input: SpaceCloudComputerImportInput): Promise<SpaceCloudComputerImportResult>;
}
export const SPACE_CLOUD_COMPUTER_OPERATIONS: Readonly<Record<SpaceCloudComputerOperation, SpaceCloudComputerLevel>> = Object.freeze({
  facts: 'read', run: 'shell', upload: 'shell', 'job.status': 'shell', 'job.logs': 'shell', 'job.cancel': 'shell',
  'service.lease': 'shell', 'service.access': 'shell', folder: 'read', 'transfer.begin': 'shell', 'transfer.status': 'shell',
  'transfer.commit': 'shell', 'transfer.abort': 'shell', import: 'shell',
});
export function spaceCloudComputerAllows(level: SpaceCloudComputerLevel | undefined, operation: SpaceCloudComputerOperation): boolean {
  const needed = Object.hasOwn(SPACE_CLOUD_COMPUTER_OPERATIONS, operation) ? SPACE_CLOUD_COMPUTER_OPERATIONS[operation] : null;
  if (!needed) return false;
  return level === 'shell' || (level === 'read' && needed === 'read');
}
/** The access level of a `cloudComputer` declaration in either form, or null. */
export function spaceCloudComputerAccess(declaration: SpaceCloudComputerLevel | SpaceCloudComputerDeclaration | null | undefined):
  SpaceCloudComputerLevel | null {
  const level = typeof declaration === 'string' ? declaration : declaration?.access;
  return level === 'read' || level === 'shell' ? level : null;
}

/** A link the viewer can use (R10); unavailable links are never returned. */
export interface SpaceViewerLink { space_id: string; space_name: string | null; binding_id: string; alias: string | null }
export interface SpaceViewerDatabase {
  id: string; name: string | null; slug: string | null; description: string | null;
  /** Direct access of the viewer (own or Team); otherwise reached through `links`. */
  standalone: boolean;
  links: SpaceViewerLink[];
  target: { database_id: string } | { space_id: string; binding: string };
  /** Catalog facts; null when unknown, absent from older servers. */
  updated_at?: string | null;
  /** Active documents (stored count, else live). */
  documents_count?: number | null;
  /** The root Space the database came from (a converted App), when the viewer reaches it. */
  owner_space_id?: string | null;
  owner_space_name?: string | null;
}
export interface SpaceViewerDatabaseSchema extends SpaceViewerDatabase { schema: Record<string, unknown>; schema_revision: number }
export interface SpaceViewerSkill {
  skill_id: string; name: string | null; description: string | null;
  kind: 'standalone' | 'space' | 'curated' | 'legacy'; status: string; enabled: boolean | null;
  version: { revision: number; digest: string } | null; updated_at: string | null; created_at: string | null;
  links: SpaceViewerLink[];
  /** Present when content was requested; null where the viewer holds no content access (curated, legacy). */
  skill_md?: string | null;
}
export interface SpaceViewerSkillPage { skills: SpaceViewerSkill[]; has_more: boolean; next: string | null }
export type SpaceViewerReadInput = {
  list_databases: Record<string, never>;
  get_database: { database_id: string };
  query_database: { database_id: string; request: NativeQuery };
  list_skills: { after?: string; limit?: number; include_disabled?: boolean; include_content?: boolean };
  get_skill: { skill_id: string };
  read_usage: Record<string, never>;
};
export type SpaceViewerReadResult = {
  list_databases: { databases: SpaceViewerDatabase[] };
  get_database: { database: SpaceViewerDatabaseSchema };
  query_database: { rows?: Array<Record<string, unknown>>; database_id: string; [key: string]: unknown };
  list_skills: SpaceViewerSkillPage;
  get_skill: { skill: SpaceViewerSkill & { skill_md: string | null } };
  read_usage: { notisUsage: Record<string, unknown> | null; accounts: Array<Record<string, unknown>>; observedAt: string };
};

/** V11 can atomically create a database as part of a source release.
 * A created database must have a record param with main:true in the same view.
 * After creation, pull projects its live schema; later schema edits use database tools.
 */
export interface SpaceDatabaseCreate {
  name: string;
  schema: Record<string, SpaceJson>;
  starterRows?: Array<Record<string, SpaceJson>>;
}
/**
 * Database columns only the Space's editors read and write, by property name. The server leaves them out of every
 * row the public reads through this Space and refuses public writes to them.
 */
export type SpaceResourceColumns = Record<string, { editorsOnly: true }>;
export type SpaceResourceReference = {
  kind: 'database' | 'document' | 'skill' | 'automation';
  /** Portable resource key, resolved against this profile's explicit bindings. */
  key: string;
  create?: never;
  /** Database resources only. */
  columns?: SpaceResourceColumns;
} | {
  kind: 'database';
  create: SpaceDatabaseCreate;
  key?: never;
  columns?: SpaceResourceColumns;
};

/** Optional V4 marker. Presentations always require path, description and memory at build time. */
export const SPACE_VIEW_SPEC_VERSION = 2;
export type SpaceViewParamType = 'record' | 'enum' | 'text' | 'number' | 'date' | 'period' | 'boolean';
/** A declared URL param; unknown params are dropped and every param is described for agents. */
export interface SpaceViewParam {
  type: SpaceViewParamType;
  /** What the param selects, for agents and people. Required. */
  description: string;
  required?: boolean;
  /** Type-checked; never for record params. */
  default?: string | number | boolean;
  /** Enum values (enum only). */
  values?: readonly string[];
  /** Record params: the declared database resource alias whose records this param opens. */
  database?: string;
  /** Record params: this view is the database's main view (one per database). */
  main?: boolean;
  /** Record params: the property that makes the record slug in links; defaults to the title. */
  slugProperty?: string;
  /**
   * Record params, at most one per view: a record matching `where` (fixed values only) opens full screen as its own
   * page instead of this view. Editors see saved HTML pages and reports in the Portal; a record Site shows its HTML
   * page only. The server checks the rule; it never reaches the browser.
   */
  page?: { where: NativeFilter };
  /** IANA timezone for relative dates/periods (UTC if omitted). */
  timezone?: string;
  /** Only editors can set it; for the public it is dropped like an unknown param. A required one needs a default. */
  editorsOnly?: true;
}
/**
 * Notis data the view lists: exactly this native filter over a declared database, with `{param}`,
 * `{param.property}`, `{record}` and `{record.property}` placeholders. Anything else is described.
 */
export type SpaceViewFilter = { and: SpaceViewFilter[] } | { or: SpaceViewFilter[] }
  | (Extract<NativeFilter, { field: unknown }> & { /** Apply only when this boolean param is true. */ when?: string });
export type SpaceShows =
  | { database: string; where: SpaceViewFilter | Record<string, never>; open?: string; /** Editors only. Default: public. */ editorsOnly?: true }
  | { about: string; services?: readonly string[]; editorsOnly?: true };
/** When view snapshots go to memory: on render, on a UTC cron (fixed minute), or after changes settle. */
export type SpaceMemorySnapshot = 'on_render' | { scheduled: string } | { on_change: { debounceSeconds: number } };
/** What this view sends to memory; records follow their database's main view. See the memory guide. */
export interface SpaceMemoryPolicy {
  markdown: boolean;
  attachments: boolean;
  screenshot: boolean;
  snapshots: readonly SpaceMemorySnapshot[];
}
export type SpaceChrome = 'portal' | 'hidden';
/**
 * Public runtime form of `shows`: list names only, never filters. `params` names the declared params
 * the list's filter reads (current hosts); without it every param is assumed to matter.
 */
export type SpaceShownDescriptor = { database: string; open?: string; params?: readonly string[] }
  | { about: string; services?: readonly string[] };
export interface SpaceShownOptions {
  sorts?: NativeQuery['sorts'];
  pageSize?: number;
  offset?: number;
  includeContent?: boolean;
}
export interface SpaceShownResult {
  rows: Array<Record<string, unknown>>;
  list: string;
  database: string;
  params: Record<string, unknown>;
  /** The list database's schema revision: pass it as `schemaRevision` to a declared row write. */
  schema_revision?: number;
  /** The list database's column names, in schema order (hosts that send them): write only columns it has. */
  property_names?: string[];
  [key: string]: unknown;
}
/** Input of a `markdown` module's default export (V8 renders). */
export interface SpaceMarkdownInput {
  params: Record<string, unknown>;
  shown: Record<string, SpaceShownResult | undefined>;
}

export interface SpaceDefinition {
  name: string;
  /**
   * The whole view is for the Space's editors: for the public it does not exist (missing from navigation, its
   * address is the Site's not-found). Lists, actions, params and database columns take their own `editorsOnly`.
   * Anything unmarked is public, for reads and writes alike.
   */
  editorsOnly?: true;
  /** Optional marker (2); omitting it does not waive a presentation's required declarations. */
  specVersion?: typeof SPACE_VIEW_SPEC_VERSION;
  /** Words used in this view's links, such as `notes` or `seo/keywords`. */
  path?: string;
  /** Questions this view can answer; used by agents when choosing an existing view. */
  questions?: string[];
  params?: Record<string, SpaceViewParam>;
  shows?: Record<string, SpaceShows>;
  memory?: SpaceMemoryPolicy;
  /** `hidden` hides the Portal sidebar and header for this view, keeping a small exit control. */
  chrome?: SpaceChrome;
  /** Source-relative module whose default export `(input: SpaceMarkdownInput) => string` renders this view as Markdown. */
  markdown?: string;
  description?: string;
  /** Required to deploy or preview: `phosphor:<kebab-name>` (for example `phosphor:calendar-check`) or an https image URL. */
  icon?: string;
  accent?: string;
  /** No entry means a container; it needs no dummy JavaScript artifact. */
  entry?: string;
  layout?: string;
  readableContext?: string;
  resources?: Record<string, SpaceResourceReference>;
  /** Named destinations bound by the host; package keys never contain account IDs. */
  navigation?: Record<string, { key: string }>;
  actions?: Record<string, SpaceActionTemplate>;
  /**
   * Reviewable declaration that this page reads what each signed-in viewer can open
   * (`databases`: list, schema, rows; `skills`: list, content), with that viewer's own
   * authority. Undeclared reads are refused; Sites and anonymous links never get them.
   */
  viewerReads?: SpaceViewerReadFamily[];
  /**
   * Reviewable declaration that this page uses each signed-in viewer's own cloud computer
   * (`read`: facts; `shell`: commands, jobs and file writes), once that viewer allows it. The object form adds
   * `services` the page keeps up while it is on screen.
   */
  cloudComputer?: SpaceCloudComputerLevel | SpaceCloudComputerDeclaration;
  /**
   * Vault keys this Space needs (SPC-134..139). Each entry names an environment variable with a short description
   * and optional `page: true` when browser code reads it via `useVaultKey(name)` (keep server secrets `page: false`).
   */
  keys?: Record<string, SpaceVaultKeyDeclaration>;
  /**
   * Agents this Space wakes: `on: 'comments'` for its comments, `on: { database }` for a database's changes. A
   * person's new comment, reply, answer or edit wakes their own thread for the item (or, for a reply to an agent's
   * comment, that agent's thread) after a quiet moment, with no approval first. Agents' own writes never wake
   * anything.
   */
  agents?: SpaceAgentDeclaration[];
  /**
   * Kinds of live items agents attach to a thread (truth SPC-093), shown docked on the thread's composer
   * with their state and actions. Declared on the view whose `actions` hold each kind's read action.
   */
  threadItems?: Record<string, SpaceThreadItemKind>;
  /**
   * Server code this Space declares once and Notis calls from its views, its API and MCP server, Notis agents,
   * thread items, thread hooks and comment options (see `SpaceFunctionDeclaration`).
   */
  functions?: Record<string, import('./functions').SpaceFunctionDeclaration>;
  /**
   * Remote Space APIs this Space's signed-in views may call via `useRemoteFunction(alias, fn)`.
   */
  apis?: Record<string, import('./functions').SpaceApiDeclaration>;
  /**
   * Native iOS & iPadOS widgets declared by this Space (executed in JavaScriptCore on device and
   * rendered natively by SwiftUI in WidgetKit; also previewed in Notis Portal).
   */
  widgets?: Record<string, import('./widgets').SpaceWidgetDeclaration>;
  /**
   * The function that runs after a built-in thread action (archive, read, star, Later, delete and their opposites)
   * on a thread one of this Space's items is attached to. The action itself never waits for it. Its `input` is
   * `threadHookInput`, or `threadIdleInput` for the idle hook.
   */
  threadHooks?: Partial<Record<import('./functions').SpaceThreadHookEvent, string>>;
  /**
   * Options that run a function when a person answers a choice comment in this Space with them. Its `input` is
   * `commentOptionInput`.
   */
  commentOptions?: Record<string, import('./functions').SpaceCommentOption>;
  /**
   * Lists the database's records as sidebar rows under this Space. Only for a short list people navigate
   * like pages (folders, chapters); a database that keeps growing belongs in the view's `shows` instead.
   * Optional `where` narrows which records appear in the sidebar (fixed native filter values only, no params).
   * Optional `groupBy` organizes sidebar records into folders derived from one `select` or `status` property.
   * Optional `openChildSpace` opens a record's single child Space directly as a 1-level sidebar row.
   */
  collection?: SpaceCollection;
  /**
   * What ships to the Store when this Space is published as a root (truths SPC-150 to SPC-152). Declared on the root's
   * own definition; publishing is refused until it is.
   */
  store?: SpaceStore;
  /** Reproducible source dependencies not discovered by the module graph. */
  sourceIncludes?: string[];
  /** Explicit synthetic action cases for offline render verification. */
  verificationFixtures?: string;
}

/** One sidebar folder declared under `collection.groupBy.groups`. */
export interface SpaceCollectionGroup {
  /** Stable lowercase slug for this folder (`[a-z0-9][a-z0-9_-]{0,63}`). */
  key: string;
  /** Display label in the sidebar; defaults to `key` when omitted. */
  label?: string;
  /** Optional Phosphor icon (`'phosphor:<kebab-name>'`) shown on the folder row. */
  icon?: string;
  /**
   * Select/status option names (or option IDs) grouped under this folder. When omitted, matches the single option
   * whose label or ID equals `key` (case-insensitively).
   */
  values?: string[];
  /**
   * View params applied when clicking this folder row (keys must be declared in `params`).
   * When omitted and `groupBy.param` is declared, defaults to `{ [groupBy.param]: key }`.
   */
  params?: Record<string, string | number | boolean>;
}

/** Organizes a collection's sidebar rows into folders derived from one `select` or `status` property. */
export interface SpaceCollectionGroupBy {
  /** Property key or display name of a `select` or `status` property on the collection database. */
  property: string;
  /**
   * Explicit ordered sidebar folders (stay visible even when empty). When omitted, one folder per non-empty option
   * in the property's schema order is shown.
   */
  groups?: SpaceCollectionGroup[];
  /**
   * Optional declared view param name set to each folder's `key` when that folder is clicked (unless the group
   * declares its own `params`).
   */
  param?: string;
  /** Label for records whose property is empty or matches no explicit group. */
  ungroupedLabel?: string;
}

/** Collection declaration for sidebar record rows under a Space. */
export interface SpaceCollection {
  database: string;
  titleProperty: string;
  parentProperty?: string;
  allowCreate?: boolean;
  where?: NativeFilter;
  /** Group sidebar rows into folders derived from one `select` or `status` property. */
  groupBy?: string | SpaceCollectionGroupBy;
  /**
   * When true, a collection record that owns exactly one child Space opens that child Space directly as a single
   * sidebar row instead of nesting the child Space underneath the record row.
   */
  openChildSpace?: boolean;
}

/**
 * The Store allowlist: `ships` maps the source key of this Space and of each sub-Space that goes to the Store to the
 * aliases of its linked items (databases, Skills, automations, pages) that go with it. Anything unlisted stays private,
 * a sub-Space or link added later included. A listed sub-Space needs its parent listed too, and a shipped view must
 * list every database it reads or writes. Spaces inside records travel with their record.
 *
 * ```ts
 * store: { ships: { coding: ['repositories'], workspaces: ['workspaces', 'new-workspace'] } }
 * ```
 */
export interface SpaceStore {
  ships: Record<string, string[]>;
}

export interface SpacesWorkspace {
  /** One project, independently built/released definitions. */
  spaces: Record<string, { definition: string; parent?: string; defaultChild?: string }>;
  resources?: Record<string, { kind: SpaceResourceReference['kind']; source: string }>;
  defaultSpace?: string;
}

export function defineSpace<const T extends SpaceDefinition>(definition: T): T { return definition; }
export function defineSpaces<const T extends SpacesWorkspace>(workspace: T): T { return workspace; }

export interface SpaceActionDescriptor {
  id: string;
  inputSchema: ToolInputSchema;
  /** Determined by the server's tool classifier, not the source author. */
  readOnly: boolean;
}

/** Who the Space is drawn for: its editors, or the public (Site and link visitors, signed-in people who cannot edit). */
export type SpaceAudience = 'editor' | 'public';
/** What the published view marks editor-only; sent to editors only. */
export interface SpaceEditorsOnly {
  view?: true;
  shows?: string[];
  actions?: string[];
  params?: string[];
  /** Database binding alias to its editor-only property names. */
  columns?: Record<string, string[]>;
}

/**
 * The editor-only column names a definition declares on one database resource:
 * `EditorOnlyColumns<typeof definition, 'tickets'>`.
 */
export type EditorOnlyColumns<D extends Pick<SpaceDefinition, 'resources'>, A extends keyof NonNullable<D['resources']>> =
  NonNullable<D['resources']>[A] extends { columns: infer C } ? Extract<{ [K in keyof C]: C[K] extends { editorsOnly: true } ? K : never }[keyof C], string>
    : never;
/**
 * A row as one audience reads it: for the public, the editor-only columns are absent from `properties` (or from the
 * row itself when it has no `properties`). `AudienceRow<Row, EditorOnlyColumns<typeof definition, 'tickets'>>`.
 */
export type AudienceRow<Row, Cols extends string, A extends SpaceAudience = 'public'> = A extends 'editor' ? Row
  : Row extends { properties: infer P } ? Omit<Row, 'properties'> & { properties: Omit<P, Cols> } : Omit<Row, Cols>;

export interface SpaceRuntimeDescriptor {
  id: string;
  revision: number;
  /** Opaque host identity includes actor/link, record context and live policy version. */
  cacheScope: string;
  /** Who the server drew this descriptor for. Absent on older servers, which means `public`. */
  audience?: SpaceAudience;
  /** Editors only: what this view marks editor-only, so the host can offer View as the public. */
  editorsOnly?: SpaceEditorsOnly;
  /**
   * Host-set: an editor is viewing this Space as the public. The SDK applies the public floors in the page
   * (editor-only lists, actions, params and columns gone); anything still allowed runs as the editor.
   */
  viewAs?: 'public';
  navigation?: string[];
  /** Declared viewer reads; present only for a signed-in viewer, never on a Site. */
  viewerReads?: SpaceViewerReadFamily[];
  /** Declared cloud computer access; present only for a signed-in Editor, never on a Site. */
  cloudComputer?: SpaceCloudComputerLevel;
  /** Declared cloud computer service ids; present only for a signed-in Editor, never on a Site. */
  cloudComputerServices?: string[];
  /** V4: declared URL params (never a record param's `page` rule), list names and chrome of the executable revision. */
  params?: Record<string, Omit<SpaceViewParam, 'page'>>;
  shows?: Record<string, SpaceShownDescriptor>;
  chrome?: SpaceChrome;
  actions: Record<string, SpaceActionDescriptor>;
  /** The functions this viewer may call from the page (`expose: ['page']` and their role in `access`). */
  functions?: Record<string, import('./functions').SpaceFunctionDescriptor>;
  /** Declared remote Space API aliases (`defineSpace({ apis })`); signed-in viewers only, never Sites. */
  apis?: string[];
  bindings: Record<string, {
    kind: SpaceResourceReference['kind'];
    operations?: Partial<Record<'query' | 'insert' | 'update' | 'delete', string>>;
    /** Signed-in viewers: the opaque name of this database's live change signal (never its id). */
    live?: string;
  }>;
}

export interface SpaceActionOptions {
  /** A caller-controlled idempotency key is stable across a deliberate retry. */
  requestId?: string;
  /** Revision discovered with the native schema/query; required for row writes. */
  schemaRevision?: number;
  readOnly?: boolean;
  dedupe?: boolean;
  /**
   * A write that is one step of a batch: the host skips re-reading every cached list after it,
   * and the batch calls `queryClient.invalidate()` once at the end. Hosts that predate it ignore it.
   */
  deferRefresh?: boolean;
  /**
   * A cached read (`dedupe`) that must show the provider's current answer even while the view opens
   * (a check made right before a send, say). Without it, a signed-in host may first answer a provider
   * read with the person's last result of that exact read, then refresh the view with the provider's
   * answer a moment later. Hosts that predate it ignore it.
   */
  fresh?: boolean;
  /**
   * A read that accepts an answer up to this many seconds old (1 to 300): a signed-in host answers it with the
   * person's own result of that exact read from that window, checked like a last result (same sign-in, no write
   * since), and asks the provider only when there is none. For data that changes slowly, such as a health board's
   * provider reads, so a page opened again soon after costs the provider nothing. Pass it to `useAction(id).call`
   * (or `callAction`); a `useActionQuery` read already opens on its last result. The host caps it at 300 and ignores
   * it below 1, with `fresh` or `requestId`, and for Site or link visitors; hosts that predate it ignore it.
   */
  maxAgeSeconds?: number;
}

export type SpaceDocumentBodyRequest = {
  operation: 'read'; binding: string; recordKey: string; readAction: string;
} | {
  operation: 'save'; binding: string; recordKey: string; readAction: string; writeAction: string;
  contentMarkdown: string; expectedRevision: number; schemaRevision: number; requestId: string;
};
export interface SpaceDocumentBodyRead {
  record_key: string; title: string | null; revision: number; schema_revision: number; content_markdown: string;
}
export type SpaceDocumentBodySave = {
  status: 'succeeded'; billing_status: 'free'; receipt_id: string; result: NativeMutationReceipt;
} | { status: 'unchanged'; revision: number; schema_revision: number };
export type SpaceDocumentBodyResult = SpaceDocumentBodyRead | SpaceDocumentBodySave;

export interface SpaceActionFailureDetails {
  requestId: string;
  receiptId?: string;
  status?: string;
  pendingRequestIds?: string[];
  /**
   * Why a settled action failed, when the host knows a stable reason: `read_timeout` (a read its time limit stopped)
   * or `rate_limited` (the call was sent too fast for its provider; it took no effect, so retry after a few seconds)
   * or `rate_limited_unconfirmed` (the provider rate limited a write, which may still have gone through: never send
   * it again on your own; let the person check, then retry)
   * or `connection_unavailable` (the connection the action runs through is not usable as saved: a retry never clears it;
   * the Editor who published the Space reconnects that integration, or publishes the Space again).
   */
  code?: string;
}

/** Retain requestId when offering a retry of an uncertain external effect. */
export class SpaceActionError extends Error implements SpaceActionFailureDetails {
  constructor(message: string, public readonly requestId: string, public readonly receiptId?: string,
    public readonly status?: string, public readonly pendingRequestIds?: string[], public readonly code?: string) {
    super(message); this.name = 'SpaceActionError';
  }
}

export function spaceActionFailureDetails(error: unknown): SpaceActionFailureDetails | undefined {
  if (!(error instanceof SpaceActionError)) return undefined;
  return { requestId: error.requestId, receiptId: error.receiptId, status: error.status, pendingRequestIds: error.pendingRequestIds,
    ...(error.code ? { code: error.code } : {}) };
}

export function restoreSpaceActionError(message: string, details?: SpaceActionFailureDetails): Error {
  return details ? new SpaceActionError(message, details.requestId, details.receiptId, details.status, details.pendingRequestIds, details.code)
    : new Error(message);
}

/** Superseded UI intent, distinct from an authorization or transport failure. */
export class SpaceNavigationCancelled extends Error {
  readonly code = 'space_navigation_cancelled';
  constructor(message = 'This navigation is no longer active.') { super(message); this.name = 'SpaceNavigationCancelled'; }
}

export function isSpaceNavigationCancelled(error: unknown): error is SpaceNavigationCancelled {
  // Source bundles and the host may contain separate SDK instances.
  return error instanceof Error && error.name === 'SpaceNavigationCancelled'
    && (error as SpaceNavigationCancelled).code === 'space_navigation_cancelled';
}

export type SpaceRuntimeFailureDetails = SpaceActionFailureDetails | { kind: 'navigation_cancelled' };
export function spaceRuntimeFailureDetails(error: unknown): SpaceRuntimeFailureDetails | undefined {
  return isSpaceNavigationCancelled(error) ? { kind: 'navigation_cancelled' } : spaceActionFailureDetails(error);
}
export function restoreSpaceRuntimeError(message: string, details?: SpaceRuntimeFailureDetails): Error {
  if (details && 'kind' in details) return details.kind === 'navigation_cancelled' ? new SpaceNavigationCancelled(message) : new Error(message);
  return restoreSpaceActionError(message, details);
}

export function spaceQueryKey(runtime: NotisRuntime | null, key: readonly unknown[]): readonly unknown[] {
  if (runtime?.resource?.kind !== 'space') return key;
  const space = runtime.space;
  if (!space?.cacheScope || space.id !== runtime.resource.id || space.revision !== runtime.resource.revision) {
    throw new Error('The host must provide this Space revision and access context.');
  }
  // Viewing as the public reads other rows than editing: never share their cache entries.
  return ['space', space.id, space.revision, space.cacheScope, ...(space.viewAs === 'public' ? ['view-as-public'] : []), ...key];
}

/** Who the page is drawn for: `editor` only for an editor who is not viewing the Space as the public. */
export function spaceAudience(space: SpaceRuntimeDescriptor | null | undefined): SpaceAudience {
  return space?.audience === 'editor' && space.viewAs !== 'public' ? 'editor' : 'public';
}

/** Whether the person is an editor who could view this Space as the public (the view marks something editor-only). */
export function spaceMarksEditorsOnly(space: SpaceRuntimeDescriptor | null | undefined): boolean {
  const marks = space?.editorsOnly;
  if (space?.audience !== 'editor' || !marks) return false;
  return Boolean(marks.view || marks.shows?.length || marks.actions?.length || marks.params?.length
    || Object.values(marks.columns ?? {}).some(columns => columns.length));
}

const without = <T>(record: Record<string, T> | undefined, names: readonly string[] | undefined): Record<string, T> | undefined =>
  record && names?.length ? Object.fromEntries(Object.entries(record).filter(([name]) => !names.includes(name))) : record;

/**
 * The descriptor the public receives, computed from an editor's: editor-only lists, actions, params and the row
 * operations backed by them removed, and the signed-in-only reads a Site never gets. Same floors as the server.
 */
export function publicSpaceDescriptor(space: SpaceRuntimeDescriptor): SpaceRuntimeDescriptor {
  const marks = space.editorsOnly ?? {};
  const actions = without(space.actions, marks.actions) ?? {};
  const bindings = Object.fromEntries(Object.entries(space.bindings ?? {}).map(([alias, binding]) => [alias, binding.operations
    ? { ...binding, operations: Object.fromEntries(Object.entries(binding.operations).filter(([, id]) => Boolean(id && Object.hasOwn(actions, id)))) }
    : binding]));
  const { editorsOnly: _marks, viewerReads: _reads, cloudComputer: _computer, apis: _apis, ...rest } = space;
  const functions = Object.fromEntries(Object.entries(space.functions ?? {}).filter(([, declared]) => declared.public));
  return { ...rest, audience: 'public', actions, bindings,
    ...(space.functions ? { functions } : {}),
    ...(space.shows ? { shows: without(space.shows, marks.shows) } : {}),
    ...(space.params ? { params: without(space.params, marks.params) } : {}) };
}

const fold = (name: string) => name.toLowerCase();
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * The editor-only columns of what one read or write touches, while an editor views the Space as the public.
 * `hidden`: folded property names (a declared name may also be a property id, which the server accepts).
 * `ids`: property ids known to be editor-only (learned from a schema or `runtime.databases`).
 * `title`: the database's title column is editor-only, so the row's `title` is too.
 */
interface ColumnFloor {
  hidden: ReadonlySet<string>;
  ids: ReadonlySet<string>;
  title: boolean;
  /** Told the real names of the editor-only properties a row carried, and whether its title was one of them. */
  seen?: (names: readonly string[], title: boolean) => void;
}

/**
 * Whether the row's title is the value of an editor-only column. Rows do not name their title property, but they
 * carry it among their properties under its name: an editor-only property holding exactly the row's title is taken
 * to be the title column. A coincidence over-strips the title, which the preview accepts.
 */
function titleColumnHidden(row: Record<string, unknown>, hidden: ReadonlySet<string>): boolean {
  const { title, properties } = row;
  return typeof title === 'string' && title !== '' && isRecord(properties)
    && Object.entries(properties).some(([name, value]) => hidden.has(fold(name)) && value === title);
}

/** One row (or record) as the public reads it, the server's floor (`ColumnFloor.row` in space_audience.py). */
function floorRow<T>(row: T, floor: ColumnFloor): T {
  if (!isRecord(row) || !floor.hidden.size) return row;
  const result: Record<string, unknown> = { ...row };
  const title = floor.title || titleColumnHidden(row, floor.hidden);
  const named: string[] = [];
  const visible = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries(fields).filter(([name]) => {
    const hidden = floor.hidden.has(fold(name)) || floor.ids.has(name);
    if (hidden) named.push(name);
    return !hidden;
  }));
  let nested = false;
  for (const field of ['properties', 'property_states']) {
    const fields = result[field];
    if (isRecord(fields)) { nested = true; result[field] = visible(fields); }
  }
  // A row without `properties` carries its columns itself (see AudienceRow).
  if (!nested) {
    const kept = visible(result);
    for (const key of Object.keys(result)) if (!Object.hasOwn(kept, key)) delete result[key];
  }
  if (title) delete result.title;
  floor.seen?.(named, title);
  return result as T;
}

/** A schema the public reads: the editor-only properties gone, their ids and title learned for later checks. */
function floorSchema(schema: Record<string, unknown>, floor: ColumnFloor, learn: (ids: string[], names: string[], title: boolean) => void) {
  const properties = schema.properties;
  if (!isRecord(properties)) return schema;
  const ids = Object.entries(properties).filter(([id, property]) => floor.hidden.has(fold(id)) || floor.ids.has(id)
    || (isRecord(property) && typeof property.name === 'string' && floor.hidden.has(fold(property.name)))).map(([id]) => id);
  if (!ids.length) return schema;
  const names = ids.map(id => properties[id]).filter(isRecord).map(property => property.name).filter((name): name is string => typeof name === 'string');
  learn(ids, names, typeof schema.title_property_id === 'string' && ids.includes(schema.title_property_id));
  return { ...schema, properties: Object.fromEntries(Object.entries(properties).filter(([id]) => !ids.includes(id))),
    ...(Array.isArray(schema.property_order) ? { property_order: schema.property_order.filter(id => !ids.includes(id as string)) } : {}) };
}

/**
 * A native answer as the public reads it: its rows, its single `row`, `record` or `document`, a record read that is
 * the row itself, and its schema (the server's `ColumnFloor.result`).
 */
function floorResult<T>(value: T, floor: ColumnFloor, learn: (ids: string[], names: string[], title: boolean) => void = () => {}): T {
  if (!floor.hidden.size) return value;
  if (Array.isArray(value)) return value.map(row => floorRow(row, floor)) as T;
  if (!isRecord(value)) return value;
  let title = floor.title;
  let result: Record<string, unknown> = { ...value };
  if (isRecord(result.schema)) {
    result.schema = floorSchema(result.schema, floor, (ids, names, hiddenTitle) => { title ||= hiddenTitle; learn(ids, names, hiddenTitle); });
  }
  const rows = { ...floor, title };
  if (Array.isArray(result.rows)) result.rows = result.rows.map(row => floorRow(row, rows));
  for (const name of ['row', 'record', 'document']) if (isRecord(result[name])) result[name] = floorRow(result[name], rows);
  if (isRecord(result.properties) && ('record_key' in result || 'id' in result)) result = floorRow(result, rows);
  return result as T;
}

/** Rows with these properties removed (matched case-insensitively), as the server sends them to the public. */
export function withoutEditorColumns<T>(rows: readonly T[], columns: readonly string[]): T[] {
  if (!columns.length) return rows.slice();
  const floor: ColumnFloor = { hidden: new Set(columns.map(fold)), ids: new Set(), title: false };
  return rows.map(row => floorRow(row, floor));
}

/**
 * Whether a read or write names an editor-only column: a `property` or `property_id` reference anywhere (filters,
 * sorts, search, aggregate, projection), a written `properties` key, and the title (`{column: 'title'}` or a
 * `columns.title` write) once the title column is known to be editor-only.
 *
 * A `property_id` is matched against the ids learned from a schema or `runtime.databases`; the Space descriptor itself
 * carries no schema, so before one is learned only an id equal to a declared editor-only name (the server accepts an
 * exact id there) is refused, and an id of an editor-only column declared by name is not.
 */
function namesEditorColumn(value: unknown, floor: ColumnFloor): boolean {
  if (Array.isArray(value)) return value.some(item => namesEditorColumn(item, floor));
  if (!isRecord(value)) return false;
  const { property, property_id: propertyId, column, properties: written, columns } = value;
  if (typeof property === 'string' && floor.hidden.has(fold(property))) return true;
  if (typeof propertyId === 'string' && (floor.ids.has(propertyId) || floor.hidden.has(fold(propertyId)))) return true;
  if (floor.title && column === 'title') return true;
  // A row write names its columns as the keys of `properties`.
  if (isRecord(written) && Object.keys(written).some(name => floor.hidden.has(fold(name)) || floor.ids.has(name))) return true;
  if (floor.title && isRecord(columns) && Object.hasOwn(columns, 'title')) return true;
  return Object.values(value).some(item => namesEditorColumn(item, floor));
}

/** Host record components held to the public floor; `columns` reads the editor-only names known at render time. */
export type SpacePublicRecordUI = (ui: NotisRuntimeUI, columns: () => readonly string[]) => NotisRuntimeUI;

/**
 * SDK defense in depth. The host/server independently reject these transports.
 * With `space.viewAs === 'public'` it also applies the public floors in the page (View as the public): the
 * descriptor the public would receive, editor-only lists and actions refused, editor-only columns left out of every
 * row the page can read (actions, lists, document bodies, the collection item, host record components) and refused
 * in every read or write that names them. Actions still run as the editor, so this floor is what keeps the preview
 * true; real public visitors are held to it by the server.
 *
 * `options.publicRecordUI` holds the host record components to the floor (the provider passes the React one). Without
 * it, the host components that draw a record's properties are left out while viewing as the public.
 */
export function guardSpaceRuntime(runtime: NotisRuntime | null, onProtocolError?: (error: Error) => void,
  options: { publicRecordUI?: SpacePublicRecordUI } = {}): NotisRuntime | null {
  if (runtime?.resource?.kind !== 'space') return runtime;
  spaceQueryKey(runtime, []);
  const protocolError = (message: string, key?: QueryErrorKey) => {
    const error = key ? new SdkQueryError(key, message, runtime.context?.locale) : new Error(message);
    onProtocolError?.(error); return error;
  };
  const deny = async (): Promise<never> => { throw protocolError('Use a declared Space action; account-wide tool and backend calls are unavailable.'); };
  const callAction = runtime.callAction;
  const callFunction = runtime.callFunction;
  const callRemoteFunction = runtime.callRemoteFunction;
  if (!callAction) throw new Error('This host needs the current Space action protocol.');
  const asPublic = runtime.space!.viewAs === 'public';
  const space = asPublic ? publicSpaceDescriptor(runtime.space!) : runtime.space!;
  const viewerRead = asPublic ? undefined : runtime.viewerRead;
  const shown = runtime.shown;
  const cloudComputer = asPublic ? undefined : runtime.spaceCloudComputer;
  const cloudLevel = space.cloudComputer;
  const guardedCloud = (operation: SpaceCloudComputerOperation) => {
    if (!cloudComputer || !spaceCloudComputerAllows(cloudLevel, operation)) {
      throw protocolError(operation === 'facts' || operation === 'folder' ? 'This Space does not use the Cloud Computer.'
        : 'This Space does not declare cloudComputer: shell.');
    }
    return cloudComputer;
  };
  // Hosts that predate services, jobs or the folder do not offer them.
  const lease = cloudComputer?.lease, access = cloudComputer?.access, job = cloudComputer?.job, folder = cloudComputer?.folder;
  const sendFile = cloudComputer?.sendFile, importUrl = cloudComputer?.importUrl;
  const declaredService = (service: unknown) => {
    const declared = runtime.space!.cloudComputerServices;
    if (typeof service !== 'string' || !Array.isArray(declared) || !declared.includes(service)) {
      throw protocolError('This Space does not declare that Cloud Computer service.');
    }
  };
  const undeclared = (key?: QueryErrorKey) => protocolError('This action is not declared by the published Space.', key);
  const columnRefused = (key?: QueryErrorKey) => protocolError('The public cannot read or write this column.', key);

  // View as the public: what is editor-only, by binding alias, plus what the page learns while it reads.
  const hiddenColumns = asPublic ? runtime.space!.editorsOnly?.columns ?? {} : {};
  const declared = (alias?: string): readonly string[] => alias === undefined ? Object.values(hiddenColumns).flat()
    : (Object.hasOwn(hiddenColumns, alias) ? hiddenColumns[alias] : undefined) ?? [];
  const anyHidden = new Set(declared().map(fold));
  /** Real names of editor-only properties seen in rows and schemas, for the host components that match names exactly. */
  const observed = new Set<string>();
  /** Editor-only property ids, learned from schemas and `runtime.databases`. */
  const hiddenIds = new Set<string>();
  /** Aliases whose title column is editor-only; `titleSomewhere` when a database names no alias. */
  const hiddenTitles = new Set<string>();
  let titleSomewhere = false;
  if (anyHidden.size) {
    for (const database of runtime.databases ?? []) {
      const alias = database?.slug && Object.hasOwn(hiddenColumns, database.slug) ? database.slug : undefined;
      const hidden = alias === undefined ? anyHidden : new Set(declared(alias).map(fold));
      for (const property of database?.properties ?? []) {
        if (!property?.name || !(hidden.has(fold(property.name)) || (property.id && hidden.has(fold(property.id))))) continue;
        if (property.id) hiddenIds.add(property.id);
        observed.add(property.name);
        if (property.type === 'title') { if (alias === undefined) titleSomewhere = true; else hiddenTitles.add(alias); }
      }
    }
  }
  /**
   * The floor of one database (`alias`), or of every database when the alias is unknown or ambiguous: an action can
   * then return rows of any of them, so the union of their editor-only columns is left out (over-stripping is safe).
   */
  const floorOf = (alias: string | undefined): ColumnFloor => {
    const hidden = alias === undefined ? anyHidden : new Set(declared(alias).map(fold));
    return { hidden, ids: hiddenIds,
      title: hidden.size > 0 && (titleSomewhere || (alias === undefined ? hiddenTitles.size > 0 : hiddenTitles.has(alias))),
      seen: (names, title) => {
        for (const name of names) observed.add(name);
        if (title && alias !== undefined) hiddenTitles.add(alias);
      } };
  };
  const learnOf = (alias: string | undefined) => (ids: string[], names: string[], title: boolean) => {
    for (const id of ids) hiddenIds.add(id);
    for (const name of names) observed.add(name);
    if (title) { if (alias === undefined) titleSomewhere = true; else hiddenTitles.add(alias); }
  };
  /** The one binding an action belongs to (one of its row operations); undefined when none or several. */
  const aliasOfAction = (actionId: string) => {
    const aliases = Object.entries(space.bindings ?? {}).filter(([, binding]) =>
      binding.operations && Object.values(binding.operations).includes(actionId)).map(([alias]) => alias);
    return aliases.length === 1 ? aliases[0] : undefined;
  };
  const declaredBinding = (alias: unknown): alias is string => typeof alias === 'string' && Object.hasOwn(space.bindings ?? {}, alias);
  const documentBody = runtime.documentBody;
  const subscribeDatabase = runtime.subscribeDatabase;
  const draftHandover = runtime.draftHandover;
  const collectionItem = runtime.context?.collectionItem;

  const publicFloors: Partial<NotisRuntime> = !asPublic ? {} : {
    // Document bodies are not columns, but the read and write actions must be the public's, and the title is a column.
    ...(documentBody ? { documentBody: async (request: SpaceDocumentBodyRequest): Promise<SpaceDocumentBodyResult> => {
      const actionIds = isRecord(request) ? [request.readAction, ...(request.operation === 'save' ? [request.writeAction] : [])] : [];
      if (!actionIds.length || !declaredBinding(request.binding)
        || actionIds.some(id => typeof id !== 'string' || !Object.hasOwn(space.actions, id))) throw undeclared();
      const result = await documentBody(request);
      // The answer does not say which column is the title: it is left out once the page has learned that.
      return request.operation === 'read' && floorOf(request.binding).title && isRecord(result) && 'content_markdown' in result
        ? { ...result, title: null } : result;
    } } : {}),
    // A change signal carries no rows; only the public descriptor's databases have one.
    ...(subscribeDatabase ? { subscribeDatabase: (slug: string, onChange: () => void, config?: SubscribeDatabaseOptions) => {
      if (!declaredBinding(slug) || space.bindings[slug].kind !== 'database') { config?.onStatusChange?.(false); return () => {}; }
      return subscribeDatabase(slug, onChange, config);
    } } : {}),
    // The selected row goes to the editor's own Manager draft, never to the page; its read must be the public's.
    ...(draftHandover ? { draftHandover: async (payload: HandoverPayload) => {
      const record = payload && typeof payload === 'object' ? payload.record : undefined;
      if (record && (!declaredBinding(record.binding) || typeof record.readAction !== 'string'
        || !Object.hasOwn(space.actions, record.readAction))) throw undeclared();
      return draftHandover(payload);
    } } : {}),
    ...(anyHidden.size && isRecord(collectionItem) ? { context: { ...runtime.context, collectionItem: (() => {
      const item = floorRow(collectionItem, floorOf(undefined));
      return { ...item, title: typeof item.title === 'string' ? item.title : '' };
    })() } } : {}),
    // Host record components read and write with the editor's authority: hold what they draw to the floor.
    ...(anyHidden.size && runtime.ui ? { ui: options.publicRecordUI
      ? options.publicRecordUI(runtime.ui, () => [...new Set([...declared(), ...observed])])
      : { ...runtime.ui, DocumentEditor: undefined, DocumentPage: undefined, RecordProperties: undefined } } : {}),
  };

  return Object.freeze({ ...runtime, space, callTool: deny, request: deny, listTools: deny, ...publicFloors,
    shown: shown ? async function guardedShown<TResult>(name: string, params: Record<string, unknown> = {},
      options: SpaceShownOptions = {}): Promise<TResult> {
      const list = space.shows && Object.hasOwn(space.shows, name) ? space.shows[name] : null;
      if (!list || !('database' in list)) throw protocolError('This view does not declare that list with a filter.', 'listUnavailable');
      if (!asPublic) return shown<TResult>(name, params, options);
      const visible = space.params ? Object.fromEntries(Object.entries(params).filter(([param]) => Object.hasOwn(space.params!, param))) : params;
      const floor = floorOf(list.database);
      // The declared filter may read an editor-only column; the caller's sorts may not.
      if (floor.hidden.size && namesEditorColumn(options, floor)) throw columnRefused('readUnavailable');
      return floorResult(await shown<TResult>(name, visible, options), floor, learnOf(list.database));
    } : undefined,
    handover: undefined,
    // View as the public never reads the editor's own connected apps.
    ...(asPublic ? { spaceFiles: undefined, spaceConnections: undefined } : {}),
    // The legacy facts hook keeps working in a Space that declares the cloud computer.
    cloudComputerFacts: cloudComputer && cloudLevel ? async (options?: { refresh?: boolean }) => guardedCloud('facts').facts(options) : undefined,
    spaceCloudComputer: cloudComputer && cloudLevel ? Object.freeze({
      revisionChanged: cloudComputer.revisionChanged,
      status: () => cloudComputer.status(),
      requestApproval: () => cloudComputer.requestApproval(),
      facts: async (options?: { refresh?: boolean }) => guardedCloud('facts').facts(options),
      run: async (input: SpaceCloudComputerRunInput) => guardedCloud('run').run(input),
      upload: async (input: SpaceCloudComputerUploadInput) => guardedCloud('upload').upload(input),
      lease: lease ? async (input: SpaceCloudComputerLeaseInput) => {
        guardedCloud('service.lease');
        declaredService(input?.service);
        return lease.call(cloudComputer, input);
      } : undefined,
      access: access ? async (input: SpaceCloudComputerAccessInput) => {
        guardedCloud('service.access');
        declaredService(input?.service);
        return access.call(cloudComputer, input);
      } : undefined,
      job: job ? async <O extends SpaceCloudComputerJobOperation>(operation: O, input: SpaceCloudComputerJobInput) => {
        if (operation !== 'job.status' && operation !== 'job.logs' && operation !== 'job.cancel') {
          throw protocolError('Choose a supported Cloud Computer job operation.');
        }
        guardedCloud(operation);
        return cloudComputer.job!<O>(operation, input);
      } : undefined,
      folder: folder ? async () => { guardedCloud('folder'); return folder.call(cloudComputer); } : undefined,
      sendFile: sendFile ? async (input: SpaceCloudComputerFileUpload) => {
        guardedCloud('transfer.begin');
        return sendFile.call(cloudComputer, input);
      } : undefined,
      importUrl: importUrl ? async (input: SpaceCloudComputerImportInput) => {
        guardedCloud('import');
        return importUrl.call(cloudComputer, input);
      } : undefined,
    } satisfies SpaceCloudComputerTransport) : undefined,
    viewerRead: viewerRead ? async function guardedViewerRead<TResult>(operation: SpaceViewerReadOperation,
      input: Record<string, unknown> = {}): Promise<TResult> {
      const family = Object.hasOwn(SPACE_VIEWER_READ_OPERATIONS, operation) ? SPACE_VIEWER_READ_OPERATIONS[operation] : null;
      if (!family) throw protocolError('Viewer reads never change data. Choose a supported read.', 'readUnavailable');
      if (!space.viewerReads?.includes(family)) throw protocolError(`This Space does not declare viewer reads of ${family}.`, 'readUnavailable');
      return viewerRead<TResult>(operation, input);
    } : undefined,
    callFunction: callFunction ? async function guardedFunction<TResult>(name: string, input: Record<string, unknown> = {},
      options: import('./functions').SpaceFunctionCallOptions = {}): Promise<TResult> {
      if (!space.functions || !Object.hasOwn(space.functions, name)) throw protocolError('This view cannot call that function.', 'actionUnavailable');
      return callFunction<TResult>(name, input, options);
    } : undefined,
    callRemoteFunction: !asPublic && callRemoteFunction ? async function guardedRemoteFunction<TResult>(alias: string, name: string,
      input: Record<string, unknown> = {}, options: import('./functions').SpaceFunctionCallOptions = {}): Promise<TResult> {
      if (!space.apis?.includes(alias)) throw protocolError(`This Space does not declare API '${alias}'.`, 'actionUnavailable');
      return callRemoteFunction<TResult>(alias, name, input, options);
    } : undefined,
    async callAction<TResult>(id: string, inputs: Record<string, unknown> = {}, options: SpaceActionOptions = {}): Promise<TResult> {
      const descriptor = Object.hasOwn(space.actions, id) ? space.actions[id] : null;
      if (!descriptor) throw undeclared(options.readOnly || options.dedupe ? 'actionUnavailable' : undefined);
      if ((options.readOnly || options.dedupe) && !descriptor.readOnly) throw protocolError('A write action cannot run as a cached read.', 'readUnavailable');
      if (!asPublic) return callAction<TResult>(id, inputs, options);
      // A row operation of one binding reads that binding; a named action, or one several bindings share, any of them.
      const alias = aliasOfAction(id);
      const floor = floorOf(alias);
      // Every input is checked, not only `request`: a named action's inputs may carry a filter or a row write too.
      // A template that maps a plain input onto an editor-only column cannot be seen from here; the server refuses it.
      if (floor.hidden.size && namesEditorColumn(inputs, floor)) throw columnRefused(options.readOnly || options.dedupe ? 'readUnavailable' : undefined);
      return floorResult(await callAction<TResult>(id, inputs, options), floor, learnOf(alias));
    },
  });
}
