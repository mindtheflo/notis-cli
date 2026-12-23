/**
 * The controller for comments on passages of a record's text: a `useComments` controller (reading, live feed,
 * replies, Archive, Delete, Edit, where a thread goes) plus where each thread sits (its field and quoted words), the
 * comment being written on a selection, which threads read Passage changed (their words are gone; they stay open with
 * the old quote), and the reading order. `CommentableText`, `CommentableRichText` and `PassageCommentPane` render from
 * it. Its modes default to text (a selection) and the whole page.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SpaceCommentAnchor } from '../../space';
import {
  commentDraftKey, forgetCommentDraft, hasDraftContent, listenCommentDraft, readCommentDraft, registerCommentOwner, takeReturnedSend,
  writeCommentDraft,
} from './commentDrafts';
import { inheritedCommentState, useCommentHandover, useCommentViewToken } from './handover';
import { compareThreadPagePlace, isWholePageComment, type CommentThread } from './commentModel';
import { useCommentFocusParam } from './hostComments';
import { activeCommentPageRoots, orderThreadsByPageDom, type PageDomOrderOptions } from './pageOrder';
import { useComments, type CommentController, type CommentFile, type UseCommentsOptions } from './useComments';
import { passageOffset, type PassageAnchor, type PassageField } from './passageModel';
import type { CommentNewTo } from './useCommentRouting';

const passageDomOptionsMap = new WeakMap<PassageCommentController, PageDomOrderOptions>();

/** Internal DOM-order fallback options for `PassageCommentPane`'s `usePageOrderedThreads`. */
export function passageDomOrderOptions(controller: PassageCommentController): PageDomOrderOptions | undefined {
  return passageDomOptionsMap.get(controller);
}

/** Where a thread was opened: its highlight in the text, its card or its quote in the pane, or a link to one comment. */
export type PassageOpenedFrom = 'passage' | 'pane' | 'quote' | 'link';

export interface UsePassageCommentsOptions extends Omit<UseCommentsOptions, 'onSelectThread'> {
  /** The text properties comments can sit on, in reading order. */
  fields: readonly PassageField[];
  /**
   * Each field's value as edited on screen, by field key: a thread whose words are no longer there reads Text
   * changed, and threads list in reading order. A field left out is never marked changed.
   */
  values?: Readonly<Record<string, string>>;
  /** The group of fields on screen (a language). Null: every field. */
  group?: string | null;
  /** A thread was opened. Show its field (switch to its group, open the pane) before its passage flashes. */
  onOpen?(thread: CommentThread, passage: PassageAnchor | undefined, from: PassageOpenedFrom): void;
  /** A selection started a new comment: show the pane, which holds its box. */
  onDraft?(passage: PassageAnchor): void;
  /**
   * Open the thread of this comment (a root or a reply) once it is read: a link to one comment. Default: the
   * `comment` view param (`useCommentFocusParam`); null turns that off.
   */
  focusKey?: string | null;
}

export interface PassageCommentController {
  /** The underlying comment controller: thread cards, Archive, Delete, Edit, the status filter, routing and the toast. */
  controller: CommentController;
  fields: readonly PassageField[];
  field(key: string): PassageField | undefined;
  /** The passage a thread's first comment sits on; undefined for a comment on the whole record. */
  passageOf(rootKey: string): PassageAnchor | undefined;
  group: string | null;
  /** Threads of a group (default: the group on screen; null: all), open ones first, each in reading order. */
  threads(group?: string | null): CommentThread[];
  /** Threads on one field, in reading order. */
  threadsOn(field: string): CommentThread[];
  /** Open threads of a group (default: the group on screen; null: all). */
  openCount(group?: string | null): number;
  /** Whether a thread's quoted words are gone from its field. */
  isChanged(rootKey: string): boolean;
  /** The comment being written on a selection. */
  draft: PassageAnchor | null;
  /** The comment being placed or written on the page (the New comment menu): the same as `controller.draftPin`. */
  draftPin: CommentController['draftPin'];
  startDraft(passage: PassageAnchor): void;
  /**
   * Starts a new comment on a place the host names (Comment on a selection): words in one of `fields` open this
   * controller's own box on them, anything else the page's new comment. True when it was taken.
   */
  startAnchor(anchor: SpaceCommentAnchor): boolean;
  cancelDraft(): void;
  /**
   * Saves the draft with its text and the pictures and files attached to it (SPC-131: paste, drop or the paperclip),
   * either one enough. The box is free at once, for a comment on other words; true once saved, and its thread is then
   * selected. One that could not be saved comes back with its passage once no other new comment is being written.
   */
  send(body: string, files?: readonly CommentFile[], uploads?: readonly File[]): Promise<boolean>;
  /** A comment is being saved. */
  sending: boolean;
  /** The comment in the box could not be saved and came back. */
  failed: boolean;
  /** The thread whose passage flashes, whether to scroll to it, and a count that changes on each flash. */
  flash: { key: string; scroll: boolean; n: number } | null;
  /**
   * Opens a thread: its passage flashes and the pane selects it. From the page ('passage': a highlight or a field's
   * Comment count) or a link ('link') it is a reveal: `revealRequest` goes up by one and the host shows its Comments
   * panel (C8). From the pane ('pane', 'quote') the panel stays as it is.
   */
  open(thread: CommentThread, from: PassageOpenedFrom): void;
  openKey(rootKey: string, from: PassageOpenedFrom): void;
  /** Starts at 0 and goes up by one on each comment picked on the page: the same number as `controller.revealRequest`. */
  revealRequest: number;
  /** Rich text on screen reports which passages it shows and their character offsets: Text changed and ordering then follow what is rendered. */
  reportFound(field: string, keys: ReadonlySet<string> | null, offsets?: ReadonlyMap<string, number> | null): void;
}

const NO_FIELDS: readonly PassageField[] = Object.freeze([]);
const PASSAGE_MODES = Object.freeze(['text', 'page'] as const);

export function usePassageComments(options: UsePassageCommentsOptions): PassageCommentController {
  const { fields = NO_FIELDS, values, group = null } = options;
  const urlFocus = useCommentFocusParam();
  const focusKey = options.focusKey === undefined ? urlFocus : options.focusKey;
  const latest = useRef(options);
  latest.current = options;
  const fieldIndex = useMemo(() => new Map(fields.map((item, index) => [item.key, index])), [fields]);
  const field = useCallback((key: string) => fields.find(item => item.key === key), [fields]);

  const [flash, setFlash] = useState<PassageCommentController['flash']>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const openedFrom = useRef<PassageOpenedFrom>('pane');

  const passagesRef = useRef<Map<string, PassageAnchor>>(new Map());
  // Whether a comment on a passage is being written, for a comment on the page that failed and waits for its turn.
  const [writing, setWriting] = useState(false);
  const controller = useComments({
    ...options,
    writing,
    anchors: options.anchors,
    anchorKey: options.anchorKey ?? null,
    // This controller opens a linked comment itself, with its passage flash; its thread is still read for it.
    focusKey: null,
    linkKey: focusKey,
    modes: options.modes ?? PASSAGE_MODES,
    onSelectThread: (thread) => {
      const passage = passagesRef.current.get(thread.root.recordKey);
      const from = openedFrom.current;
      openedFrom.current = 'pane';
      latest.current.onOpen?.(thread, passage, from);
      if (timer.current) clearTimeout(timer.current);
      setFlash(current => ({ key: thread.root.recordKey, scroll: from !== 'passage', n: (current?.n ?? 0) + 1 }));
      timer.current = setTimeout(() => setFlash(null), 1600);
    },
  });

  // The passage each thread's first comment sits on: words in one of the declared fields.
  const passages = useMemo(() => {
    const map = new Map<string, PassageAnchor>();
    for (const comment of controller.comments) {
      const passage = comment.passage;
      if (comment.thread || !passage?.quote || !passage.field || !fieldIndex.has(passage.field)) continue;
      map.set(comment.recordKey, { field: passage.field, quote: passage.quote, prefix: passage.prefix, suffix: passage.suffix });
    }
    return map;
  }, [controller.comments, fieldIndex]);
  passagesRef.current = passages;

  // What rich text on screen shows, by field: it wins over the value for Text changed and supplies reading offsets when `values` is omitted.
  const [found, setFound] = useState<Readonly<Record<string, { keys: ReadonlySet<string>; offsets: ReadonlyMap<string, number> | null }>>>({});
  const reportFound = useCallback((
    key: string,
    keys: ReadonlySet<string> | null,
    offsets?: ReadonlyMap<string, number> | null,
  ) => {
    setFound(current => {
      const previous = current[key];
      if (!keys) {
        if (!previous) return current;
        const next = { ...current };
        delete next[key];
        return next;
      }
      const nextOffsets = offsets ? new Map(offsets) : null;
      const sameKeys = Boolean(previous && previous.keys.size === keys.size && [...keys].every(item => previous.keys.has(item)));
      const sameOffsets = Boolean(
        previous
        && ((previous.offsets == null && nextOffsets == null)
          || (previous.offsets != null && nextOffsets != null
            && previous.offsets.size === nextOffsets.size
            && [...nextOffsets].every(([id, offset]) => previous.offsets!.get(id) === offset))),
      );
      if (sameKeys && sameOffsets) return current;
      return { ...current, [key]: { keys: new Set(keys), offsets: nextOffsets } };
    });
  }, []);

  // Reading position and Text changed of every passage, from the rendered text or values on screen.
  const placement = useMemo(() => {
    const changed = new Set<string>();
    const rank = new Map<string, number>();
    const unlocated = new Set<string>();
    for (const [key, passage] of passages) {
      const index = fieldIndex.get(passage.field) ?? fields.length;
      const value = values?.[passage.field];
      const entry = found[passage.field];
      const shown = entry?.keys;
      const renderedAt = entry?.offsets?.get(key);
      const valueAt = value == null ? null : passageOffset(value, passage, field(passage.field)?.markdown);
      const at = renderedAt ?? valueAt;
      const gone = shown ? !shown.has(key) : value != null && valueAt == null;
      if (gone) changed.add(key);
      if (at == null && !gone) unlocated.add(key);
      rank.set(key, (gone ? fields.length + 1 : 0) + index + Math.min(at ?? 0, 999999) / 1000000);
    }
    return { changed, rank, unlocated };
  }, [passages, fieldIndex, fields.length, values, found, field]);

  const inGroup = useCallback((thread: CommentThread, wanted: string | null) => {
    if (wanted == null) return true;
    const passage = passages.get(thread.root.recordKey);
    if (!passage) return true;
    return (field(passage.field)?.group ?? null) === wanted;
  }, [passages, field]);
  const comparePassageFallback = useCallback((a: CommentThread, b: CommentThread) => {
    const aWhole = isWholePageComment(a);
    const bWhole = isWholePageComment(b);
    if (aWhole !== bWhole) return aWhole ? -1 : 1;
    if (aWhole && bWhole) return compareThreadPagePlace(a, b);
    const ra = placement.rank.get(a.root.recordKey);
    const rb = placement.rank.get(b.root.recordKey);
    if (ra !== undefined && rb !== undefined) {
      if (ra !== rb) return ra - rb;
      return compareThreadPagePlace(a, b);
    }
    if (ra !== undefined || rb !== undefined) return ra !== undefined ? -1 : 1;
    return compareThreadPagePlace(a, b);
  }, [placement]);
  const domOrderOptions = useMemo<PageDomOrderOptions>(() => ({
    fallbackCompare: comparePassageFallback,
    changedIds: placement.changed,
  }), [comparePassageFallback, placement.changed]);
  const ordered = useCallback((list: CommentThread[]) => {
    const roots = typeof document !== 'undefined' ? activeCommentPageRoots(document) : [];
    return orderThreadsByPageDom(list, roots, domOrderOptions);
  }, [domOrderOptions]);
  const threads = useCallback((wanted?: string | null) => {
    const target = wanted === undefined ? group : wanted;
    const base = controller.filter === 'anchor' ? controller.threadsOn(controller.anchorKey) : controller.threads;
    return ordered(base.filter(thread => inGroup(thread, target)));
  }, [controller.filter, controller.anchorKey, controller.threadsOn, controller.threads, group, inGroup, ordered]);
  const threadsOn = useCallback((key: string) => ordered(controller.threads.filter(thread =>
    passages.get(thread.root.recordKey)?.field === key)), [controller.threads, passages, ordered]);
  const openCount = useCallback((wanted?: string | null) =>
    threads(wanted).filter(thread => thread.root.status === 'Open').length, [threads]);

  // A new comment on a selection, saved with its passage.
  // A comment being written on a passage outlives the pane, like a new comment's pin: the passage comes back while its
  // box kept text (`commentDrafts`).
  const draftKey = commentDraftKey(controller.draftScope, 'passage')!;
  const restoredPassage = (key: string | null): PassageAnchor | null => {
    const stored = readCommentDraft(key);
    return hasDraftContent(stored) && stored?.place ? stored.place as PassageAnchor : null;
  };
  // A newer version of the view taking this one's place gets the passage being commented (`handover`).
  const viewToken = useCommentViewToken();
  const handoverId = `passage\u0000${controller.draftScope}`;
  const handed = useRef(inheritedCommentState<{ draft: PassageAnchor | null }>(viewToken, handoverId)).current;
  const [draft, setDraft] = useState<PassageAnchor | null>(() => (handed ? handed.draft : restoredPassage(draftKey)));
  useCommentHandover<{ draft: PassageAnchor | null }>(viewToken, handoverId, () => ({ draft }), state => setDraft(state.draft));
  const passageKeyRef = useRef(draftKey);
  // A controller that never held a passage writes none (a view prepared out of sight, see `useComments`).
  const passageHeld = useRef(false);
  useEffect(() => {
    if (passageKeyRef.current !== draftKey) {
      // Another page (record A to B while mounted): its own passage comes back, if one was left there, and A's passage
      // is never saved under B's key.
      passageKeyRef.current = draftKey;
      passageHeld.current = false;
      setDraft(restoredPassage(draftKey));
      return;
    }
    if (!draft && !passageHeld.current) return;
    passageHeld.current = Boolean(draft);
    writeCommentDraft(draftKey, { place: draft ?? undefined });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, draft]);
  const [sending, setSending] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => setWriting(Boolean(draft)), [draft]);
  const { setThreadKey, canWrite, cancelMode, cancelPin, draftPin, sendAt, startAnchor: startPageAnchor } = controller;
  const { clearPick, giveNew } = controller.routing;

  const startDraft = useCallback((passage: PassageAnchor) => {
    setFailed(false);
    cancelMode();
    cancelPin();
    setDraft(passage);
    setThreadKey(null);
    latest.current.onDraft?.(passage);
  }, [setThreadKey, cancelMode, cancelPin]);
  // A comment on the whole page started (the New comment menu): it replaces a comment on a selection.
  useEffect(() => { if (draftPin) setDraft(null); }, [draftPin]);
  // Cancelling forgets the conversation picked for it too: the next comment goes to the best match again.
  const cancelDraft = useCallback(() => { setDraft(null); setFailed(false); clearPick(); forgetCommentDraft(draftKey); },
    [clearPick, draftKey]);

  const startAnchor = useCallback((anchor: SpaceCommentAnchor) => {
    if (anchor?.mode === 'text' && anchor.field && fieldIndex.has(anchor.field) && anchor.quote?.trim()) {
      startDraft({ field: anchor.field, quote: anchor.quote, prefix: anchor.prefix ?? '', suffix: anchor.suffix ?? '' });
      return true;
    }
    return startPageAnchor(anchor);
  }, [fieldIndex, startDraft, startPageAnchor]);

  const owner = useRef({}).current;
  const send = useCallback(async (body: string, files: readonly CommentFile[] = [], uploads: readonly File[] = []) => {
    const text = body.trim();
    const attached = controller.attach === 'on' ? files : [];
    const pending = controller.attach === 'on' ? uploads : [];
    if (!draft || (!text && !attached.length && !pending.length)) return false;
    // Nothing is sent until the signed-in viewer is known.
    if (!canWrite) { console.warn('[comments] the viewer is not known yet: nothing was sent'); return false; }
    setSending(count => count + 1);
    setFailed(false);
    try {
      const sent = sendAt({ anchorKey: null, x: null, y: null, w: null, h: null,
        text: { quote: draft.quote, prefix: draft.prefix, suffix: draft.suffix, field: draft.field } }, text, attached,
      { box: draftKey, uploads: pending, place: draft, owner });
      setDraft(current => current === draft ? null : current);
      return Boolean(await sent);
    } finally {
      setSending(count => count - 1);
    }
  }, [draft, draftKey, canWrite, sendAt, controller.attach, owner]);

  // One that could not be saved comes back once no other new comment is being placed or written.
  useEffect(() => registerCommentOwner(owner, draftKey), [owner, draftKey]);
  const [returned, setReturned] = useState(0);
  useEffect(() => listenCommentDraft(draftKey, () => setReturned(count => count + 1)), [draftKey]);
  const busy = Boolean(draft || draftPin || controller.commentMode);
  useEffect(() => {
    // One on the page came back in this same moment: this one waits for it.
    if (busy || readCommentDraft(commentDraftKey(controller.draftScope, 'new'))?.place) return;
    const back = takeReturnedSend(draftKey, owner);
    if (!back) return;
    if (back.to) giveNew?.(back.to as CommentNewTo);
    setFailed(true);
    setDraft(back.place as PassageAnchor);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, draftKey, returned]);

  const { selectThread, revealThread } = controller;
  const open = useCallback((thread: CommentThread, from: PassageOpenedFrom) => {
    openedFrom.current = from;
    if (from === 'passage' || from === 'link') revealThread(thread); else selectThread(thread);
  }, [selectThread, revealThread]);
  const openKey = useCallback((rootKey: string, from: PassageOpenedFrom) => {
    const thread = controller.threads.find(item => item.root.recordKey === rootKey);
    if (thread) open(thread, from);
  }, [controller.threads, open]);

  // A link to one comment: open its thread once it is read.
  const focused = useRef<string | null>(null);
  useEffect(() => {
    // A link the host took away is forgotten, so a later link to the same comment opens it again.
    if (!focusKey) { focused.current = null; return; }
    if (focused.current === focusKey) return;
    const thread = controller.threads.find(item => item.root.recordKey === focusKey
      || item.replies.some(reply => reply.recordKey === focusKey));
    if (!thread) return;
    focused.current = focusKey;
    open(thread, 'link');
  }, [focusKey, controller.threads, open]);

  const result: PassageCommentController = {
    controller, fields, field, passageOf: (rootKey: string) => passages.get(rootKey), group, threads, threadsOn, openCount,
    isChanged: (rootKey: string) => placement.changed.has(rootKey),
    draft, draftPin, startDraft, startAnchor, cancelDraft, send, sending: sending > 0, failed, flash, open, openKey, reportFound,
    revealRequest: controller.revealRequest,
  };
  passageDomOptionsMap.set(result, domOrderOptions);
  return result;
}
