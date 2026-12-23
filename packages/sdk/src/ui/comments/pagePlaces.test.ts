import '../testDom';
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

import { commentRow } from '../../../design-system/runtime/memoryComments';
import { commentFromRow, commentThreads, type CommentThread } from './commentModel';
import { compareRememberedPlace, rememberPagePlaces, resetPagePlacesForTests } from './pagePlaces';

/** Text comments written a minute apart: `a` the oldest. */
function threads(...ids: string[]): CommentThread[] {
  const all = ['a', 'b', 'c', 'd', 'e', 'f'];
  return commentThreads(ids.map(id => commentFromRow(commentRow({
    id, page_key: 'p', mode: 'text', quote: `words ${id}`, body: id, created_at: `2026-12-20T10:0${all.indexOf(id)}:00.000Z`,
  }))), []);
}
const ordered = (...ids: string[]) => threads(...ids).sort(compareRememberedPlace).map(thread => thread.root.recordKey).join('');

beforeEach(() => resetPagePlacesForTests());

test('a list away from the page reads in the order the page showed, not by date (SPC-4840)', () => {
  assert.equal(ordered('c', 'a', 'b'), 'abc', 'a page never seen: from its first comment');
  rememberPagePlaces(['c', 'a', 'b']);
  assert.equal(ordered('a', 'b', 'c'), 'cab');
  resetPagePlacesForTests({ stored: false });
  assert.equal(ordered('a', 'b', 'c'), 'cab', 'kept after a reload');
  assert.equal(ordered('d', 'a', 'c'), 'cad', 'one never seen comes after the ones that were');
});

test('a page that lists a part of its comments keeps their places among the others', () => {
  rememberPagePlaces(['d', 'b', 'a', 'c']);
  rememberPagePlaces(['b', 'c']);
  assert.equal(ordered('a', 'b', 'c', 'd'), 'dbac', 'the same order, seen in part');
  rememberPagePlaces(['b', 'e', 'c']);
  assert.equal(ordered('a', 'b', 'c', 'd', 'e'), 'dbeac', 'a new one goes right after the one before it');
  rememberPagePlaces(['c', 'b']);
  assert.equal(ordered('b', 'c'), 'cb', 'words moved on the page: the two trade places');
  rememberPagePlaces(['f', 'd']);
  assert.equal(ordered('d', 'f'), 'fd', 'a new first one');
});

test('a comment on the whole page comes first, as on the page', () => {
  rememberPagePlaces(['b', 'a']);
  const [page] = commentThreads([commentFromRow(commentRow({ id: 'w', page_key: 'p', mode: 'page', body: 'w', created_at: '2026-12-20T11:00:00.000Z' }))], []);
  assert.deepEqual([...threads('a', 'b'), page!].sort(compareRememberedPlace).map(thread => thread.root.recordKey), ['w', 'b', 'a']);
});
