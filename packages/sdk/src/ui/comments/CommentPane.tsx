/**
 * The comment pane and its pieces, rendered from a `useComments` controller:
 *
 * - `CommentPane`: the comments of the view in the host Comments panel beside the chat (one header row with New comment,
 *   the filter and the "..." menu holding Copy changes, the new comment box with its To chip, the thread cards and the
 *   Undo toast). It draws nothing inside the Space, and nothing at all while the host shows no
 *   comments (`hostComments`). Threads come flat, newest first; on the Space home (no scope) they group by page. Pass
 *   `order` and `groupBy` to list them your way.
 * - `CommentPins`: the numbered pins and zones on the anchor element. Put it inside the element the comments sit on (a
 *   slide, a section) and give that element `position: relative`. With `controller.commenting` on it covers the element:
 *   a click drops a pin, a press and drag marks a zone (when the table has zone columns). The pane's "Comment on this
 *   item" starts a comment on the whole anchor, with no pin.
 * - `CommentToolBar`: the comment tool bar on the page, one button per mode, toggled with C (SPC-118).
 * - `CommentThreadCard`, `NewCommentBox` and `CommentAvatar`: the pane's own pieces, also drawn by the passage pane.
 *
 * A card archives (E) and unarchives (Shift+E) with an Undo toast (Z), edits your own comments in place and deletes at
 * once with Undo, as the viewer's rights allow. It starts with where it sits (the quoted words, or "Whole page", a point,
 * the items, a moment), with Done and "..." at its top right. Each comment names who wrote it on two lines beside the
 * avatar; an agent's avatar carries its app's logo, and its name opens a card with what it ran on. A band name reads
 * "Fred And The Machine" (`agentDisplayName`). Where a reply goes is said once, by the reply box.
 *
 * Files: with an Attachments files column and a host that uploads (`runtime.spaceFiles`), a new comment and a reply take
 * pictures and files: paste, drop on the box or the paperclip (`commentFiles`). Otherwise the boxes take text only.
 *
 * Keyboard: Enter sends a reply or a new comment and Shift+Enter adds a line (on an iPhone or iPad the return key adds
 * a line too, and Send or Cmd+Enter sends); Escape in an empty new comment drops it
 * (with text, the first Escape leaves the field); Escape leaves a comment mode; a thread card selects with Enter; with
 * focus in the pane, E archives the focused thread and Shift+E unarchives it.
 */

import React, {
  useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent, type ReactNode,
} from 'react';
import type { KeySpec, Words } from '../../words';
import { ActionToast } from '../actions/ActionToast';
import { Badge, Button, EmptyState } from '../blocks';
import { Markdown } from '../../components/Markdown';
import { AttachmentGallery, ImageViewer } from '../gallery';
import { ESCAPE_PRIORITY, isAppleTouchDevice, type KeyboardEngineCore } from '../engine/core';
import { useEngineCore, useEscapeLayer, useShortcutOwner } from '../engine/hooks';
import { Icon } from '../icons';
import { Keycap } from '../keycap/Keycap';
import { Menu, Tooltip } from '../overlay';
import { fixedOrigin } from '../overlay/floating';
import { LAYER_ROOT_ATTRIBUTE, findLayerRoot, usePinnedLayerRoot } from '../overlay/layerRoot';
import { cx, useIsoLayoutEffect } from '../util';
import {
  CommentAgentNameTrigger, CommentHarnessLogo, commentAgentDimensions, harnessDistinctFrom, resolveCommentHarness,
  type CommentAgentDimensions, type CommentHarness,
} from './agentRuntime';
import {
  COMMENT_CHECK_ANSWERS, agentDisplayName, clipCommentAnswer, commentAttachmentFor, commentBodyParts, commentRelativeTime, commentReplyRuns, formatCommentTime,
  safeCommentUrl,
  commentAnchorsOf, isCommentZone, scrollCommentIntoView, type CommentAnchor, type CommentAttachment, type CommentRecord, type CommentThread,
} from './commentModel';
import { commentDraftKey, readHostDraftFiles, useCommentDraftText, useCommentReturns, writeHostDraftFiles } from './commentDrafts';
import { useRevealOnOpen } from './scrollReveal';
import { usePassageChanged } from './textHighlights';
import { deepActiveElement, useSwipeDownToDismiss } from '../../interactions/swipeDownToDismiss';
import { useTextBoxTwoState } from '../../interactions/textBoxTwoState';
import { CommentAttachButton, CommentDropVeil, CommentFileChips, useCommentFiles, type CommentFilesState } from './commentFiles';
import { createPortal } from 'react-dom';
import { markHostPane, useHostCommentSource, useHostComments } from './hostComments';
import { useHostComposer, type HostComposerTo } from './hostPanel';
import { useHandedPaneKey } from './handover';
import { usePaneOutlet } from './paneOutlet';
import { answerHeld, holdCommentAnswer, undoHeldAnswer, useHeldAnswer } from './heldAnswers';
import { archiveThenNext, holdReviewRunKeys, notifyReviewRunAction, reviewRunHost, selectedCardTakesKeys, useNextCardComesIntoPlace, useReviewRunPane } from './reviewRun';
import {
  advanceCommentCard, COMMENT_MODE_ICON, COMMENT_MODE_WORD, commentHarnessName, commentMentionName, commentOutsideClaim, commentOutsideName, commentOutsideUnread,
  commentThreadName, CommentListLoading, CommentListMore, CommentModeHint, CommentPaneKeys, CommentThreadList, CommentPaneBar, CommentToChip, CommentForPeopleNote,
  commentIdleHint, commentItemNames, useAtThreadPicker, usePaneFocusKeeper, useThreadScroller,
  type CommentListOptions,
} from './paneParts';
import { elsewhere, NO_THREAD, outsideClaim } from './useCommentRouting';
import { isCommentUiTarget, isOnElementScrollbar, isSurfaceOverlayChild, measureCommentSurface, useCommentPageRoot, useHasExplicitPagePins } from './pageRoot';
import { touchScreen, type CommentController, type CommentFile } from './useComments';
import { UsageLimitReplyNote, UsageLimitStrip, usageLimitHeldReply } from './usageLimit';
import type { UsageLimitAction } from './usageLimitTypes';
import { usePhoneWidth } from '../layout/phoneWidth';

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

export interface CommentAvatarProps {
  author: string;
  /** The person using the Space: their avatar is filled, everyone else's is quiet. */
  me?: string;
  className?: string;
}

/**
 * "From {name}", a link to the agent's thread for the person whose agent it is: the source of a comment an agent wrote,
 * for a Space that lays its cards out itself. The pane's cards no longer show it: the thread that owns a comment thread
 * is named once at its top, and each signature names only who wrote.
 */
export function CommentAgentSource({ controller, comment }: { controller: CommentController; comment: CommentRecord }) {
  const agent = comment.agent;
  if (!agent) return null;
  const name = agentDisplayName(agent.name);
  const label = controller.say('fromAgent', { name });
  const content = <><Icon name="arrows-left-right" /><span className="nui-comment-agent-name">{label}</span></>;
  const open = controller.openThread;
  if (!agent.threadId || !open) return <span className="nui-comment-agent">{content}</span>;
  const threadId = agent.threadId;
  return (
    <button type="button" className="nui-comment-agent" data-agent-thread={threadId}
      aria-label={controller.say('openAgentThread', { name })}
      onClick={event => { event.stopPropagation(); open(threadId); }}>
      {content}
    </button>
  );
}

/** The author's initial. Decorative: the author's name is always written next to it. */
export function CommentAvatar({ author, me, className }: CommentAvatarProps) {
  return (
    <span aria-hidden="true" className={cx('nui-comment-avatar', className)} data-me={author === me ? '' : undefined}>
      {(agentDisplayName(author).trim().slice(0, 1) || '?').toUpperCase()}
    </span>
  );
}

/** An icon button: `label` is its short tooltip, `name` (default the label) what a screen reader says. */
function IconAction({ label, name, icon, onClick, disabled }: {
  label: string; name?: string; icon: string; onClick: () => void; disabled?: boolean;
}) {
  return (
    <Tooltip label={label}>
      <Button variant="ghost" size="sm" className="nui-comment-icon-btn" aria-label={name || label} disabled={disabled}
        onClick={onClick} icon={<Icon name={icon} />} />
    </Tooltip>
  );
}

/** The start of a comment's text for a button's name: about 40 characters, cut at a word. */
export function commentExcerpt(comment: Pick<CommentRecord, 'body' | 'attachments'>): string {
  const text = comment.body.replace(/\s+/g, ' ').trim() || comment.attachments[0]?.label || '';
  if (text.length <= 40) return text;
  const cut = text.slice(0, 40);
  const space = cut.lastIndexOf(' ');
  return `${(space >= 20 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?]+$/, '')}...`;
}

/** A button's accessible name naming the comment it acts on, or the short label for a comment with no text. */
function namedAction(controller: CommentController, key: Parameters<CommentController['say']>[0], short: string,
  comment: CommentRecord, vars: Readonly<Record<string, string>> = {}): string {
  const excerpt = commentExcerpt(comment);
  return excerpt ? controller.say(key, { ...vars, excerpt }) : short;
}

function answerLabel(controller: CommentController, answer: string): string {
  if (answer === COMMENT_CHECK_ANSWERS[0]) return controller.say('looksGood');
  if (answer === COMMENT_CHECK_ANSWERS[1]) return controller.say('undo');
  return answer;
}

function stop(event: { stopPropagation(): void }) { event.stopPropagation(); }
/**
 * Keeps a key inside the part it was pressed in (the card's header buttons, a question's options), except 1 to 9, which
 * go on to the card: a selected card's question takes them wherever the focus is in it (SPC-2218).
 */
function stopButNumbers(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; stopPropagation(): void }) {
  if (/^[1-9]$/.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) return;
  event.stopPropagation();
}

/**
 * Enter sends a comment; Shift+Enter, and Enter while composing an accented letter, add to the text. On an iPhone or
 * iPad the return key adds a line, and Send or Cmd+Enter sends.
 */
export function sendsOnEnter(event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean {
  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return false;
  return event.metaKey || event.ctrlKey || !isAppleTouchDevice();
}

/** The answers an ask offers: the author's Options, or Looks good and Undo for a check without its own. */
function askChoices(root: CommentRecord): string[] {
  if (root.needs === 'check') return root.options.length ? root.options : [...COMMENT_CHECK_ANSWERS];
  return root.needs === 'choice' ? root.options : [];
}

/** True when the ask's options are named like its pictures: they are answered from under each picture. */
function pictureAskOf(comment: CommentRecord): boolean {
  const choices = askChoices(comment);
  return choices.some(option => commentAttachmentFor(option, comment.attachments));
}

/** A link in a comment's text: it opens in a new tab, and a bare address is named by its host and path. */
function CommentLink({ href, children, node: _node, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) {
  const safe = typeof href === 'string' ? safeCommentUrl(href) : null;
  if (!safe) return <>{children}</>;
  const text = typeof children === 'string' ? children : Array.isArray(children) && children.length === 1 && typeof children[0] === 'string' ? children[0] : null;
  const bare = text !== null && (text === href || text === safe);
  const part = bare ? commentBodyParts(safe).find((item): item is { href: string; label: string } => 'href' in item) : undefined;
  return (
    <a {...rest} className="nui-comment-link" href={safe} target="_blank" rel="noopener noreferrer" title={safe} onClick={stop}>
      {part ? part.label : children}
    </a>
  );
}

const COMMENT_MARKDOWN_COMPONENTS = { a: CommentLink };

/**
 * A comment's text, in the Markdown a conversation's messages use (bold, lists, code, links), each line break kept as
 * it was typed. Links open in a new tab, a bare address named by its host and path. Blank lines before and after the
 * text are left out (an agent's text often starts with one), so it starts right under its name line.
 */
function CommentBody({ body, say, folded, open: shownOpen, onToggle }: {
  body: string; say: CommentController['say'];
  /** The question's options under a comment that others came after: they fold into Show more with the text (SPC-2254). */
  folded?: React.ReactNode;
  /** Whether Show more is open, when the card keeps it (a folded question's keys follow it); else the text keeps it. */
  open?: boolean;
  onToggle?: () => void;
}) {
  const text = body.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
  // Taller than about six lines, the text is cropped (`[data-cropped]` in toolkit.css) so one comment never fills the
  // panel; "Show more" opens it in place and "Show less" folds it back. Whether it is taller is measured, again when
  // the card's width changes; an open text stays long until it is folded.
  const clip = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [ownOpen, setOwnOpen] = useState(false);
  const open = shownOpen ?? ownOpen;
  const toggle = onToggle ?? (() => setOwnOpen(value => !value));
  useIsoLayoutEffect(() => {
    const box = clip.current;
    if (!box || open) return undefined;
    const measure = () => setLong(box.scrollHeight > box.clientHeight + 1);
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [text, open]);
  if (!text && !folded) return null;
  const more = long || Boolean(folded);
  // On a touch screen a tap on the words opens a cropped text in place and folds an open one back, like Show more; it
  // never selects the card, so the panel and the page stay where they are (Flo, 2026-12-08: "I want to click on the
  // text to expand and instead it navigates"). The comment's place on the page is its own control (the quote above).
  // A link in the text keeps its own tap, and a press that selected words leaves the text as it is. A computer's click
  // still selects the card, which shows its words on the page.
  const onTextTap = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!touchScreen()) return;
    event.stopPropagation();
    if ((event.target as Element | null)?.closest?.('a, button, [role="button"]')) return;
    const picked = event.currentTarget.ownerDocument.defaultView?.getSelection?.();
    if (picked && !picked.isCollapsed && picked.toString().trim()) return;
    if (more) toggle();
  };
  // The press that starts that tap would focus the card first, and a card takes the selection with the focus
  // (`onCardFocus`): on a touch screen the words keep the press to themselves.
  const onTextPress = (event: React.MouseEvent<HTMLDivElement>) => {
    if (touchScreen() && !(event.target as Element | null)?.closest?.('a, button, [role="button"]')) event.preventDefault();
  };
  return (
    <>
      {text ? (
        <div ref={clip} className="nui-comment-body-clip" data-cropped={open ? undefined : ''} data-long={long ? '' : undefined}
          data-opens={more ? '' : undefined} onMouseDown={onTextPress} onClick={onTextTap}>
          <Markdown value={text} keepLineBreaks className="nui-comment-body" components={COMMENT_MARKDOWN_COMPONENTS} />
        </div>
      ) : null}
      {more ? (
        <button type="button" className="nui-comment-more" data-part="show-more" aria-expanded={open}
          onClick={event => { event.stopPropagation(); toggle(); }}>
          {say(open ? 'showLess' : 'showMore')}
        </button>
      ) : null}
      {folded && open ? folded : null}
    </>
  );
}

/**
 * The pictures and files shown with a comment. A picture opens in the image viewer, with every picture of the comment.
 * While an ask waits, an option named like a picture is answered from under it and from the viewer's bar.
 */
function CommentAttachments({ controller, comment, choices = [], held = null, onAnswer }: {
  controller: CommentController; comment: CommentRecord; choices?: readonly string[]; held?: string | null; onAnswer?: (answer: string) => void;
}) {
  const [viewing, setViewing] = useState<number | null>(null);
  const images = comment.attachments.filter(item => item.image);
  const files = comment.attachments.filter(item => !item.image);
  if (!images.length && !files.length) return null;
  const busy = controller.busy.has(comment.recordKey) || held != null;
  const optionOf = (item: CommentAttachment | undefined) =>
    item ? choices.find(option => commentAttachmentFor(option, [item]) === item) : undefined;
  return (
    <div className="nui-comment-attachments" role="group" aria-label={controller.say('attachments')} onClick={stop} onKeyDown={stop}>
      {images.length ? (
        <div className="nui-comment-pictures" data-count={Math.min(images.length, 2)}>
          {images.map((item, index) => {
            const option = optionOf(item);
            const chosen = option != null && (comment.answer === option || held === option);
            return (
              <figure key={item.url} className="nui-comment-figure" data-chosen={chosen ? '' : undefined}>
                <button type="button" className="nui-comment-thumb" aria-label={controller.say('enlarge', { name: item.label })}
                  onClick={event => {
                    const active = deepActiveElement(event.currentTarget.ownerDocument);
                    if (active && typingIn(active) && typeof (active as HTMLElement).blur === 'function') {
                      (active as HTMLElement).blur();
                    }
                    setViewing(index);
                  }}>
                  <img src={item.url} alt={item.label} loading="lazy" onError={controller.refreshFiles} />
                </button>
                {option != null && onAnswer ? (
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => onAnswer(option)}>
                    {answerLabel(controller, option)}
                  </Button>
                ) : (
                  <figcaption className="nui-comment-caption">
                    {chosen ? <Icon name="check" /> : null}<span>{item.label}</span>
                  </figcaption>
                )}
              </figure>
            );
          })}
        </div>
      ) : null}
      {files.length ? (
        <AttachmentGallery items={files.map(item => ({ url: item.url, name: item.name }))} />
      ) : null}
      {viewing != null ? (
        <ImageViewer images={images.map(item => ({ src: item.url, alt: item.label }))} initialIndex={viewing}
          onClose={() => setViewing(null)}
          actions={(_image, index) => {
            const option = optionOf(images[index]);
            return option != null && onAnswer ? (
              <button type="button" className="nui-viewer-btn nui-viewer-answer" disabled={busy}
                onClick={() => { onAnswer(option); setViewing(null); }}>
                <Icon name="check" /><span>{answerLabel(controller, option)}</span>
              </button>
            ) : null;
          }} />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Thread card
// ---------------------------------------------------------------------------

export interface CommentThreadCardProps {
  controller: CommentController;
  thread: CommentThread;
  /** Name the anchor where the card says where it sits (when the pane lists every anchor). */
  showAnchor?: boolean;
  /** The words a passage pane quotes for this thread (default: the comment's own passage), and whether they are gone. */
  passageQuote?: string | null;
  passageGone?: boolean;
  /** Where the thread sits when it quotes no words (default: its point, its moment, its items or "Whole page"). */
  placeLabel?: string | null;
  /** A press on the card. Default: `controller.selectThread(thread)`. */
  onSelect?(thread: CommentThread): void;
}

const composeOf = (holder: HTMLElement) => holder.querySelector<HTMLElement>('.nui-comment-compose');

/** Where a selected card's question keys never reach: a menu, a dialog, a list being picked from, the reply box. */
const KEYS_KEPT_BY = '[role="menu"], [role="dialog"], dialog, [role="listbox"], .nui-comment-reply-box, .nui-comment-edit';
/** The focus is where text is typed. */
function typingIn(target: Element): boolean {
  return Boolean(target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
    || (target as HTMLElement).isContentEditable === true;
}

/**
 * The frame of one of the pane's own one-line fields: a reply where the host draws no comment box, and the answer to
 * a question. On a phone it has the two states of a text box, as the host's boxes (`textBoxTwoState.ts`; drawn in
 * toolkit.css from `data-composer-state`): one line at rest when empty, open while it holds a draft; with the focus the text
 * on top at the full width and the buttons on a line of their own. A computer keeps its one line.
 */
function OwnTextBox({ hasDraft, children, ...rest }: {
  hasDraft: boolean;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, 'children'>) {
  const box = useTextBoxTwoState<HTMLDivElement>({ enabled: true, phoneOnly: true, hasDraft, looksAgain: true, surfaceOf: composeOf });
  // Folded, the one line is the draft's first: the field goes back to its top.
  const { state } = box;
  useEffect(() => {
    if (state !== 'rest') return;
    const field = box.bind.ref.current?.querySelector('textarea');
    if (field) field.scrollTop = 0;
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div {...rest} data-swipe-dismiss="" {...box.bind}>{children}</div>;
}

/** Your own comment's text, edited in place: Enter saves, Shift+Enter adds a line, Escape cancels. */
function CommentEditBox({ controller, comment, onDone }: {
  controller: CommentController; comment: CommentRecord; onDone: () => void;
}) {
  const [text, setText] = useState(comment.body);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const field = ref.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);
  const save = async () => {
    if (saving) return;
    setSaving(true);
    const ok = await controller.actions.edit(comment, text);
    setSaving(false);
    if (ok) onDone();
  };
  const label = controller.say('editComment');
  return (
    <div className="nui-comment-edit" data-swipe-dismiss="" role="group" aria-label={label} onClick={stop}>
      <textarea ref={ref} className="nui-comment-input" value={text} rows={2} aria-label={label}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          event.stopPropagation();
          if (sendsOnEnter(event)) { event.preventDefault(); void save(); }
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); onDone(); }
        }} />
      <div className="nui-comment-edit-actions">
        <Button size="sm" variant="ghost" onClick={onDone}>{controller.words.cancel}</Button>
        <Button size="sm" variant="primary" disabled={saving || (!text.trim() && !comment.attachments.length)}
          onClick={() => void save()}>{controller.words.save}</Button>
      </div>
    </div>
  );
}

/**
 * Whether other comments came after this question's in its thread: its options then fold into Show more (SPC-2254;
 * Flo, 2026-12-04: "collapse the button into the show more when comments come after a comment with buttons").
 */
export function commentAskFollowed(thread: CommentThread, comment: CommentRecord): boolean {
  const all = [thread.root, ...thread.replies];
  const at = all.findIndex(item => item.recordKey === comment.recordKey);
  return at !== -1 && all.slice(at + 1).some(item => item.status !== 'Deleted');
}

/**
 * The options of the first question of a thread still waiting for a pick, for the card's Enter and 1 to 9 keys. A
 * question others came after keeps its options folded, so it takes no key until its Show more is open (`opened`).
 */
export function commentWaitingChoices(thread: CommentThread, opened?: ReadonlySet<string>): { comment: CommentRecord; options: string[]; recommended: string | null } | null {
  for (const comment of [thread.root, ...thread.replies]) {
    if (comment.status === 'Deleted' || comment.answer || (comment.needs !== 'choice' && comment.needs !== 'check')) continue;
    if (commentAskFollowed(thread, comment) && !opened?.has(comment.recordKey)) continue;
    const options = askChoices(comment).filter(option => !commentAttachmentFor(option, comment.attachments));
    if (options.length) {
      return { comment, options, recommended: comment.recommended && options.includes(comment.recommended) ? comment.recommended : null };
    }
  }
  return null;
}

/**
 * An agent's question on a comment (Needs check, choice or input), the first comment or a reply: the answer once sent,
 * else the way to answer. The comment right above says who asks, so the question adds no line of its own.
 *
 * A check or a choice reads like a question in a conversation: one row per option, each with its number, a short line
 * under it when the asker gave one (`optionDetails`) and the Recommended tag on the asker's pick (`recommended`), then
 * Other, which opens the reply box for the person's own words: the reply sent from it answers the question (`answer_to`).
 * An input ask has no field of its own: the card's reply box
 * answers it (`actions.reply` names the latest open input ask), and the reply fills that comment's Answer.
 */
function CommentAsk({ controller, thread, comment, onOther, enter, mark }: {
  controller: CommentController; thread: CommentThread; comment: CommentRecord;
  /** Other: the reply box takes the caret. */
  onOther(): void;
  /** The card is selected and this is its waiting question: Enter picks the recommended option. */
  enter: boolean;
  /** Shown after the sent answer (the read mark of a thread an agent outside Notis holds). */
  mark?: React.ReactNode;
}) {
  const { actions } = controller;
  const held = useHeldAnswer(comment.recordKey);
  const askRef = useRef<HTMLDivElement>(null);
  const latest = useRef(comment);
  latest.current = comment;
  // An answer given meanwhile elsewhere (another pane, another device) wins: drop the held pick and its Undo toast.
  useEffect(() => {
    if (comment.answer && held != null) undoHeldAnswer(comment.recordKey);
  }, [comment.answer, comment.recordKey, held]);
  // Every choice/check pick (mobile and desktop) holds 5 seconds with the shared Undo notification before sending
  // (SPC-2910); in a review run the late answer moves on only while its card is still selected.
  const pick = (choice: string) => {
    const wasWaiting = controller.waits(thread);
    const didHold = holdCommentAnswer({
      controller,
      comment,
      choice,
      latestAnswer: () => latest.current.answer,
      send: picked => {
        const saved = actions.answer(comment, picked);
        notifyReviewRunAction({ kind: 'answered', key: thread.root.recordKey, saved, wasWaiting, late: true });
      },
    });
    // mousedown on the option kept any focused reply/chat field from blurring and shifting the card before click;
    // once the choice is held, close that field's keyboard so the held option and Undo notification stay visible.
    const doc = askRef.current?.ownerDocument;
    if (didHold && doc) {
      const active = deepActiveElement(doc);
      if (active && typingIn(active) && typeof (active as HTMLElement).blur === 'function') {
        (active as HTMLElement).blur();
      }
    }
  };
  if (comment.needs === 'none') return null;
  const busy = controller.busy.has(comment.recordKey) || held != null;
  const needsLabel = comment.needs === 'check' ? controller.say('needCheck')
    : comment.needs === 'choice' ? controller.say('needChoice') : controller.say('needInput');
  const choices = askChoices(comment);
  const waiting = comment.needs !== 'input' && !comment.answer;
  // An input ask's answer, or a check's or a choice's written after Other, is the person's reply under it (SPC-113 wakes
  // the agent from it): the ask says it was answered and shows the text only when no reply in the thread carries it.
  const answeredBelow = Boolean(comment.answer) && thread.replies.some(reply =>
    reply.status !== 'Deleted' && !reply.agent && (reply.answerTo ? reply.answerTo === comment.recordKey
      : comment.needs === 'input' && clipCommentAnswer(reply.body.trim()) === comment.answer.trim()));
  // Options named like a picture are answered from under it, inside the ask; the rows below keep the others.
  const rowChoices = choices.filter(option => !commentAttachmentFor(option, comment.attachments));
  const pictureAsk = rowChoices.length < choices.length;
  return (
    <div ref={askRef} className="nui-comment-ask" data-ask={comment.recordKey} data-needs={comment.needs} onClick={stop} onKeyDown={stopButNumbers}>
      {pictureAsk ? (
        <CommentAttachments controller={controller} comment={comment} choices={choices} held={held}
          onAnswer={waiting ? pick : undefined} />
      ) : null}
      {comment.answer ? (
        <p className="nui-comment-answer">
          <Icon name="check" />
          <span>{answeredBelow ? controller.say('answeredInput')
            : controller.say('sent', { answer: answerLabel(controller, comment.answer).replace(/[\s.,;:!?…]+$/, '') })}</span>
          {mark ?? null}
        </p>
      ) : rowChoices.length ? (
        <div className="nui-comment-options" role="group" aria-label={needsLabel}>
          {rowChoices.map((choice, index) => {
            const recommended = comment.recommended === choice;
            const detail = comment.optionDetails?.[choice] ?? '';
            return (
              <button key={choice} type="button" className="nui-comment-option" disabled={busy || !controller.canWrite}
                data-option={choice} data-recommended={recommended ? '' : undefined} data-detail={detail || recommended ? '' : undefined}
                data-chosen={held === choice ? '' : undefined} aria-pressed={held != null ? held === choice : undefined}
                aria-keyshortcuts={recommended && enter ? 'Enter' : undefined}
                onClick={() => pick(choice)}>
                <span className="nui-comment-option-key" aria-hidden="true">{index + 1}</span>
                <span className="nui-comment-option-text">
                  <span className="nui-comment-option-head">
                    <span className="nui-comment-option-label">{answerLabel(controller, choice)}</span>
                    {recommended ? <span className="nui-comment-option-badge" data-part="recommended">{controller.say('recommended')}</span> : null}
                  </span>
                  {detail ? <span className="nui-comment-option-detail">{detail}</span> : null}
                </span>
                {recommended ? (
                  <span className="nui-comment-option-enter" aria-hidden="true" data-shown={enter ? '' : undefined}><Keycap keys="enter" /></span>
                ) : null}
              </button>
            );
          })}
          <button type="button" className="nui-comment-option" data-other="" data-detail="" disabled={busy || !controller.canWrite}
            onClick={onOther}>
            <span className="nui-comment-option-key" aria-hidden="true">{rowChoices.length + 1}</span>
            <span className="nui-comment-option-text">
              <span className="nui-comment-option-label">{controller.say('otherOption')}</span>
              <span className="nui-comment-option-detail">{controller.say('otherOptionHint')}</span>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

type BylineAuthor = Pick<CommentRecord, 'author' | 'agent' | 'createdAt' | 'editedAt'>
  & Partial<Pick<CommentRecord, 'createdBy' | 'createdByYou'>>;

/** The harness whose logo an agent's avatar carries: what it ran on, else the harness it declared. */
function agentHarnessOf(comment: BylineAuthor): CommentHarness | null {
  const agent = comment.agent;
  if (!agent) return null;
  return resolveCommentHarness(agent.runtime?.provider) ?? resolveCommentHarness(agent.harness) ?? null;
}

/**
 * A comment's avatar. An agent's carries the harness mark on its bottom right corner only when that harness is not
 * the agent itself (Codex under OpenClaw, Cursor under Acme Ops): never Notis on Notis, never Claude on Claude.
 */
function CommentEntryAvatar({ comment, me, dims, card = false }: {
  comment: BylineAuthor; me: string;
  /** The agent's attribution (commentAgentDimensions): its corner mark and whether it is a Notis agent. */
  dims?: CommentAgentDimensions | null;
  /** At the head of the details card (28px), as the Manager's card shows it. */
  card?: boolean;
}) {
  const harness = agentHarnessOf(comment);
  const profile = comment.agent?.profile;
  const author = agentDisplayName(comment.author);
  const corner = dims ? dims.corner ?? null
    : harnessDistinctFrom(harness, [profile?.name, profile?.providerName, author]) ? harness : null;
  const badge = corner ? (
    <span className="nui-comment-avatar-badge" data-part="avatar-harness" data-harness={corner}>
      <CommentHarnessLogo harness={corner} className="" />
    </span>
  ) : null;
  const size = card ? 'card' : undefined;
  // A Notis agent's face is its engine's logo in the Manager's rounded frame (Notis, Claude, Codex), not an initial.
  const nativeMark = dims?.native && dims.harness ? dims.harness : null;
  if (nativeMark) return (
    <span className="nui-comment-avatar" aria-hidden="true" data-part="agent-native" data-harness={nativeMark} data-size={size}>
      <CommentHarnessLogo harness={nativeMark} className="nui-comment-native-logo" />
      {badge}
    </span>
  );
  if (profile) return (
    <span className="nui-comment-avatar" aria-hidden="true" data-part="agent-profile" data-harness={harness ?? undefined} data-size={size}>
      {profile.logo ? <img src={profile.logo} alt="" className="nui-comment-profile-logo" /> : profile.name.slice(0, 1).toUpperCase()}
      {badge}
    </span>
  );
  // Who a person is, said exactly: you (filled), a teammate, or a guest who wrote without signing in (a ring).
  const mine = !comment.agent
    ? comment.createdByYou === true || (comment.createdByYou == null && comment.author === me)
    : comment.author === me;
  return (
    <span aria-hidden="true" className="nui-comment-avatar" data-me={mine ? '' : undefined}
      data-part={comment.agent ? 'agent-initial' : undefined} data-guest={isGuestComment(comment) ? '' : undefined} data-harness={harness ?? undefined} data-size={size}>
      {(author.trim().slice(0, 1) || '?').toUpperCase()}
      {badge}
    </span>
  );
}

/** A person who wrote without signing in (a public viewer): no agent, not you, and no account behind it. */
function isGuestComment(comment: BylineAuthor): boolean {
  return !comment.agent && comment.createdByYou === false && !comment.createdBy;
}

/** The same one-line quiet credit on the Comments pane and on a waiting card, including the agent's details card. */
export function CommentByline({ comment, me = '', locale, now, say, threadName, meta, children }: {
  comment: BylineAuthor; me?: string; locale: string; now: number; say: CommentController['say'];
  threadName?: string | null; tapForDetails?: boolean; meta?: ReactNode; children?: ReactNode;
}) {
  const dims = comment.agent ? commentAgentDimensions(say, comment, threadName) : null;
  const time = commentRelativeTime(comment.createdAt, locale, now);
  const displayName = agentDisplayName(comment.author || comment.agent?.name || '');
  return (
    <div className="nui-comment-entry-head">
      <CommentEntryAvatar comment={comment} me={me} dims={dims} />
      <div className="nui-comment-who">
        {/* One quiet line, for agents and people alike: the bold name (an agent's opens its details card on hover,
            focus or tap), its thread or else where it ran outside Notis in grey, the time at the end. No pill: the harness rides
            the avatar's corner. The grey aside gives way first; the name and the time never do. */}
        <div className="nui-comment-name nui-comment-quiet" data-part="quiet-head">
          {comment.agent && dims ? (
            <CommentAgentNameTrigger say={say} comment={comment} dims={dims}
              avatar={<CommentEntryAvatar comment={comment} me={me} dims={dims} card />} />
          ) : (
            <span className="nui-comment-author" title={displayName}>{displayName}</span>
          )}
          {isGuestComment(comment) ? (
            <span className="nui-comment-quiet-aside" data-part="guest">{say('guestAuthor')}</span>
          ) : dims && (dims.thread || !dims.native) ? (
            // A Notis agent's place ("Notis Cloud") says nothing on a Notis page: its line shows only its thread.
            <span className="nui-comment-quiet-aside"
              data-part={dims.thread ? 'agent-thread-name' : 'agent-place'} title={dims.thread || dims.place}>
              {dims.thread || dims.place}
            </span>
          ) : null}
          <span className="nui-comment-head-time">
            {time ? <span className="nui-comment-meta">{time}</span> : null}
            {comment.editedAt ? <span className="nui-comment-edited">{say('edited')}</span> : null}
            {meta}
          </span>
        </div>
      </div>
      {children}
    </div>
  );
}

/**
 * The mark a sent bubble carries after its time in a conversation: one check once sent, two once the agent has read it.
 * On the person's latest word in a comment thread an agent outside Notis holds (SPC-536).
 */
function CommentReadMark({ read, label }: { read: boolean; label: string }) {
  return (
    <svg role="img" aria-label={label} className="nui-comment-read" data-part="read-mark" data-read={read ? '' : undefined}
      width={read ? 18 : 14} height="14" viewBox={read ? '0 0 18 14' : '0 0 14 14'} fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      {read ? <><path d="M1 7.5L4 10.5L9 4" /><path d="M6 7.5L9 10.5L14 4" /></> : <path d="M3 7.5L6 10.5L11 4" />}
    </svg>
  );
}

/**
 * Who holds a comment thread, as its reply box names it: the agent outside Notis that holds it ("Reply to Velvet Margin
 * Echo"), else the thread a reply goes to ("Reply to Launch spec", "Reply to a new Claude thread"), what runs it when
 * that thread has no title. Null while that is not known or names nothing (the box then reads "Reply").
 */
export function commentThreadHolder(controller: CommentController, thread: CommentThread): {
  who: string; outside: boolean; harness: string | null; to: string;
} | null {
  const { routing } = controller;
  const rootKey = thread.root.recordKey;
  if (!routing.links || rootKey.startsWith('draft-') || routing.lost?.(rootKey)) return null;
  if (routing.known && !routing.known(rootKey)) return null;
  // An agent outside Notis or a person picked with Change: the pill names them until the next reply carries its @.
  const mention = routing.pendingMention?.(rootKey);
  if (mention) {
    const who = commentMentionName(mention);
    return { who, outside: false, harness: null, to: controller.say('toWho', { who }) };
  }
  const target = routing.goesTo(rootKey);
  // A plain reply wakes an agent another person runs: no name rather than a thread it does not go to (SPC-467).
  if (elsewhere(target)) return null;
  if (target && outsideClaim(target)) {
    const who = commentOutsideName(target);
    return { who, outside: true, harness: target.harness ?? null, to: controller.say('toWho', { who }) };
  }
  const harness = target && !('newThread' in target) ? target.harness ?? null : null;
  // Sent to no thread (SPC-2395): the reply box is a plain "Reply" and its pill says "To no thread".
  if (harness === NO_THREAD) return { who: '', outside: false, harness: NO_THREAD, to: controller.say('toNobody') };
  // A Notis thread is one agent (single-layer 1:1): the box names the thread ("Reply to Launch spec", "Reply to a new
  // Claude thread"), and what runs it only when the thread has no title.
  const name = commentThreadName(controller, target);
  return { who: name.title || commentHarnessName(harness) || controller.say('notis'), outside: false, harness: harness ?? 'notis',
    to: name.to };
}

/** Where a thread sits when it quotes no words: its point, its moment, its items or its item, else "Whole page". */
function threadPlace(controller: CommentController, thread: CommentThread, showAnchor: boolean): string {
  const { root, anchor } = thread;
  const number = controller.numberOf(thread);
  const item = anchor ? commentItemNames(controller, [anchor]) : '';
  if (root.anchorIds.length > 1) {
    return commentItemNames(controller, commentAnchorsOf(root, controller.anchors), root.anchorIds.length);
  }
  if (root.x != null && number > 0) {
    return item && showAnchor ? controller.say('placePointOn', { n: number, item }) : controller.say('placePoint', { n: number });
  }
  if (root.time != null) {
    const at = controller.say('placeTime', { time: formatCommentTime(root.time) });
    return item && showAnchor ? `${at} · ${item}` : at;
  }
  // A comment on a whole item names the item; one on no item at all sits on the whole page.
  return item || controller.say('placeWholePage');
}

/** Per reply draft key: the question whose Other the person pressed, so the reply sent next answers it. */
const armedOther = new Map<string, string>();

/**
 * One comment thread as a card, the same in every comments list:
 *
 * - First, where it sits: the quoted words on one or two lines ("Passage changed" once they are gone from the page), or
 *   "Whole page", "Point 1 on <item>", the items, the moment.
 * - Done (a check; Unarchive on an archived thread) and "..." at the top right: Copy link, Change who it goes to, Edit
 *   and Delete. Quiet until the card is hovered, focused or selected; always shown on a touch screen.
 * - Each comment starts with two lines beside its avatar: the name, then the agent's thread and the time in a quieter
 *   line. Its words, pictures and question take the card's full width under that block. A reply keeps Copy link, Edit
 *   and Delete in one "..." of its own.
 * - No mark on a comment not read yet. The person's latest word in a thread an agent outside Notis holds carries the
 *   chat bubble's check after its time: one until that agent has read it, two after.
 * - Where a reply goes is said once, by the reply box ("Reply to The Paper Lanterns").
 *
 * While the card is selected and a question of it waits, Enter picks the recommended option and 1 to 9 an option by
 * its position (the number after the last option is Other).
 */
export function CommentThreadCard({ controller, thread, showAnchor = false, passageQuote, passageGone, placeLabel, onSelect }: CommentThreadCardProps) {
  const { root, replies } = thread;
  // A swipe down in the reply field puts the keyboard away (swipeDownToDismiss).
  useSwipeDownToDismiss();
  const { actions, locale, now, me } = controller;
  // The reply being written, and its files, are kept while the pane is away (`commentDrafts`): another Space, a page
  // over the view or another brief unmounts the card, and the reply comes back with it.
  const replyKey = commentDraftKey(controller.draftScope, `reply:${root.recordKey}`);
  // Where an Other the person pressed is kept (`armedOther`): with the draft's key, else the card's.
  const otherKey = replyKey ?? `reply:${root.recordKey}`;
  const [draft, setDraft] = useCommentDraftText(replyKey);
  const returned = useCommentReturns(replyKey);
  const [editing, setEditing] = useState<string | null>(null);
  const files = useCommentFiles(controller, replyKey);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const pointerTypeRef = useRef<string | null>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const resolved = root.status === 'Resolved';
  const selected = controller.threadKey === root.recordKey;
  const busy = controller.busy.has(root.recordKey);
  const isDraft = root.recordKey.startsWith('draft-');
  const goneHere = usePassageChanged(root.passage && !root.passage.field ? root.recordKey : null);
  const gone = passageGone ?? goneHere;
  const quoteText = passageQuote || root.passage?.quote || null;
  const place = quoteText ? '' : placeLabel || threadPlace(controller, thread, showAnchor);
  // NOT-504: the agent of this thread ran out of usage and waits for the reset (the host's marks say so).
  const snooze = !resolved && !isDraft ? controller.usageLimit?.snoozeOf(thread) ?? null : null;
  const usageAct = controller.usageLimit?.act ?? null;
  const usageRun = snooze && usageAct ? (action: UsageLimitAction, autoResume?: boolean) => usageAct(thread, action, autoResume) : null;

  // In a pane's own scroller the pane scrolls the selected card into view (useThreadScroller); a card a Space lays out
  // itself scrolls its nearest scrolling box.
  useEffect(() => {
    const card = cardRef.current;
    if (selected && card && !card.closest('[data-comment-scroll]')) scrollCommentIntoView(card);
  }, [selected]);

  const advanceAfterReply = (capturedCard: HTMLElement | null, capturedPane: HTMLElement | null, capturedIndex: number) => {
    const card = cardRef.current ?? capturedCard;
    const pane = (card?.isConnected ? card.closest('.nui-comment-pane') : null) as HTMLElement | null ?? capturedPane;
    const dispatchTarget = card?.isConnected ? card : pane;
    if (dispatchTarget) {
      const view = dispatchTarget.ownerDocument.defaultView;
      const EventCtor = view?.CustomEvent ?? CustomEvent;
      const event = new EventCtor('notis-comment-advance', {
        bubbles: true,
        composed: true,
        cancelable: true,
        detail: { key: root.recordKey, card },
      });
      if (!dispatchTarget.dispatchEvent(event)) return;
    }
    advanceCommentCard(controller, pane, { fromKey: root.recordKey, fallbackIndex: capturedIndex });
  };

  const canSend = (Boolean(draft.trim()) || files.ready.length > 0) && files.settled && controller.canWrite;
  // The reply shows in the thread and the box is free as it is sent, files or not: the next one can be written and sent
  // while this one is saved. One that fails comes back to the box (`commentDrafts`).
  const sendReply = (text: string, ready: readonly CommentFile[], uploads: readonly File[], options?: { advance?: boolean }) => {
    const capturedCard = cardRef.current;
    const capturedPane = capturedCard?.closest('.nui-comment-pane') as HTMLElement | null ?? null;
    const capturedIndex = capturedCard && capturedPane
      ? [...capturedPane.querySelectorAll<HTMLElement>('[data-thread]')].indexOf(capturedCard)
      : -1;
    const wasWaiting = controller.waits(thread);
    const previousOpened = openedAsks;
    setOpenedAsks(current => current.size ? new Set() : current);
    const answers = otherAnswers();
    armedOther.delete(otherKey);
    const saved = keepSecondEnterFromAnswering(
      actions.reply(thread, text.trim(), ready, answers, replyKey ? { box: replyKey, uploads } : undefined));
    const taken = notifyReviewRunAction({ kind: 'replied', key: root.recordKey, wasWaiting, advance: options?.advance, saved });
    if (options?.advance && !taken) advanceAfterReply(capturedCard, capturedPane, capturedIndex);
    void saved.then(ok => {
      if (ok) return;
      if (answers && !armedOther.has(otherKey)) armedOther.set(otherKey, answers.recordKey);
      if (previousOpened.size) setOpenedAsks(current => (current.size ? current : previousOpened));
    });
    return saved;
  };
  const send = (options?: { advance?: boolean }) => { if (canSend) void sendReply(draft, files.ready, [], options); };
  // Other on a question, and its number: the reply box takes the caret, whoever draws it.
  const [focusToken, setFocusToken] = useState(0);
  // A picked agent outside Notis's @ for a reply box the host draws (its text is the host's, SPC-1546).
  const openReply = () => { setFocusToken(value => value + 1); replyRef.current?.focus({ preventScroll: true }); };
  // Other on a question (its row or its number): the reply written next answers that question in the person's own
  // words (`answer_to`), so it stops waiting like a picked option does. The choice is kept with the reply's draft key, so
  // it comes back with the draft after the card leaves; it holds only while that question is the thread's newest open one.
  const openOther = (ask: CommentRecord) => { armedOther.set(otherKey, ask.recordKey); openReply(); };
  const otherAnswers = () => {
    const key = armedOther.get(otherKey);
    if (!key) return undefined;
    const items = [root, ...thread.replies];
    const at = items.findIndex(item => item.recordKey === key);
    const open = (item: CommentRecord) => item.needs !== 'none' && !item.answer && item.status !== 'Deleted';
    const ask = at >= 0 ? items[at] : undefined;
    if (ask && open(ask) && !items.slice(at + 1).some(open)) return ask;
    armedOther.delete(otherKey);
    return undefined;
  };
  // The review run's R key (and its number for Other, which names its question) asks the card for its reply box.
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return undefined;
    const onReply = (event: Event) => {
      // R opens a plain reply: it drops an Other picked earlier.
      const other = (event as CustomEvent<{ other?: string } | null>).detail?.other;
      if (other) armedOther.set(otherKey, other); else armedOther.delete(otherKey);
      openReply();
    };
    card.addEventListener('notis-comment-reply', onReply);
    return () => card.removeEventListener('notis-comment-reply', onReply);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const threadRef = useRef(thread);
  threadRef.current = thread;
  const answer = (comment: CommentRecord, choice: string) => {
    // One answer per question: every pick (click, tap, Enter, 1–9) holds 5 seconds with the Undo notification (SPC-2910).
    const wasWaiting = controller.waits(thread);
    holdCommentAnswer({
      controller,
      comment,
      choice,
      latestAnswer: () => {
        const live = threadRef.current;
        if (live.root.recordKey === comment.recordKey) return live.root.answer;
        return live.replies.find(reply => reply.recordKey === comment.recordKey)?.answer ?? '';
      },
      send: picked => {
        const saved = actions.answer(comment, picked);
        notifyReviewRunAction({ kind: 'answered', key: root.recordKey, saved, wasWaiting, late: true });
      },
    });
  };
  // Done: in a review run the run archives and moves on; else the card archives and the next one takes the selection.
  const done = () => {
    const wasWaiting = controller.waits(thread);
    if (!notifyReviewRunAction({ kind: 'done', key: root.recordKey, wasWaiting })) archiveThenNext(controller, root, cardRef.current);
  };

  const select = () => { if (onSelect) onSelect(thread); else controller.selectThread(thread); };
  const showsOnPage = Boolean(controller.showOnPage) && !isDraft;
  // A question waiting for a pick: while the card is selected, Enter picks the recommended option and 1 to 9 pick by
  // position (the number after the last option is Other, which opens the reply box), as on a question in a conversation.
  // They work whenever the card is selected (SPC-2218): with the focus on the card or on what it holds (Enter then only
  // off a button or a link, which keep their own), and, while no other shortcut (the review run's) took the key, with
  // the focus elsewhere in the Comments panel or nowhere, by the run's rules (`selectedCardTakesKeys`). Never from a
  // text field, the reply box, a menu or a dialog, and never a key held down.
  // The questions whose folded options (SPC-2254) the person opened with Show more: only those take the keys.
  const [openedAsks, setOpenedAsks] = useState<ReadonlySet<string>>(() => new Set());
  const toggleAsk = (key: string) => setOpenedAsks(current => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const asking = controller.canWrite ? commentWaitingChoices(thread, openedAsks) : null;
  const askKey = (event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'preventDefault' | 'stopPropagation'>
    & { isComposing?: boolean }): boolean => {
    if (!asking || !selected || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return false;
    // A question folded away (SPC-2220) is never answered unseen: its key works once the fold is opened.
    if (!onScreen.has(asking.comment.recordKey)) return false;
    if (controller.busy.has(asking.comment.recordKey)) return false;
    // An answer already on its way (two keys in the same instant), or held with Undo (SPC-2910): the key is spent,
    // nothing more is sent.
    if (actions.answering(asking.comment.recordKey) || answerHeld(asking.comment.recordKey)) {
      event.preventDefault(); event.stopPropagation(); return true;
    }
    if (event.key === 'Enter' && asking.recommended) {
      event.preventDefault(); event.stopPropagation();
      answer(asking.comment, asking.recommended);
      return true;
    }
    const position = /^[1-9]$/.test(event.key) ? Number(event.key) : 0;
    if (!position || position > asking.options.length + 1) return false;
    event.preventDefault(); event.stopPropagation();
    if (position <= asking.options.length) answer(asking.comment, asking.options[position - 1]!);
    else openOther(asking.comment);
    return true;
  };
  const askKeyNow = useRef(askKey);
  askKeyNow.current = askKey;
  const asks = Boolean(asking);
  useEffect(() => {
    const card = cardRef.current;
    if (!selected || !asks || !card) return undefined;
    const page = card.ownerDocument;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !card.isConnected) return;
      const target = (event.composedPath?.()[0] ?? event.target) as Node | null;
      // The card's own keys are its handler's; a field, a menu or a dialog keeps every key, a button its Enter.
      if (target && card.contains(target)) return;
      if (target instanceof page.defaultView!.Element && (typingIn(target) || target.closest(KEYS_KEPT_BY)
        || (event.key === 'Enter' && target.closest('button, a[href], [role="button"]')))) return;
      // A card the panel does not show (closed, inert, Chat shown) or a page element with the focus: no key.
      if (!selectedCardTakesKeys(card)) return;
      askKeyNow.current(event);
    };
    page.addEventListener('keydown', onKey);
    return () => page.removeEventListener('keydown', onKey);
  }, [selected, asks]);
  const onCardKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) {
      const target = event.target as Element;
      if (typingIn(target) || target.closest(KEYS_KEPT_BY)) return;
      if (event.key === 'Enter' && target.closest('button, a[href]')) return;
      askKey({ ...event, isComposing: event.nativeEvent.isComposing, preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() });
      return;
    }
    if (askKey({ ...event, isComposing: event.nativeEvent.isComposing, preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() })) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(); }
    // Down and Up move the focus to the next or previous card of this pane, and the selection with it (`onCardFocus`);
    // the page's own arrow keys (a list's rows) never take them while a card holds the focus (SPC-1631).
    // At the pane's first or last card the key is left alone: a host that lists several panes (a conversation's
    // Comments, one pane per Space) takes it to the next pane's card.
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      const card = event.currentTarget;
      const pane = card.closest('.nui-comment-pane') ?? card.parentElement;
      const cards = pane ? [...pane.querySelectorAll<HTMLElement>('.nui-comment-card[data-thread]')] : [];
      const next = cards[cards.indexOf(card) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        event.preventDefault();
        next.focus();
      }
    }
  };
  // Tabbing between cards moves the selected pin with the focus (the page does not move, nothing else changes).
  const onCardFocus = (event: React.FocusEvent<HTMLElement>) => {
    if (event.target === event.currentTarget && controller.threadKey !== root.recordKey) controller.setThreadKey(root.recordKey);
  };
  // On touch, a press on a card's own control (question options, picture choices, Done, Later, "...", Show more, links)
  // must not focus the enclosing `<article tabIndex={0}>` before `click`: in WebKit/iOS Safari a `<button>` is not
  // mouse-focusable, so `mousedown` focuses `<article>` -> `onCardFocus` synchronously selects the card -> the
  // scroller jumps (`useThreadScroller`), `<slot name="run-bar" />` mounts, or `.nui-comment-option-enter` flips
  // visibility before `mouseup`/`click`, forcing a second tap on mobile. Preventing default on touch `mousedown` also
  // keeps any open reply box from blurring and shifting the card before `click` reaches the tapped control, while
  // desktop mouse clicks keep normal focus (preserving E/Shift+E/H/Z pane shortcuts and text selection).
  const onCardPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    pointerTypeRef.current = event.pointerType || null;
  };
  const onCardMouseDown = (event: ReactMouseEvent<HTMLElement>) => {
    const pointerType = pointerTypeRef.current;
    pointerTypeRef.current = null;
    const isTouch = pointerType ? pointerType !== 'mouse' : touchScreen();
    if (!isTouch || event.button !== 0 || event.defaultPrevented) return;
    const target = event.target as Element | null;
    if (!target || target === event.currentTarget) return;
    if (typingIn(target) || target.closest('.nui-comment-reply-box, .nui-comment-edit')) return;
    if (target.closest('button, a[href], [role="button"]')) {
      event.preventDefault();
    }
  };

  // SPC-535, SPC-536: a thread an agent outside Notis holds. The box says who reads the reply, and the person's latest
  // word carries the read mark: one check until that agent reads the thread after it, two once it has.
  const holder = commentThreadHolder(controller, thread);
  const outside = commentOutsideClaim(controller, thread);
  const outsideUnread = Boolean(outside) && commentOutsideUnread(thread, outside!);
  let markOn: { key: string; where: 'comment' | 'answer' } | null = null;
  if (outside) {
    const stamp = (value: string | null | undefined) => { const at = Date.parse(value ?? ''); return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at; };
    let latest = Number.NEGATIVE_INFINITY;
    for (const comment of [root, ...replies]) {
      if (comment.status === 'Deleted') continue;
      if (!comment.agent && stamp(comment.createdAt) >= latest) { latest = stamp(comment.createdAt); markOn = { key: comment.recordKey, where: 'comment' }; }
      if (comment.answer && stamp(comment.answeredAt) > latest) { latest = stamp(comment.answeredAt); markOn = { key: comment.recordKey, where: 'answer' }; }
    }
  }
  const readMark = outside ? (
    <CommentReadMark read={!outsideUnread}
      label={controller.say(outsideUnread ? 'outsideUnread' : 'outsideRead', { who: commentOutsideName(outside) })} />
  ) : null;
  const replyLabel = holder?.who ? controller.say('replyToWho', { who: holder.who })
    : resolved ? controller.say('replyToReopen') : controller.say('reply');
  const canChange = Boolean(holder) && controller.routing.canLink;
  // The reply box is the host's composer where the host draws comment boxes: one line at rest ("Reply to Claude"),
  // then the To pill inside the field and the buttons on a line of their own.
  const replyMarker = useRef<HTMLSpanElement>(null);
  const replySlot = useHostComposer(replyMarker, !isDraft, {
    kind: 'reply', placeholder: replyLabel, label: replyLabel, quote: null, place: null,
    to: holder ? {
      label: holder.to, outside: holder.outside, outsideLabel: controller.say('outsideNotis'), harness: holder.harness,
      pick: canChange ? anchor => controller.routing.change(root.recordKey, anchor).then(mention => mention ?? true) : undefined,
      pickLabel: controller.say('changeWho'),
    } : null,
    initialText: draft, onText: setDraft,
    // The host's files are kept with the reply's text while the pane is away, until the reply is saved.
    initialFiles: readHostDraftFiles(replyKey), onFiles: picked => writeHostDraftFiles(replyKey, picked),
    send: (text, picked, options) => sendReply(text, [], picked, options), instant: Boolean(replyKey), returned,
    dismiss: () => undefined,
    canWrite: controller.canWrite, attach: controller.attach === 'on', transcribe: controller.transcribe ?? null, focusToken,
    autoFocus: false,
  }, [replyLabel, holder?.to, holder?.outside, holder?.harness, canChange, controller.canWrite, controller.attach, controller.transcribe, focusToken, returned]);
  // The thread an agent's comment came from, for its quieter line: the one it declared (an agent outside Notis), else
  // the title of the linked thread it ran in.
  const linkTitles = new Map(controller.routing.links ? controller.routing.linksOf(root.recordKey).map(link => [link.threadId, link.title]) : []);
  const threadNameOf = (comment: CommentRecord) => comment.agent?.threadName
    || (comment.agent?.threadId ? linkTitles.get(comment.agent.threadId) : '') || '';
  // The Notis thread opened in Chat from the card's own button and from "..." (never an agent outside Notis: it has
  // none here): where a reply goes, else the latest one an agent wrote this comment thread from. Only its owner gets
  // that one, and an archived conversation takes no reply yet is where the work is (Flo, 2026-12-01: "we need a way
  // to open the thread from the comment").
  const goesTo = holder && !holder.outside ? controller.routing.goesTo(root.recordKey) : null;
  const wroteFrom = [...replies].reverse().concat(root)
    .find(comment => comment.status !== 'Deleted' && comment.agent?.threadId) ?? null;
  const openThreadId = goesTo?.threadId ?? wroteFrom?.agent?.threadId ?? null;
  const openTitle = goesTo?.threadId ? goesTo.title : wroteFrom ? threadNameOf(wroteFrom) : '';
  const openThread = controller.routing.open;
  const openLabel = openTitle ? controller.say('openLinkedThread', { title: openTitle }) : controller.say('openThread');

  // Someone else's comment, handed to the viewer's agent in the conversation this comment thread works with.
  const forwardItem = (comment: CommentRecord, part: { 'data-thread-action': string } | { 'data-reply-action': string }) => {
    const to = controller.canForward(root, comment);
    return to ? (
      <Menu.Item icon="paper-plane-tilt" onSelect={() => void actions.forward(root, comment)}>
        <span {...part}>{to.title ? controller.say('forwardTo', { title: to.title }) : controller.say('forward')}</span>
      </Menu.Item>
    ) : null;
  };

  const threadActions = (
    <div className="nui-comment-actions" ref={actionsRef} onClick={stop} onKeyDown={stopButNumbers}>
      {openThreadId && openThread ? (
        <Tooltip label={openLabel}>
          <button type="button" className="nui-comment-act" data-part="open-thread"
            aria-label={namedAction(controller, 'openThreadNamed', openLabel, root, { open: openLabel })}
            onClick={() => openThread(openThreadId)}><Icon name="chat-circle-text" /></button>
        </Tooltip>
      ) : null}
      {/* Later (SPC-2173): the viewer puts the open thread off, out of Focus until a new reply; pressed, it brings it
          back. Only where the host keeps it (its Comments switch lists Later). */}
      {controller.later && !resolved && !isDraft ? (() => {
        const putOff = controller.later.isLater(thread);
        const label = controller.say(putOff ? 'backToFocus' : 'laterHint');
        return (
          <Tooltip label={label} keys="h">
            <button type="button" className="nui-comment-act" data-part="later" aria-pressed={putOff}
              aria-label={namedAction(controller, putOff ? 'backToFocusNamed' : 'laterNamed', controller.say(putOff ? 'backToFocus' : 'later'), root)}
              onClick={() => controller.later?.set(thread, !putOff)}><Icon name="clock" /></button>
          </Tooltip>
        );
      })() : null}
      {resolved ? (
        <Tooltip label={controller.say('reopen')} keys="shift+e">
          <button type="button" className="nui-comment-act" disabled={busy} data-part="reopen"
            aria-label={namedAction(controller, 'unarchiveThread', controller.say('reopen'), root)}
            onClick={() => actions.unarchive(root)}><Icon name="tray-arrow-up" /></button>
        </Tooltip>
      ) : (
        <Tooltip label={controller.say('markDone')} keys="e">
          <button type="button" className="nui-comment-act" disabled={busy || isDraft} data-part="done"
            aria-label={namedAction(controller, 'archiveThread', controller.say('resolve'), root)}
            onClick={done}><Icon name="check" /></button>
        </Tooltip>
      )}
      <Menu align="end" label={controller.words.threadMore} accelerators={false}
        trigger={(
          <button type="button" className="nui-comment-act" data-part="thread-more"
            aria-label={namedAction(controller, 'threadMoreNamed', controller.say('threadMore'), root)}>
            <Icon name="dots-three" />
          </button>
        )}>
        {/* A link that opens this page with the thread revealed (comment=<root key>), for someone else. */}
        <Menu.Item icon="link" disabled={isDraft} onSelect={() => void actions.copyLink(root, cardRef.current)}>
          <span data-thread-action="copy-link">{controller.say('copyLink')}</span>
        </Menu.Item>
        {/* Where the host draws the card away from its page: the page opens with this thread shown on it. */}
        {controller.showOnPage && !isDraft ? (
          <Menu.Item icon="arrow-square-out" onSelect={() => controller.showOnPage?.(root.recordKey)}>
            <span data-thread-action="show-on-page">{controller.say('showOnPage')}</span>
          </Menu.Item>
        ) : null}
        {openThreadId && openThread ? (
          <Menu.Item icon="chat-circle-text" onSelect={() => openThread(openThreadId)}>
            <span data-thread-action="open-thread">{openLabel}</span>
          </Menu.Item>
        ) : null}
        {canChange ? (
          <Menu.Item icon="arrow-bend-up-right" disabled={controller.routing.saving?.(root.recordKey)}
            onSelect={() => {
              if (!actionsRef.current) return;
              // An agent outside Notis or a person picked takes the reply pill's place; its @ goes in front when sent.
              void controller.routing.change(root.recordKey, actionsRef.current);
            }}>
            <span data-thread-action="change">{controller.say('changeWho')}</span>
          </Menu.Item>
        ) : null}
        {forwardItem(root, { 'data-thread-action': 'forward' })}
        {controller.canEdit(root) ? (
          <Menu.Item icon="pencil-simple" disabled={busy} onSelect={() => setEditing(root.recordKey)}>
            <span data-thread-action="edit">{controller.say('editRoot')}</span>
          </Menu.Item>
        ) : null}
        {controller.canDelete(root) ? (
          <Menu.Item icon="trash" tone="danger" disabled={busy} onSelect={() => actions.remove(root)}>
            <span data-thread-action="delete">{controller.say('deleteThread')}</span>
          </Menu.Item>
        ) : null}
      </Menu>
    </div>
  );

  const replyMenu = (reply: CommentRecord) => (
    <span className="nui-comment-entry-more" onClick={stop} onKeyDown={stop}>
      <Menu align="end" label={controller.words.replyMore} accelerators={false}
        trigger={(
          <button type="button" className="nui-comment-act" data-part="reply-more"
            aria-label={namedAction(controller, 'replyMoreNamed', controller.say('replyMore'), reply)}>
            <Icon name="dots-three" />
          </button>
        )}>
        {/* Every reply has its own Copy link, which opens its thread. */}
        <Menu.Item icon="link" disabled={isDraft} onSelect={() => void actions.copyLink(root, cardRef.current)}>
          <span data-reply-action="copy-link">{controller.say('copyLink')}</span>
        </Menu.Item>
        {forwardItem(reply, { 'data-reply-action': 'forward' })}
        {controller.canEdit(reply) ? (
          <Menu.Item icon="pencil-simple" disabled={controller.busy.has(reply.recordKey)} onSelect={() => setEditing(reply.recordKey)}>
            <span data-reply-action="edit">{controller.say('editReply')}</span>
          </Menu.Item>
        ) : null}
        {controller.canDelete(reply) ? (
          <Menu.Item icon="trash" tone="danger" disabled={controller.busy.has(reply.recordKey)} onSelect={() => actions.remove(reply)}>
            <span data-reply-action="delete">{controller.say('deleteComment')}</span>
          </Menu.Item>
        ) : null}
      </Menu>
    </span>
  );

  // A folded thread shows its first comment and its latest reply only (SPC-1630; Flo, 2026-12-04: "only show the first
  // and last message"): every reply between them folds into one line, "N earlier replies", those already on screen and
  // those that arrived while the card showed included. Only the reply being edited and the one a link names stay out of
  // the fold, with a line on each side of them as needed. "Latest" is the last reply still there: deleted lines after
  // it stay beside it. A fold of deleted lines only is not drawn (they keep their own line). Pressed, a line opens every
  // reply of the thread, and they stay open.
  const [showEarlier, setShowEarlier] = useState(false);
  const replyRuns = commentReplyRuns(replies);
  type ReplyRun = (typeof replyRuns)[number];
  const staysOpen = (run: ReplyRun) => (run.deleted ? run.replies : [run.reply]).some(reply => reply.recordKey === controller.linkKey)
    || (!run.deleted && editing === run.reply.recordKey);
  let latest = replyRuns.length - 1;
  while (latest > 0 && replyRuns[latest]!.deleted) latest -= 1;
  const shownItems: Array<{ run: ReplyRun } | { fold: number; key: string }> = [];
  let foldRuns: ReplyRun[] = [];
  const closeFold = () => {
    const count = foldRuns.filter(run => !run.deleted).length;
    if (count) shownItems.push({ fold: count, key: `earlier-${(foldRuns[0]!.deleted ? foldRuns[0]!.replies[0]! : foldRuns[0]!.reply).recordKey}` });
    else for (const run of foldRuns) shownItems.push({ run });
    foldRuns = [];
  };
  replyRuns.forEach((run, index) => {
    if (!showEarlier && index < latest && !staysOpen(run)) { foldRuns.push(run); return; }
    closeFold();
    shownItems.push({ run });
  });
  closeFold();
  const onScreen = new Set([root.recordKey, ...shownItems.flatMap(item => 'run' in item && !item.run.deleted ? [item.run.reply.recordKey] : [])]);
  // The fold line leaves once pressed: the focus goes to the card, so the keys keep working.
  const openEarlier = (event: React.MouseEvent) => {
    event.stopPropagation();
    setShowEarlier(true);
    cardRef.current?.focus({ preventScroll: true });
  };

  const entry = (comment: CommentRecord, isRoot: boolean) => {
    // An agent's question in a reply is answered here too, like one on the first comment.
    const ask = (
      <CommentAsk controller={controller} thread={thread} comment={comment} onOther={() => openOther(comment)}
        enter={selected && asking?.comment === comment}
        mark={markOn?.key === comment.recordKey && markOn.where === 'answer' ? readMark : null} />
    );
    // A question still waiting for a pick, with comments after it, folds its options into Show more (SPC-2254).
    const foldsAsk = !comment.answer && (comment.needs === 'choice' || comment.needs === 'check')
      && commentAskFollowed(thread, comment);
    return (
    <li key={comment.recordKey} className="nui-comment-entry" data-comment={comment.recordKey} data-root={isRoot ? '' : undefined}>
      <CommentByline comment={comment} me={me} locale={locale} now={now} say={controller.say} threadName={threadNameOf(comment)}
        meta={<>
          {usageLimitHeldReply(snooze, comment) ? (
            <span className="nui-usage-limit-held" data-part="held-until-reset">{controller.say('usageLimitHeldReply')}</span>
          ) : null}
          {markOn?.key === comment.recordKey && markOn.where === 'comment' ? readMark : null}
        </>}>
        {isRoot ? null : replyMenu(comment)}
      </CommentByline>
      {/* The words, the pictures and the question take the card's full width: nothing is indented under the avatar. */}
      <div className="nui-comment-entry-main">
        {isRoot && (root.example || resolved) ? (
          <div className="nui-comment-badges">
            {root.example ? <Badge>{controller.words.example}</Badge> : null}
            {resolved ? <Badge>{controller.words.resolved}</Badge> : null}
          </div>
        ) : null}
        {editing === comment.recordKey
          ? <CommentEditBox controller={controller} comment={comment} onDone={() => setEditing(null)} />
          : foldsAsk ? (
            <CommentBody body={comment.body} say={controller.say} folded={ask}
              open={openedAsks.has(comment.recordKey)} onToggle={() => toggleAsk(comment.recordKey)} />
          ) : <CommentBody body={comment.body} say={controller.say} />}
        {comment.needs !== 'none' && pictureAskOf(comment) ? null : <CommentAttachments controller={controller} comment={comment} />}
        {foldsAsk && editing !== comment.recordKey ? null : ask}
      </div>
    </li>
    );
  };

  return (
    <article
      ref={cardRef}
      className="nui-comment-card"
      data-thread={root.recordKey}
      data-selected={selected ? '' : undefined}
      data-notis-arrows="own"
      data-resolved={resolved ? '' : undefined}
      data-outside={outside ? '' : undefined}
      aria-current={selected ? 'true' : undefined}
      aria-label={controller.say('pin', { who: agentDisplayName(root.author), body: root.body })}
      tabIndex={0}
      onClick={select}
      onPointerDown={onCardPointerDown}
      onMouseDown={onCardMouseDown}
      onKeyDown={onCardKey}
      onFocus={onCardFocus}
    >
      {/* In a review run the host's bar sits at the top of the selected card, above its quoted words (the `run-bar`
          slot: the first one in the pane takes the bar, so the pane's foot keeps it only while no card is selected). */}
      {selected ? <slot name="run-bar" /> : null}
      {/* Where it sits, first, so every comments list reads the same (SPC-489), then the thread's two buttons. */}
      <div className="nui-comment-top">
        <div className="nui-comment-anchor" data-changed={gone ? '' : undefined}>
          {/* Where the host draws the card away from its page, a press on where it sits opens the page there: no
              separate "Open the page" link (Flo, 2026-11-26). */}
          {showsOnPage ? (
            <button type="button" className="nui-comment-anchor-open" data-part="open-on-page"
              aria-label={controller.say('showOnPageOf', { place: quoteText || place })}
              onClick={event => { event.stopPropagation(); controller.showOnPage?.(root.recordKey); }}>
              {quoteText ? <span className="nui-comment-quote" data-part="quote">{quoteText}</span>
                : <span className="nui-comment-place" data-part="place">{place}</span>}
            </button>
          ) : quoteText ? <p className="nui-comment-quote" data-part="quote">{quoteText}</p>
            : <span className="nui-comment-place" data-part="place">{place}</span>}
          {/* Passage changed: the words are gone from the page. The old quote stays and the thread stays open. */}
          {quoteText && gone ? <span className="nui-comment-changed" data-part="passage-changed" title={controller.say('textChangedHint')}>{controller.say('textChanged')}</span> : null}
        </div>
        {threadActions}
      </div>

      <ol className="nui-comment-entries">
        {entry(root, true)}
        {shownItems.map(item => 'fold' in item ? (
          <li key={item.key} className="nui-comment-entry" data-earlier="">
            <button type="button" className="nui-comment-earlier" data-part="earlier-replies" onClick={openEarlier}>
              {item.fold === 1 ? controller.say('earlierReply') : controller.say('earlierReplies', { n: String(item.fold) })}
            </button>
          </li>
        ) : item.run.deleted ? (
          // Deleted replies leave one line per run, so the replies after them still read (SPC-127).
          <li key={item.run.replies[0]!.recordKey} className="nui-comment-entry" data-deleted="">
            <p className="nui-comment-deleted">{controller.say('commentDeleted')}</p>
          </li>
        ) : entry(item.run.reply, false))}
      </ol>

      {/* Snoozed on a usage limit (NOT-504): the amber strip, with the host's actions, and above the reply box the line
          that says a reply now waits for the reset (it is held, then sent when the agent resumes). */}
      {snooze ? (
        <UsageLimitStrip snooze={snooze} say={controller.say} locale={locale} run={usageRun} now={now} />
      ) : null}
      {snooze && controller.canWrite && !isDraft ? (
        <UsageLimitReplyNote snooze={snooze} say={controller.say} locale={locale} run={usageRun} now={now} />
      ) : null}
      {/* Words that @mention only people wake no agent (SPC-1540): "For Ed · wakes no agent". */}
      <CommentForPeopleNote controller={controller} text={draft} />
      {/* Where a reply goes is said once, here: "Reply to The Paper Lanterns". */}
      <div className="nui-comment-reply-box" data-hosted={replySlot ? '' : undefined}
        data-can-send={replySlot ? undefined : (canSend ? 'true' : 'false')}
        data-busy={replySlot ? undefined : (!files.settled ? 'true' : 'false')}
        onClick={stop} onKeyDown={stop}>
        <span ref={replyMarker} className="nui-comment-box-marker" aria-hidden="true" />
        {replySlot ? <slot name={replySlot} /> : (
        <OwnTextBox className="nui-comment-compose-box" hasDraft={Boolean(draft.trim()) || files.drafts.length > 0}
          data-dragging={files.dragging ? '' : undefined} {...files.boxHandlers}>
          <CommentFileChips controller={controller} files={files} />
          <div className="nui-comment-compose">
            <textarea
              ref={replyRef}
              className="nui-comment-input"
              value={draft}
              rows={1}
              placeholder={replyLabel}
              aria-label={replyLabel}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (sendsOnEnter(event)) {
                  event.preventDefault();
                  send({ advance: event.metaKey || event.ctrlKey });
                }
              }}
            />
            <CommentAttachButton controller={controller} files={files} />
            <IconAction label={controller.say('send')} icon="paper-plane-right" disabled={!canSend}
              onClick={() => send()} />
          </div>
          <CommentDropVeil controller={controller} files={files} />
        </OwnTextBox>
        )}
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------
// New comment
// ---------------------------------------------------------------------------

/** How long at most a review run's keys stand still after a comment is sent. */
const SENT_KEYS_HOLD_MS = 400;

/**
 * Send takes the focus out of the box, so an Enter pressed twice would reach the page and pick the next card's
 * recommended option: the run's keys stand still for a moment, never for longer than the comment takes to save.
 */
function keepSecondEnterFromAnswering(saved: Promise<boolean>): Promise<boolean> {
  const release = holdReviewRunKeys();
  setTimeout(release, SENT_KEYS_HOLD_MS);
  void saved.finally(release);
  return saved;
}

/**
 * Who a new comment goes to, as its box's first pill says it: the thread picked, else the best match, else "To a new
 * thread"; "Choose a thread" when the best match could not be read. Null on a host without best matches or the picker.
 */
function newCommentTo(controller: CommentController): HostComposerTo | null {
  const { routing } = controller;
  if (!routing.hasBestMatch && !routing.canPick && !routing.newPick) return null;
  const unread = !routing.newPick && routing.bestMatchLost === true;
  if (unread && !routing.canPick) return null;
  const mention = routing.pendingMention?.(null);
  if (mention) {
    return {
      label: controller.say('toWho', { who: commentMentionName(mention) }), outside: false, outsideLabel: controller.say('outsideNotis'),
      harness: null,
      pick: routing.canPick ? anchor => routing.pickForNew(anchor).then(picked => Boolean(picked)) : undefined,
      pickLabel: controller.say('pickThread'),
      remove: routing.canLink && routing.noThread ? () => routing.noThread?.() : undefined,
    };
  }
  const pick = routing.newPick ?? routing.bestMatch;
  const ref = pick && 'threadId' in pick ? pick : null;
  const outside = outsideClaim(ref);
  // Backspace on the pill, like on any text: the comment goes to no thread and the pill is gone (Flo, 2026-12-06).
  const nobody = Boolean(routing.newPick && 'newThread' in routing.newPick && routing.newPick.newThread === NO_THREAD);
  const remove = routing.canLink && routing.noThread ? () => routing.noThread?.() : undefined;
  return {
    hidden: nobody, remove,
    label: outside ? controller.say('toWho', { who: commentOutsideName(ref!) })
      : unread ? controller.say('toPick') : commentThreadName(controller, pick).to,
    outside, outsideLabel: controller.say('outsideNotis'),
    harness: ref?.harness ?? (pick && 'newThread' in pick ? pick.newThread : null),
    // A pick takes the pill's place, an agent outside Notis or a person too (its @ goes in front when sent).
    pick: routing.canPick ? anchor => routing.pickForNew(anchor).then(picked => Boolean(picked)) : undefined,
    pickLabel: controller.say('pickThread'),
  };
}

export interface NewCommentFrameProps {
  focusToken?: number;
  controller: CommentController;
  /** The box's accessible name: what the new comment is on ("New comment on Slide 2"). */
  label: string;
  /** The words it quotes, or where it sits when it quotes none ("Whole page", the items, a moment). */
  quote: string | null;
  place: string | null;
  /** Changes when the box starts another comment: it takes the caret and scrolls into view again. */
  where: string | null;
  body: string;
  setBody(text: string): void;
  files: CommentFilesState;
  /** Sends the comment with its uploaded files and those still to upload; its box is emptied at once. True once saved. */
  save(text: string, files: CommentFile[], uploads: File[]): Promise<boolean>;
  /** Drops the new comment. */
  cancel(): void;
  /** The last save failed: the box says so. */
  failed?: boolean;
  /** The comment came back by itself: the box takes neither the caret nor the list's scroll from the person. */
  quiet?: boolean;
  /**
   * Where the box's draft is kept (`commentDrafts`): the files the host's composer holds are kept there too, so they
   * come back after the pane was away or a save failed. Without it they live in the composer only.
   */
  draftKey?: string | null;
  /** Backspace on the quote or place pill: the comment is on the whole page instead. Absent: the pill stays. */
  removePlace?: () => void;
}

/**
 * The box of a new comment, the same for a pin, items, a moment, the whole page and quoted words. It is the chat box's
 * parts: where it goes is its first pill ("To Deck polish", which opens the picker), then the words it quotes or its
 * place, inside the text field; no title, no grey quote box and no Cancel button. Escape drops an empty box (with text,
 * the first Escape leaves the field); a touch screen, which has no Escape, has a small cross on the pill line.
 *
 * The host draws its own composer in the box when it draws comment boxes (`useHostComposer`); otherwise the pane keeps
 * this plain box with the same parts, where an @ typed first opens the thread picker.
 */
export function NewCommentFrame({ controller, label, quote, place, where, body, setBody, files, save, cancel, failed = false,
  quiet = false, draftKey = null, removePlace, focusToken = 0 }: NewCommentFrameProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const marker = useRef<HTMLSpanElement>(null);
  const atPicker = useAtThreadPicker(controller);
  const drop = () => { files.clear(); writeHostDraftFiles(draftKey, []); cancel(); };
  const to = newCommentTo(controller);
  const slot = useHostComposer(marker, true, {
    kind: 'new', placeholder: controller.say('commentPlaceholder'), label, to, quote, place,
    initialText: body, onText: setBody,
    // The host's files are kept with the text: a save that fails after the upload brings the box back with them.
    initialFiles: readHostDraftFiles(draftKey), onFiles: picked => writeHostDraftFiles(draftKey, picked),
    send: (text, picked) => keepSecondEnterFromAnswering(save(text, [], picked)), instant: Boolean(draftKey),
    dismiss: drop, canWrite: controller.canWrite, attach: controller.attach === 'on', transcribe: controller.transcribe ?? null,
    focusToken, autoFocus: !quiet, removePlace,
  }, [where, label, to?.label, to?.outside, to?.harness, Boolean(to?.pick), to?.hidden, Boolean(to?.remove), quote, place,
    Boolean(removePlace), controller.canWrite, controller.attach, controller.transcribe, focusToken]);
  useEffect(() => { if (!slot && !quiet) ref.current?.focus({ preventScroll: true }); }, [where, slot, focusToken, quiet]);
  // The box opens at the top of the list: a list scrolled down scrolls up to show it whole, with its pills.
  useRevealOnOpen(boxRef, quiet ? null : `${where}|${focusToken}`);
  // Escape drops the new comment: one step in the host's Escape chain. The engine leaves Escape to a focused text
  // field, so the field handles its own Escape.
  useEscapeLayer('comments.new', () => { drop(); return true; }, { priority: ESCAPE_PRIORITY.selection + 1 });

  const canSend = (Boolean(body.trim()) || files.ready.length > 0) && files.settled && controller.canWrite;
  // The new comment shows in the list at once, so the box empties at once too (the text never shows twice while the
  // store answers); a failed save brings the text and the files back (`commentDrafts`).
  const send = () => { if (canSend) void save(body, files.ready, []); };
  return (
    <div ref={boxRef} className="nui-comment-new-box" data-swipe-dismiss="" role="group" aria-label={label} data-hosted={slot ? '' : undefined}
      data-dragging={!slot && files.dragging ? '' : undefined} {...(slot ? {} : files.boxHandlers)}>
      <span ref={marker} className="nui-comment-box-marker" aria-hidden="true" />
      {slot ? (
        <>
          <slot name={slot} />
          {/* The host draws the To pill; words that @mention only people say here that no agent wakes (SPC-1540). */}
          <CommentForPeopleNote controller={controller} text={body} />
        </>
      ) : (
        <>
          {/* Where it goes, then what it is on: the pills of the box, never a title or a quote box of their own. */}
          <div className="nui-comment-box-pills" data-part="box-pills">
            <CommentToChip controller={controller} text={body} />
            {quote ? (
              <span className="nui-comment-pill" data-pill="quote" title={quote}><Icon name={COMMENT_MODE_ICON.text} /><span>{quote}</span></span>
            ) : place ? (
              <span className="nui-comment-pill" data-pill="place" title={place}><Icon name={COMMENT_MODE_ICON.page} /><span>{place}</span></span>
            ) : null}
            <button type="button" className="nui-comment-box-drop" data-part="discard" aria-label={controller.say('discardComment')}
              onClick={drop}><Icon name="x" /></button>
          </div>
          <textarea
            ref={ref}
            className="nui-comment-input"
            value={body}
            rows={2}
            placeholder={controller.say('commentPlaceholder')}
            aria-label={controller.say('commentPlaceholder')}
            onChange={event => setBody(atPicker(event.target.value, event.currentTarget, setBody))}
            onKeyDown={event => {
              if (sendsOnEnter(event)) { event.preventDefault(); send(); }
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (body.trim() || files.drafts.length) event.currentTarget.blur(); else drop();
              }
            }}
          />
          <CommentFileChips controller={controller} files={files} />
          {failed ? <p className="nui-passage-error" role="alert">{controller.say('saveError')}</p> : null}
          <div className="nui-comment-new-actions">
            <CommentAttachButton controller={controller} files={files} />
            <span className="nui-comment-new-gap" />
            <IconAction label={controller.say('send')} icon="paper-plane-right" disabled={!canSend} onClick={send} />
          </div>
          <CommentDropVeil controller={controller} files={files} />
        </>
      )}
    </div>
  );
}

export interface NewCommentBoxProps {
  focusToken?: number;
  controller: CommentController;
}

/** The box for the comment `controller.draftPin` started: a pin, a zone, items, a moment or the whole page. */
export function NewCommentBox({ controller, focusToken }: NewCommentBoxProps) {
  const pin = controller.draftPin;
  useSwipeDownToDismiss();
  // Text and files outlive the box while the pane is away (`commentDrafts`); the controller brings the pin back.
  const draftKey = commentDraftKey(controller.draftScope, 'new');
  const [body, setBody] = useCommentDraftText(pin ? draftKey : null);
  const files = useCommentFiles(controller, draftKey);
  // The "Whole page" pill removed with Backspace (Flo, 2026-12-06: "Let me remove the pill with the context"): the box
  // shows no place pill for this comment, which stays on the whole page.
  const [placeGone, setPlaceGone] = useState<string | null>(null);
  // The new comment shows in the list as it is sent, and the controller lets its pin go: so does the box. A failed save
  // brings the pin back, and the box with it.
  if (!pin) return null;
  const where = `${pin.anchorKey ?? ''}|${pin.items?.length ?? ''}|${pin.time ?? ''}|${pin.text?.quote ?? ''}`;
  const anchor = controller.anchors.find(item => item.recordKey === pin.anchorKey);
  const heading = pin.text?.quote ? controller.say('newCommentText')
    : pin.time != null ? controller.say('newCommentTime', { time: formatCommentTime(pin.time) })
    : pin.items && pin.items.length > 1 ? controller.say('newCommentItems', { n: pin.items.length })
    : pin.items?.length && !anchor ? controller.say('newCommentItem')
    : anchor && pin.x == null ? sayOnAnchor(controller, 'newCommentWhole', anchor)
    : anchor ? sayOnAnchor(controller, 'newCommentOn', anchor)
    : controller.anchors.length ? controller.say('newCommentPage') : controller.say('newComment');
  // Where it sits, as its pill says it: the items named (SPC-463), the moment, the item, else the whole page.
  const place = pin.text?.quote ? null
    : pin.items?.length && (pin.items.length > 1 || !anchor) ? commentItemNames(controller, pin.items)
    : pin.time != null ? controller.say('placeTime', { time: formatCommentTime(pin.time) })
    : anchor ? commentItemNames(controller, [anchor]) : controller.say('placeWholePage');
  const placed = Boolean(pin.anchorKey || pin.items?.length || pin.time != null || pin.x != null || pin.text?.quote);
  return (
    <NewCommentFrame controller={controller} focusToken={focusToken} label={heading} quote={pin.text?.quote ?? null}
      place={!placed && placeGone === where ? null : place} where={where}
      body={body} setBody={setBody} files={files} draftKey={draftKey} cancel={() => controller.cancelPin()}
      // A comment on a place leaves it with Backspace on its pill, like on any text: it is on the whole page then.
      // On the whole page already, Backspace takes its "Whole page" pill away too.
      removePlace={placed ? (controller.unplacePin ? () => controller.unplacePin?.() : undefined)
        : placeGone === where ? undefined : () => setPlaceGone(where)}
      quiet={pin.returned} save={(text, uploaded, uploads) => controller.sendNew(text.trim(), uploaded, uploads)} />
  );
}

/** Words about one anchor, with the Space's own anchor label as "{anchor}" ("New comment on Slide 2", SPC-462). */
function sayOnAnchor(controller: CommentController, key: 'newCommentOn' | 'newCommentWhole' | 'commentOnAnchor',
  anchor: Pick<CommentAnchor, 'order'>): string {
  return controller.say(key, { n: anchor.order, anchor: controller.say('anchorLabel', { n: anchor.order }) });
}

// ---------------------------------------------------------------------------
// Pins
// ---------------------------------------------------------------------------

export interface CommentPinsProps {
  controller: CommentController;
  /** The anchor the pins sit on. Default: `controller.anchorKey`. */
  anchorKey?: string | null;
  /**
   * A pin was pressed. Default: `controller.revealThread` (the thread is selected and the host shows its Comments
   * panel). A Space that handles it calls `controller.revealThread` itself to keep that.
   */
  onOpen?(thread: CommentThread): void;
}

/**
 * Numbered pins at each thread's x and y on the anchor element, the zones threads mark, and the pin or zone of the
 * comment being written. In Add comment mode it also covers the element to take the click or drag that places one.
 */
export function CommentPins(props: CommentPinsProps) {
  return useHostComments() ? <ShownCommentPins {...props} /> : null;
}

function ShownCommentPins({ controller, anchorKey, onOpen, capture = true, surfaceSize = null }: CommentPinsProps & {
  capture?: boolean;
  surfaceSize?: { width: number; height: number } | null;
}) {
  const key = anchorKey === undefined ? controller.anchorKey : anchorKey;
  const pageRoot = useCommentPageRoot();
  // Archived threads keep no pin on the page unless the pane lists them (the Done or All filter).
  const archivedShown = controller.statusFilter !== 'open';
  const pins = controller.threadsOn(key).filter(thread => thread.root.x != null && thread.root.y != null
    && (archivedShown || thread.root.status !== 'Resolved'));
  const draft = controller.draftPin;
  const drag = controller.dragZone;
  const here = (key ?? null);
  const pressed = useRef<string | null>(null);
  const selectedPin = useRef<HTMLButtonElement | null>(null);
  useEffect(() => (capture && here === null && pageRoot ? pageRoot.registerPagePins() : undefined), [capture, here, pageRoot]);
  const open = (event: ReactMouseEvent, thread: CommentThread) => {
    event.stopPropagation();
    pressed.current = thread.root.recordKey;
    if (onOpen) onOpen(thread); else controller.revealThread(thread);
  };
  // A thread picked in the pane (or a link) brings its pin into view when the page is scrolled away from it: on a phone
  // the pane closes over the page, and the page is then already on the pin, which pops. A pressed pin stays put.
  useEffect(() => {
    const selected = controller.threadKey;
    if (!selected || pressed.current === selected) { pressed.current = null; return; }
    // On a phone the comments sheet scrolls the page above itself (scrollAboveSheet): block: 'center' would pull the pin behind it.
    if (reviewRunHost().sheet) return;
    const pin = selectedPin.current;
    const view = pin?.ownerDocument.defaultView;
    if (!pin || !view) return;
    const at = pin.getBoundingClientRect();
    if (at.top >= 0 && at.bottom <= view.innerHeight) return;
    const still = view.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    pin.scrollIntoView?.({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  }, [controller.threadKey]);
  const point = (x: number, y: number): CSSProperties => (surfaceSize
    ? { left: `${(x * surfaceSize.width).toFixed(2)}px`, top: `${(y * surfaceSize.height).toFixed(2)}px` }
    : { left: `${x * 100}%`, top: `${y * 100}%` });
  const box = (zone: { x: number; y: number; w: number; h: number }): CSSProperties => (surfaceSize
    ? {
        left: `${(zone.x * surfaceSize.width).toFixed(2)}px`,
        top: `${(zone.y * surfaceSize.height).toFixed(2)}px`,
        width: `${(zone.w * surfaceSize.width).toFixed(2)}px`,
        height: `${(zone.h * surfaceSize.height).toFixed(2)}px`,
      }
    : { left: `${zone.x * 100}%`, top: `${zone.y * 100}%`, width: `${zone.w * 100}%`, height: `${zone.h * 100}%` });
  return (
    <>
      {capture && controller.commenting ? (
        <div className="nui-comment-capture" data-mode={controller.commentMode ?? undefined} aria-hidden="true"
          {...controller.zoneHandlers(here)}
          onMouseDown={event => { event.preventDefault(); event.stopPropagation(); }}
          onClick={event => { event.preventDefault(); event.stopPropagation(); }} />
      ) : null}
      {pins.filter(thread => isCommentZone(thread.root)).map(thread => (
        <span
          key={`zone-${thread.root.recordKey}`}
          className="nui-comment-zone"
          aria-hidden="true"
          data-selected={thread.root.recordKey === controller.threadKey ? '' : undefined}
          data-resolved={thread.root.status === 'Resolved' ? '' : undefined}
          style={box({ x: thread.root.x!, y: thread.root.y!, w: thread.root.w!, h: thread.root.h! })}
        />
      ))}
      {pins.map(thread => (
        <button
          key={thread.root.recordKey}
          type="button"
          className="nui-comment-pin"
          data-pin={thread.root.recordKey}
          data-agent={thread.root.author !== controller.me ? '' : undefined}
          ref={thread.root.recordKey === controller.threadKey ? selectedPin : undefined}
          data-selected={thread.root.recordKey === controller.threadKey ? '' : undefined}
          data-resolved={thread.root.status === 'Resolved' ? '' : undefined}
          style={point(thread.root.x!, thread.root.y!)}
          aria-label={controller.say(isCommentZone(thread.root) ? 'zone' : 'pin', { who: agentDisplayName(thread.root.author), body: thread.root.body })}
          onClick={event => open(event, thread)}
        >
          {controller.numberOf(thread)}
        </button>
      ))}
      {drag && drag.anchorKey === here ? (
        <span className="nui-comment-zone" data-draft="" data-selected="" aria-hidden="true" style={box(drag)} />
      ) : null}
      {draft && draft.anchorKey === here && draft.x != null && draft.y != null ? (
        <>
          {isCommentZone(draft) ? (
            <span className="nui-comment-zone" data-draft="" data-selected="" aria-hidden="true"
              style={box({ x: draft.x, y: draft.y, w: draft.w!, h: draft.h! })} />
          ) : null}
          <span className="nui-comment-pin" data-draft="" data-selected="" aria-hidden="true"
            style={point(draft.x, draft.y)}>+</span>
        </>
      ) : null}
    </>
  );
}

/**
 * Tracks a Space root's full content dimensions when `[data-notis-app-root]` acts as a scroll container
 * (`height: 100%; overflow-y: auto`), so page-level pins and zones sit at their exact scrollable coordinates
 * instead of collapsing into the first viewport slice (`clientHeight`).
 */
function useCommentSurfaceSize(root: HTMLDivElement | null, active: boolean): { width: number; height: number } | null {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useIsoLayoutEffect(() => {
    if (!root || !active) { setSize(null); return undefined; }
    const view = root.ownerDocument.defaultView;
    const measure = () => {
      const next = measureCommentSurface(root);
      const value = next.scrollable && next.width > 0 && next.height > 0
        ? { width: Math.round(next.width), height: Math.round(next.height) }
        : null;
      setSize(current => {
        if (!current && !value) return current;
        if (current && value && current.width === value.width && current.height === value.height) return current;
        return value;
      });
    };
    let rafId: number | null = null;
    const scheduleMeasure = () => {
      if (rafId !== null) return;
      if (view && typeof view.requestAnimationFrame === 'function') {
        rafId = view.requestAnimationFrame(() => { rafId = null; measure(); });
      } else {
        measure();
      }
    };
    const observed = new Set<Element>();
    const resizeObserver = view && typeof view.ResizeObserver !== 'undefined'
      ? new view.ResizeObserver(scheduleMeasure) : null;
    const syncObserved = () => {
      if (!resizeObserver) return;
      const wanted = new Set<Element>([root]);
      for (const child of Array.from(root.children)) {
        if (!isSurfaceOverlayChild(child)) wanted.add(child);
      }
      for (const item of [...observed]) {
        if (!wanted.has(item)) { resizeObserver.unobserve(item); observed.delete(item); }
      }
      for (const item of wanted) {
        if (!observed.has(item)) { resizeObserver.observe(item); observed.add(item); }
      }
    };
    syncObserved();
    measure();
    const mutationObserver = view && typeof view.MutationObserver !== 'undefined'
      ? new view.MutationObserver(() => { syncObserved(); scheduleMeasure(); }) : null;
    mutationObserver?.observe(root, { childList: true, subtree: true });
    root.addEventListener('scroll', scheduleMeasure, { passive: true });
    view?.addEventListener('resize', scheduleMeasure);
    return () => {
      if (rafId !== null && view && typeof view.cancelAnimationFrame === 'function') {
        view.cancelAnimationFrame(rafId);
      }
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      root.removeEventListener('scroll', scheduleMeasure);
      view?.removeEventListener('resize', scheduleMeasure);
    };
  }, [root, active]);
  return size;
}

/**
 * Connects a mounted comment pane to `[data-notis-app-root]` so `point` and `box` modes work anywhere on the page
 * (including over galleries and buttons without opening them), show a dedicated cursor, and portal page-level pins
 * (`anchorKey={null}`) when no explicit `<CommentPins anchorKey={null} />` is mounted.
 */
export function CommentPageOverlay({ controller }: { controller: CommentController }) {
  const shown = useHostComments();
  const pageRoot = useCommentPageRoot();
  const hasExplicitPagePins = useHasExplicitPagePins(pageRoot);
  const root = shown ? pageRoot?.element ?? null : null;
  const archivedShown = controller.statusFilter !== 'open';
  const hasPageOverlayPins = controller.threadsOn(null).some(
    thread => thread.root.x != null && thread.root.y != null && (archivedShown || thread.root.status !== 'Resolved'),
  );
  const hasPageDraft = Boolean(
    controller.draftPin && controller.draftPin.anchorKey === null
    && controller.draftPin.x != null && controller.draftPin.y != null,
  );
  const hasPageDrag = Boolean(controller.dragZone && controller.dragZone.anchorKey === null);
  const surfaceSize = useCommentSurfaceSize(
    root,
    Boolean(root && !hasExplicitPagePins && (hasPageOverlayPins || hasPageDraft || hasPageDrag)),
  );

  const handlersRef = useRef(controller.zoneHandlers);
  handlersRef.current = controller.zoneHandlers;
  const commenting = shown && controller.commenting;
  const mode = shown ? controller.commentMode : null;
  const rootMode = hasExplicitPagePins && (mode === 'point' || mode === 'box') ? null : mode;

  useEffect(() => {
    if (!root || !rootMode) return undefined;
    root.setAttribute('data-comment-mode', rootMode);
    return () => {
      if (root.getAttribute('data-comment-mode') === rootMode) {
        root.removeAttribute('data-comment-mode');
      }
    };
  }, [root, rootMode]);

  useEffect(() => {
    if (!root || !commenting || hasExplicitPagePins) return undefined;
    const view = root.ownerDocument.defaultView;
    let activeHandlers: ReturnType<CommentController['zoneHandlers']> | null = null;
    let pointerId: number | null = null;

    const wrap = (event: PointerEvent) => ({
      button: event.button,
      clientX: event.clientX,
      clientY: event.clientY,
      pointerId: event.pointerId,
      target: (typeof event.composedPath === 'function' ? event.composedPath()[0] : null) ?? event.target,
      currentTarget: root,
      preventDefault: () => event.preventDefault(),
      stopPropagation: () => event.stopPropagation(),
    } as unknown as React.PointerEvent<HTMLElement>);

    const detachDrag = () => {
      activeHandlers = null;
      pointerId = null;
      view?.removeEventListener('pointermove', onWindowMove, true);
      view?.removeEventListener('pointerup', onWindowUp, true);
      view?.removeEventListener('pointercancel', onWindowCancel, true);
    };

    const onWindowMove = (event: PointerEvent) => {
      if (!activeHandlers || (pointerId !== null && event.pointerId !== pointerId)) return;
      activeHandlers.onPointerMove(wrap(event));
    };

    const onWindowUp = (event: PointerEvent) => {
      if (!activeHandlers || (pointerId !== null && event.pointerId !== pointerId)) return;
      const current = activeHandlers;
      detachDrag();
      current.onPointerUp(wrap(event));
    };

    const onWindowCancel = (event: PointerEvent) => {
      if (!activeHandlers || (pointerId !== null && event.pointerId !== pointerId)) return;
      const current = activeHandlers;
      detachDrag();
      current.onPointerCancel(wrap(event));
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const hit = (typeof event.composedPath === 'function' ? event.composedPath()[0] : null) ?? event.target;
      if (isCommentUiTarget(hit)) return;
      if (hit === root && isOnElementScrollbar(root, event.clientX, event.clientY)) return;
      const handlers = handlersRef.current(null);
      activeHandlers = handlers;
      pointerId = event.pointerId;
      handlers.onPointerDown(wrap(event));
      view?.addEventListener('pointermove', onWindowMove, true);
      view?.addEventListener('pointerup', onWindowUp, true);
      view?.addEventListener('pointercancel', onWindowCancel, true);
    };

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const hit = (typeof event.composedPath === 'function' ? event.composedPath()[0] : null) ?? event.target;
      if (isCommentUiTarget(hit)) return;
      if (hit === root && isOnElementScrollbar(root, event.clientX, event.clientY)) return;
      event.preventDefault();
      event.stopPropagation();
    };

    const onClick = (event: MouseEvent) => {
      if (event.detail === 0) return;
      const hit = (typeof event.composedPath === 'function' ? event.composedPath()[0] : null) ?? event.target;
      if (isCommentUiTarget(hit)) return;
      if (hit === root && isOnElementScrollbar(root, event.clientX, event.clientY)) return;
      event.preventDefault();
      event.stopPropagation();
    };

    root.addEventListener('pointerdown', onPointerDown, true);
    root.addEventListener('mousedown', onMouseDown, true);
    root.addEventListener('click', onClick, true);
    return () => {
      const active = activeHandlers;
      detachDrag();
      active?.onPointerCancel({} as React.PointerEvent<HTMLElement>);
      root.removeEventListener('pointerdown', onPointerDown, true);
      root.removeEventListener('mousedown', onMouseDown, true);
      root.removeEventListener('click', onClick, true);
    };
  }, [root, commenting, hasExplicitPagePins]);

  if (!root || hasExplicitPagePins) return null;
  return createPortal(<ShownCommentPins controller={controller} anchorKey={null} capture={false} surfaceSize={surfaceSize} />, root);
}

// ---------------------------------------------------------------------------
// Tool bar
// ---------------------------------------------------------------------------

export interface CommentToolBarProps {
  controller: CommentController;
  /**
   * The key that shows and hides the tool bar. Default 'c' (SPC-118), registered as a Notis key while the tool bar is
   * mounted, so it wins over Notis's own C (new chat) on this page. False: no key, the Space toggles
   * `controller.setToolBar` itself.
   */
  toggleKey?: KeySpec | false;
  /** Always show the bar (it then has no close button). Default: shown while `controller.toolBar` is on. */
  pinned?: boolean;
  /**
   * 'overlay' (default): the bar floats over the top left of its positioned parent (the page card), with an inset, and
   * never moves the content below it. At phone width (480 px or less) it sits just above the card instead, and the
   * card moves down by the bar's height to make that room, so it never covers the card or its pins; there it draws in
   * the layer root (as menus do), so no parent that clips its overflow hides it (SPC-464). 'inline': it sits in the
   * flow where the Space puts it.
   */
  place?: 'overlay' | 'inline';
  className?: string;
}

/**
 * The comment tool bar on the page (SPC-118): one button per mode the Space offers (`controller.modes`). A mode shows
 * "Point at something to comment" (or its own hint) until you point; Escape cancels. C shows and hides it. Put it where
 * the Space wants it on the page; it draws nothing while the host shows no comments.
 */
export function CommentToolBar(props: CommentToolBarProps) {
  return useHostComments() ? <ShownCommentToolBar {...props} /> : null;
}

/** The room the overlay bar's card keeps above itself at phone width: the bar's height and its 8 px gap. */
const TOOL_BAR_ROOM = '--nui-comment-toolbar-room';

/**
 * True when something outside the Space covers the card where the lifted bar stands (the host's Comments or Chat sheet
 * on a phone): the bar is in the layer root, which stacks over the host, so it hides instead of floating over that
 * sheet (SPC-464). The probe is a point just inside the card's top left corner, which the bar never covers (it sits
 * above the card); a hit on the card or on the Space's own layer counts as visible. A card off screen counts as
 * covered. Without `elementFromPoint` (a test DOM) nothing counts as covered.
 */
function cardCovered(card: HTMLElement, rect: DOMRect): boolean {
  const root = card.getRootNode() as Document | ShadowRoot;
  if (typeof root.elementFromPoint !== 'function') return false;
  const view = card.ownerDocument.defaultView;
  const x = rect.left + Math.min(12, rect.width / 2);
  const y = rect.top + Math.min(12, rect.height / 2);
  if (view && (x < 0 || y < 0 || x >= view.innerWidth || y >= view.innerHeight)) return true;
  const hit = root.elementFromPoint(x, y);
  if (!hit) return false;
  return !card.contains(hit) && !hit.closest(`[${LAYER_ROOT_ATTRIBUTE}]`);
}

/** How often the lifted bar checks for a host sheet opening over its card (no event says so). */
const COVER_CHECK_MS = 400;

/**
 * Where the lifted bar goes: fixed, 8 px above the card's top edge (in the room the card keeps), from its left edge
 * and never wider than it. It follows scrolling, resizing and the bar's own size, and hides while the host covers
 * its card.
 */
function useLiftedBarStyle(lifted: boolean, card: HTMLElement | null, bar: HTMLElement | null): CSSProperties | undefined {
  const [style, setStyle] = useState<{ top: number; left: number; maxWidth: number; covered: boolean } | null>(null);
  useIsoLayoutEffect(() => {
    if (!lifted || !card || !bar) { setStyle(null); return undefined; }
    const update = () => {
      const rect = card.getBoundingClientRect();
      const origin = fixedOrigin(bar);
      const next = { top: rect.top - bar.getBoundingClientRect().height - 8 - origin.y, left: rect.left - origin.x,
        maxWidth: rect.width, covered: cardCovered(card, rect) };
      setStyle(current => current && current.top === next.top && current.left === next.left
        && current.maxWidth === next.maxWidth && current.covered === next.covered ? current : next);
    };
    update();
    const view = bar.ownerDocument.defaultView;
    view?.addEventListener('resize', update);
    view?.addEventListener('scroll', update, true);
    const sizes = view && typeof view.ResizeObserver !== 'undefined' ? new view.ResizeObserver(update) : null;
    sizes?.observe(bar);
    sizes?.observe(card);
    const timer = view ? view.setInterval(update, COVER_CHECK_MS) : undefined;
    return () => {
      view?.removeEventListener('resize', update);
      view?.removeEventListener('scroll', update, true);
      sizes?.disconnect();
      if (timer !== undefined) view?.clearInterval(timer);
    };
  }, [lifted, card, bar]);
  if (!lifted) return undefined;
  if (!style) return { visibility: 'hidden' };
  return { top: style.top, left: style.left, maxWidth: style.maxWidth, ...(style.covered ? { visibility: 'hidden' as const } : {}) };
}

/**
 * Tells the overlay bar's card how tall the bar is, as `--nui-comment-toolbar-room`. At phone width the stylesheet
 * puts the bar above the card and moves the card down by that much (toolkit.css); elsewhere the value is unused. It
 * follows the bar's size (a hint on two lines) and goes when the bar does. The card is the bar's parent, or the
 * parent of the slot the bar left when it draws in the layer root.
 */
function useToolBarRoom(active: boolean, bar: HTMLElement | null, card: HTMLElement | null) {
  useIsoLayoutEffect(() => {
    const parent = active ? card : null;
    if (!bar || !parent) return undefined;
    const measure = () => {
      parent.style.setProperty(TOOL_BAR_ROOM, `${Math.ceil(bar.getBoundingClientRect().height) + 8}px`);
    };
    measure();
    const view = bar.ownerDocument.defaultView;
    const sizes = view && typeof view.ResizeObserver !== 'undefined' ? new view.ResizeObserver(measure) : null;
    sizes?.observe(bar);
    return () => {
      sizes?.disconnect();
      parent.style.removeProperty(TOOL_BAR_ROOM);
    };
  }, [active, bar, card]);
}

/** A mounted comment tool bar that takes its toggle key, with the owner (Space or retained view) it draws in. */
interface ToolBarTaker { owner: string; label: Words; takes(): boolean; toggle(): void }

/**
 * One registration of a toggle key for every comment tool bar mounted on an engine (SPC-491). The key is one Notis
 * keeps (C), so it registers as Notis, and two tool bars on screen at once (a page and the one it opens, a retained
 * view) would clash: the one key toggles the newest tool bar whose Space or view is on screen.
 */
interface ToolBarKeySlot { takers: ToolBarTaker[]; unregister: (() => void) | null }
const TOOL_BAR_KEYS = new WeakMap<KeyboardEngineCore, Map<string, ToolBarKeySlot>>();

function useToolBarKey(key: string | false | undefined, taker: ToolBarTaker): void {
  const core = useEngineCore();
  const owner = useShortcutOwner();
  const ref = useRef(taker);
  ref.current = { ...taker, owner };
  useEffect(() => {
    if (!key) return undefined;
    const byKey = TOOL_BAR_KEYS.get(core) ?? new Map<string, ToolBarKeySlot>();
    TOOL_BAR_KEYS.set(core, byKey);
    const slot: ToolBarKeySlot = byKey.get(key) ?? { takers: [], unregister: null };
    byKey.set(key, slot);
    const mine: ToolBarTaker = {
      get owner() { return ref.current.owner; },
      get label() { return ref.current.label; },
      takes: () => ref.current.takes(),
      toggle: () => ref.current.toggle(),
    };
    slot.takers.push(mine);
    const pick = () => [...slot.takers].reverse()
      .find(item => core.registry.isOwnerAvailable(item.owner) && item.takes()) ?? null;
    if (!slot.unregister) {
      slot.unregister = core.register({
        id: 'comments.toolbar', keys: key, scope: 'route', owner: 'notis',
        get label() { return (pick() ?? slot.takers[slot.takers.length - 1] ?? mine).label; },
        when: () => pick() != null,
        run: () => {
          const taker = pick();
          if (!taker) return false;
          taker.toggle();
          return true;
        },
      }, 'notis');
    }
    return () => {
      slot.takers = slot.takers.filter(item => item !== mine);
      if (!slot.takers.length) {
        slot.unregister?.();
        slot.unregister = null;
        byKey.delete(key);
      }
    };
  }, [core, key]);
}

function ShownCommentToolBar({ controller, toggleKey = 'c', pinned = false, place = 'overlay', className }: CommentToolBarProps) {
  const shown = pinned || controller.toolBar;
  const { setToolBar, cancelMode, modes } = controller;
  useToolBarKey(!pinned && toggleKey, {
    owner: '', label: controller.words.toggleToolBar,
    takes: () => modes.length > 0,
    toggle: () => {
      if (controller.toolBar) { cancelMode(); setToolBar(false); } else setToolBar(true);
    },
  });
  // Escape closes the bar once no mode waits (the mode's own Escape runs first).
  useEscapeLayer('comments.toolbar', () => { setToolBar(false); return true; },
    { priority: ESCAPE_PRIORITY.selection, enabled: shown && !pinned && controller.commentMode == null });
  const visible = shown && modes.length > 0;
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [slot, setSlot] = useState<HTMLSpanElement | null>(null);
  // At phone width the overlay bar sits outside its card, where a parent that clips its overflow would hide it: it
  // draws in the layer root instead, and an empty slot in the card keeps its room (SPC-464).
  const lifted = usePhoneWidth(visible && place === 'overlay');
  const card = lifted ? slot?.parentElement ?? null : bar?.parentElement ?? null;
  useToolBarRoom(visible && place === 'overlay', bar, card);
  const liftedStyle = useLiftedBarStyle(lifted, card, bar);
  const pinnedLayer = usePinnedLayerRoot();
  if (!visible) return null;
  const mode = controller.commentMode;
  const idle = commentIdleHint(controller);
  const toolBar = (
    <div ref={setBar} className={cx('nui-comment-toolbar', className)} role="toolbar" aria-label={controller.say('toolBar')}
      data-mode={mode ?? undefined} data-place={place} data-lifted={lifted ? '' : undefined} style={liftedStyle}>
      {modes.map(item => {
        const label = controller.say(COMMENT_MODE_WORD[item]);
        return (
          <Tooltip key={item} label={label}>
            <button type="button" className="nui-comment-tool" data-mode={item} aria-label={label}
              aria-pressed={mode === item}
              onClick={() => { if (mode === item) cancelMode(); else controller.startMode(item); }}>
              <Icon name={COMMENT_MODE_ICON[item]} />
            </button>
          </Tooltip>
        );
      })}
      {mode && mode !== 'page' && mode !== 'time' ? (
        <CommentModeHint controller={controller} className="nui-comment-toolbar-hint" />
      ) : !mode && idle ? (
        <span className="nui-comment-toolbar-hint" data-idle="">{controller.say(idle)}</span>
      ) : null}
      {pinned ? null : (
        <Tooltip label={controller.say('closeToolBar')} keys={toggleKey || undefined}>
          <button type="button" className="nui-comment-tool" data-part="close" aria-label={controller.say('closeToolBar')}
            onClick={() => { cancelMode(); setToolBar(false); }}>
            <Icon name="x" />
          </button>
        </Tooltip>
      )}
    </div>
  );
  if (!lifted) return toolBar;
  const layer = pinnedLayer ?? (slot ? findLayerRoot(slot) : null);
  return (
    <>
      <span ref={setSlot} className="nui-comment-toolbar-slot" data-place="overlay" aria-hidden="true" />
      {layer ? createPortal(toolBar, layer) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Pane
// ---------------------------------------------------------------------------

export interface CommentPaneProps extends CommentListOptions {
  draftFocusToken?: number;
  controller: CommentController;
  /** The heading. Default "Comments". */
  title?: string;
  /**
   * @deprecated No effect. The pane has no Copy changes and no "..." on any surface (Flo, 2026-12-07); a Space that
   * copies changes does it from a button of its own (`controller.copyChanges`).
   */
  showCopy?: boolean;
  className?: string;
}

export const CommentPane = markHostPane(function CommentPane(props: CommentPaneProps) {
  const { controller } = props;
  // What the host reads: the threads (its waiting count) and the new comment (it opens the panel for it).
  const target = useHostCommentSource('pins', controller, { title: props.title },
    [controller.threads, controller.draftPin, controller.threadKey, controller.commentMode]);
  // A host that draws panes itself keeps this one's elements when a new version of the view replaces this view.
  const key = useHandedPaneKey(controller, 'pins');
  const body = <CommentPaneBody {...props} />;
  const hosted = usePaneOutlet(target, key, body, !controller.loading);
  return (
    <>
      <CommentPageOverlay controller={controller} />
      {target && !hosted ? createPortal(body, target) : null}
    </>
  );
});

function CommentPaneBody({ controller, title, className, order, groupBy, groupHeadings, draftFocusToken }: CommentPaneProps) {
  const rootRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useThreadScroller(controller, scrollRef);
  const heading = title ?? controller.say('comments');
  const { visibleThreads, draftPin, filter, statusFilter, waitingFilter } = controller;
  const emptyTitle = controller.threadView === 'running' ? controller.say('emptyRunning')
    : controller.threadView === 'later' ? controller.say('emptyLater')
    : waitingFilter ? controller.say('emptyWaiting') : statusFilter === 'done' ? controller.say('emptyResolved')
    : filter === 'anchor' ? controller.say('emptyAnchor') : controller.say('emptyAll');
  // The hint shows only on an empty list of open comments, where the Space takes comments on words.
  const emptyHint = (controller.threadView === 'all') && controller.modes.includes('text');
  usePaneFocusKeeper(rootRef, visibleThreads);
  const run = useReviewRunPane({ controller, rootRef, threads: controller.threads, drafting: Boolean(draftPin), asking: commentWaitingChoices });
  useNextCardComesIntoPlace(rootRef, `${controller.filter}|${controller.statusFilter}|${controller.threadView}|${controller.anchorKey ?? ''}`);

  return (
    <CommentPaneKeys controller={controller} rootRef={rootRef}>
      <aside ref={rootRef} className={cx('nui-comment-pane', className)} aria-label={heading} {...run.attrs}>
        <CommentPaneBar controller={controller} rootRef={rootRef} runCount={run.count} />

        {/* The pane scrolls its own list; the toast below stays at the bottom of what shows (C7). */}
        <div ref={scrollRef} className="nui-comment-pane-scroll" data-comment-scroll="">
        {draftPin ? <NewCommentBox controller={controller} focusToken={draftFocusToken} /> : controller.commentMode ? (
          <div className="nui-comment-start"><CommentModeHint controller={controller} /></div>
        ) : null}

        {visibleThreads.length ? (
          <CommentThreadList controller={controller} threads={visibleThreads} order={order} groupBy={groupBy} groupHeadings={groupHeadings}>
            {thread => (
              <CommentThreadCard key={thread.root.recordKey} controller={controller} thread={thread}
                showAnchor={filter === 'all'} />
            )}
          </CommentThreadList>
        ) : draftPin ? null : controller.loading || controller.loadingMore ? (
          <CommentListLoading controller={controller} />
        // Older Done threads are left to read: the list's end below reads them, and "No comments" waits for the last.
        ) : controller.hasMore || (run.running && run.count !== null) ? null : (
          // In a review run the host says what the empty list means (the next page, or "All caught up").
          <EmptyState className="nui-comment-empty" icon="chat-circle-text" title={emptyTitle}
            body={emptyHint ? controller.say('selectToComment') : undefined} />
        )}
        {/* Older Done threads are read a page at a time, as the end of the list comes into view. */}
        {controller.hasMore && !draftPin && (visibleThreads.length || !controller.loadingMore)
          ? <CommentListMore controller={controller} /> : null}
        {/* What the host adds after the last card (the review run's next page). */}
        {draftPin ? null : <slot name="after-list" />}
        </div>

        {/* The review run's bar when no card is selected (a page's last one was marked Done): the selected card holds it. */}
        <slot name="run-bar" />
        <ActionToast toast={controller.toaster.toast} onUndo={() => void controller.toaster.undo()}
          onDismiss={controller.toaster.dismiss} />
      </aside>
    </CommentPaneKeys>
  );
}
