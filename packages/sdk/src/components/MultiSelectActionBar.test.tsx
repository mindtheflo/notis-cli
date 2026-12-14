import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { MultiSelectActionBar, type MultiSelectAction } from './MultiSelectActionBar';

const actions: MultiSelectAction[] = [
  { id: 'archive', label: 'Archive', shortcut: 'E', onRun: () => {} },
  { id: 'later', label: 'Later', shortcut: 'H', onRun: () => {} },
  { id: 'delete', label: 'Delete', shortcut: '#', destructive: true, onRun: () => {} },
  { id: 'star', label: 'Star', shortcut: 'S', onRun: () => {} },
];

const dividers = (html: string) => html.match(/<span data-notis-bulk-divider=/g)?.length ?? 0;

test('without the new props the bar draws as before: one divider after the count, no clear button', () => {
  const html = renderToStaticMarkup(<MultiSelectActionBar selectedCount={3} actions={actions} onClearSelection={() => {}} />);
  assert.equal(dividers(html), 1);
  assert.doesNotMatch(html, /data-notis-bulk-clear="/);
});

test('separateDestructive sets Delete apart with a divider before it', () => {
  const html = renderToStaticMarkup(<MultiSelectActionBar selectedCount={3} actions={actions} separateDestructive />);
  assert.equal(dividers(html), 2);
  assert.ok(html.indexOf('Later') < html.lastIndexOf('<span data-notis-bulk-divider='));
  assert.ok(html.lastIndexOf('<span data-notis-bulk-divider=') < html.indexOf('Delete'));
});

test('clearLabel shows a named Esc clear button at the end, only when the selection can be cleared', () => {
  const html = renderToStaticMarkup(
    <MultiSelectActionBar selectedCount={3} actions={actions} onClearSelection={() => {}} clearLabel="Clear selection" />,
  );
  assert.match(html, /data-notis-bulk-clear="[^>]*aria-keyshortcuts="Escape"/);
  assert.match(html, /aria-label="Clear selection"/);
  assert.ok(html.indexOf('Star') < html.indexOf('data-notis-bulk-clear="'));
  // While another surface owns Escape, the button still clears on click but no longer advertises Esc.
  const noKey = renderToStaticMarkup(
    <MultiSelectActionBar selectedCount={3} actions={actions} onClearSelection={() => {}} clearLabel="Clear selection" clearKeyHint={false} />,
  );
  assert.match(noKey, /data-notis-bulk-clear="/);
  assert.doesNotMatch(noKey, /aria-keyshortcuts="Escape"/);
  assert.doesNotMatch(noKey, />Esc</);
  const noClear = renderToStaticMarkup(<MultiSelectActionBar selectedCount={3} actions={actions} clearLabel="Clear selection" />);
  assert.doesNotMatch(noClear, /data-notis-bulk-clear="/);
});
