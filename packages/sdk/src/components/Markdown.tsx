'use client';

import type { AnchorHTMLAttributes, ReactElement, TableHTMLAttributes } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

export interface MarkdownProps {
  /** Markdown source to render. */
  value: string;
  /** Typography scale. 'sm' suits dense surfaces (cards, list rows). */
  size?: 'sm' | 'base';
  className?: string;
  /** Per-element overrides, passed through to react-markdown. */
  components?: Components;
  /**
   * Each line break of the text is kept, as a person typed it (a comment, a message), instead of joining the lines of a
   * paragraph. Code keeps its own text.
   */
  keepLineBreaks?: boolean;
}

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
}

function splitLineBreaks(node: MarkdownNode): void {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    if (child.type !== 'text' || !child.value?.includes('\n')) {
      splitLineBreaks(child);
      return [child];
    }
    return child.value.split(/[ \t]*\r?\n[ \t]*/).flatMap((value, index) => [
      ...(index > 0 ? [{ type: 'break' }] : []),
      ...(value ? [{ type: 'text', value }] : []),
    ]);
  });
}

/** The remark plugin behind `keepLineBreaks`: each line break in a paragraph's text becomes a real break. */
export function remarkKeepLineBreaks() {
  return (tree: MarkdownNode) => splitLineBreaks(tree);
}

const PLUGINS = [remarkGfm];
const PLUGINS_WITH_BREAKS = [remarkGfm, remarkKeepLineBreaks];

function MarkdownLink({
  href,
  children,
  node: _node,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) {
  const isExternal = typeof href === 'string' && /^https?:\/\//i.test(href);
  return (
    <a
      href={href}
      {...(isExternal ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
      {...rest}
    >
      {children}
    </a>
  );
}

/** A table in a scroll box of its own, so a wide table scrolls sideways on a phone instead of the page (C17). */
function MarkdownTable({ node: _node, ...rest }: TableHTMLAttributes<HTMLTableElement> & { node?: unknown }) {
  return <div className="notis-markdown-table"><table {...rest} /></div>;
}

const defaultComponents: Components = {
  a: MarkdownLink,
  table: MarkdownTable,
};

/**
 * Renders a markdown value with Notis typography. Markdown is a value type:
 * use this anywhere markdown appears (document content, database fields,
 * generated text). Styling comes from `.notis-markdown` rules in the SDK
 * stylesheet and follows the portal theme variables.
 */
export function Markdown({ value, size = 'base', className, components, keepLineBreaks = false }: MarkdownProps): ReactElement {
  const classes = ['notis-markdown', size === 'sm' ? 'notis-markdown--sm' : null, className]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes}>
      <ReactMarkdown
        remarkPlugins={keepLineBreaks ? PLUGINS_WITH_BREAKS : PLUGINS}
        components={components ? { ...defaultComponents, ...components } : defaultComponents}
      >
        {value}
      </ReactMarkdown>
    </div>
  );
}
