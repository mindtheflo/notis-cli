# Comments in Space views

Every Space page has comments, stored by Notis and listed in the host Comments
panel; selected words offer Cite and Comment with no code. Never create a
Comments database or comment rows, or build your own comment box: where comments
are off (Sites, links, previews) every comment piece renders nothing.

How agents read, write, ask, reply to and monitor comments
(`LOCAL_NOTIS_SPACE_COMMENT_THREADS`, `notis comments`, agent identity) is in
the `notis-work-in-comment` skill (hosted: `notis://docs/notis-work-in-comment`).
A primary agent comments directly; only a legacy orchestrator delegates comment
writes (`orchestrator_comments_refused`).

## Comment pieces

Add code only to anchor comments to something beyond the page's words:

```tsx
const comments = useComments({
  anchors: slides.map(s => ({ id: s.id, recordKey: s.recordKey, order: s.order, title: s.title })),
  anchorKey: slide?.recordKey ?? null,
  words: { anchorLabel: { en: 'Slide {n}', fr: 'Diapo {n}' } },
});
// <CommentPins controller={comments} anchorKey={slide.recordKey} /> over the stage
// <CommentToolBar controller={comments} />  <CommentPane controller={comments} />
```

- `useComments` takes no database, columns or author. `scope` is the record the
  comments belong to; omitted, it uses the open record (or the `main` record
  param), else the Space home.
- Mount `CommentPane` once anywhere: it draws in the host panel, which owns
  authorship, Done, delete, editing, attachments and `comment=` links.
- `modes`: `text`, `point`, `box`, `items` (with `onStartItems`: show your
  picker, then `comments.startItems(anchors)`), `time` (with `currentTime()` in
  seconds), `page`. `CommentToolBar` toggles with C. The pane takes `order`
  (`'newest'` default, `'oldest'`, `'anchor'`, comparator) and `groupBy`;
  `focusKey` defaults to the `comment` view param.

## Space agents that answer comments

```ts
agents: [{ id: 'editor', on: 'comments', event: 'created', thread: 'best_match',
           runtime: 'notis', skill: 'address-feedback', wake: 'all' }]
```

`event`: `created` or `changed`; `wake`: `all` or `sent` (replies to and answers
of its own comments); `thread`: `best_match` or `space`; `runtime`: `notis` or
`cloud_computer`; `skill`: a linked Skill. `on: { database: <alias> }` watches
rows, never comments.
