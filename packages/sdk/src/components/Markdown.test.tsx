import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { Markdown } from './Markdown';

test('keepLineBreaks keeps each typed line break, as a thread message shows it', () => {
  const html = renderToStaticMarkup(<Markdown keepLineBreaks value={'First line\nSecond line\n\n- **one**\n- two'} />);
  assert.match(html, /<p>First line<br\/>\s*Second line<\/p>/);
  assert.match(html, /<li><strong>one<\/strong><\/li>/);
});

test('keepLineBreaks leaves code blocks as typed', () => {
  const html = renderToStaticMarkup(<Markdown keepLineBreaks value={'```\na\nb\n```'} />);
  assert.match(html, /<code>a\nb\n<\/code>/);
  assert.doesNotMatch(html, /<br\/>/);
});

test('without keepLineBreaks a paragraph joins its lines (Markdown default)', () => {
  const html = renderToStaticMarkup(<Markdown value={'First line\nSecond line'} />);
  assert.doesNotMatch(html, /<br\/>/);
});
