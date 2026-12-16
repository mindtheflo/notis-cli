/**
 * Comments on a passage of a page's text (pure; no React). A thread can sit on words (a subject, a Markdown body, any
 * text of the page) instead of a pin: the comment keeps the quoted words, a few words before and after them, and the
 * field they are in when the Space names one (`field`). The quote is found again in the text as it is now, white
 * space ignored, the surrounding words telling apart several matches; when the quoted words are gone the thread reads
 * Passage changed (it stays open with its old quote).
 */

import type { Words } from '../../words';

/** The words a thread sits on, with the words around them. */
export interface TextPassage { quote: string; prefix: string; suffix: string }
/** A passage in one field of the record. */
export interface PassageAnchor extends TextPassage { field: string }

/** A text property comments can sit on. */
export interface PassageField {
  /** The Space's own name for the field (`subject`, `bodyEn`). */
  key: string;
  /** Its name in the pane, above each quote. */
  label: Words;
  /** Fields shown together, such as one language. The pane lists the threads of the group on screen. */
  group?: string;
  /** The value is Markdown: Text changed and the reading order look at its words, not its syntax. */
  markdown?: boolean;
}

/**
 * The Space page's selection bar hands a selection in a Space's own commentable rich text to that text with this DOM
 * event (detail: `{ range }`), so one bar shows Cite and Comment together and the text draws no button of its own.
 */
export const PASSAGE_COMMENT_EVENT = 'notis-passage-comment';
/** On the Space page root while its selection bar takes comments: own rich text then leaves Comment to the bar. */
export const SELECTION_BAR_COMMENTS_ATTR = 'data-notis-bar-comments';

/** Characters kept before and after a quote. */
export const PASSAGE_CONTEXT = 40;
/** The longest quote kept. */
export const PASSAGE_MAX_QUOTE = 1000;

const collapse = (value: string) => value.replace(/\s+/g, ' ');
const squeeze = (value: string) => value.replace(/\s+/g, '');

/** A selection can span messages, but the context on each side ends at that message's edge. */
function contextBounds(text: string, start: number, end: number, boundaries?: readonly number[]) {
  let from = 0;
  for (const offset of boundaries ?? []) {
    if (offset <= start) from = offset;
    if (offset >= end) return { from, to: offset };
  }
  return { from, to: text.length };
}

/**
 * Finds a passage in `text`, white space ignored (line breaks and block gaps move with edits). With several matches,
 * the one whose surrounding words best match the stored prefix and suffix. Offsets in `text`, or null when the quoted
 * words are gone. A partial transcript must match all saved context: the real quote might not be loaded yet.
 */
export function locatePassage(text: string, passage: TextPassage, options: {
  requireContext?: boolean; boundaries?: readonly number[];
} = {}): { start: number; end: number } | null {
  const quote = squeeze(passage.quote);
  if (!quote) return null;
  const at: number[] = [];
  let flat = '';
  for (let i = 0; i < text.length; i += 1) if (!/\s/.test(text[i]!)) { at.push(i); flat += text[i]; }
  const before = squeeze(passage.prefix);
  const after = squeeze(passage.suffix);
  let best = -1;
  let bestScore = -1;
  for (let k = flat.indexOf(quote); k !== -1; k = flat.indexOf(quote, k + 1)) {
    const end = k + quote.length;
    if (options.requireContext) {
      const left = k - before.length;
      const right = end + after.length;
      if (left < 0 || !flat.startsWith(before, left) || !flat.startsWith(after, end)) continue;
      const { from, to } = contextBounds(text, at[k]!, at[end - 1]! + 1, options.boundaries);
      if (at[left]! < from || at[right - 1]! >= to) continue;
      // Short context (including an empty side) reached the message edge. A longer message may
      // repeat the entire original sentence. Check the neighbouring non-space characters too.
      if (passage.prefix.length < PASSAGE_CONTEXT && left > 0 && at[left - 1]! >= from) continue;
      if (passage.suffix.length < PASSAGE_CONTEXT && right < flat.length && at[right]! < to) continue;
      return { start: at[k]!, end: at[end - 1]! + 1 };
    }
    let score = 0;
    while (score < before.length && k - 1 - score >= 0 && flat[k - 1 - score] === before[before.length - 1 - score]) score += 1;
    let tail = 0;
    while (tail < after.length && end + tail < flat.length && flat[end + tail] === after[tail]) tail += 1;
    if (score + tail > bestScore) { best = k; bestScore = score + tail; }
  }
  if (best < 0) return null;
  return { start: at[best]!, end: at[best + quote.length - 1]! + 1 };
}

/** The passage between two offsets of `text`, with its prefix and suffix; null when only white space is selected. */
export function passageAt(text: string, start: number, end: number, boundaries?: readonly number[]): TextPassage | null {
  const selected = collapse(text.slice(start, end)).trim();
  const quote = selected.slice(0, PASSAGE_MAX_QUOTE);
  if (!quote) return null;
  // Strict transcript lookup checks the words immediately after the saved (possibly shortened) quote.
  let quoteEnd = end;
  if (boundaries && selected.length > quote.length) {
    let remaining = squeeze(quote).length;
    quoteEnd = start;
    while (quoteEnd < end && remaining > 0) {
      if (!/\s/.test(text[quoteEnd]!)) remaining -= 1;
      quoteEnd += 1;
    }
  }
  // Only short transcript context proves a message edge. Collapse white space before capping it
  // so a long gap within the message cannot manufacture an empty prefix or suffix.
  const { from, to } = boundaries ? contextBounds(text, start, quoteEnd, boundaries)
    : { from: Math.max(0, start - PASSAGE_CONTEXT * 2), to: quoteEnd + PASSAGE_CONTEXT * 2 };
  const prefix = collapse(text.slice(from, start)).trimStart().slice(-PASSAGE_CONTEXT);
  const suffix = collapse(text.slice(quoteEnd, to)).trimEnd().slice(0, PASSAGE_CONTEXT);
  return { quote, prefix, suffix };
}

/** The words a reader sees in Markdown source: link and image targets, HTML tags and markup characters left out. */
export function markdownReadableText(source: string): string {
  return source
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*_`#>|~\\]/g, '');
}

/**
 * Where a passage starts in a field's value, or null when its words are no longer there. For Markdown the words are
 * looked for in what a reader sees (the offset is then proportional), then in the source itself.
 */
export function passageOffset(value: string, passage: TextPassage, markdown = false): number | null {
  if (!markdown) return locatePassage(value, passage)?.start ?? null;
  const words = markdownReadableText(value);
  const hit = locatePassage(words, passage);
  if (hit) return Math.round((hit.start / Math.max(1, words.length)) * value.length);
  return locatePassage(value, passage)?.start ?? null;
}
