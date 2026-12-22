# View authoring

A record opens in its database's one main view. Take links from write results
or `LOCAL_NOTIS_FIND_VIEWS`, never by joining labels.

## Start and index

```bash
notis spaces init "Notes" ./notes --database-key notes --path notes
notis spaces build ./notes --space collection
```

`init` is local only; for an existing Space, pull its exact ID and keep its lock.
The root `notis.config.ts` maps each Space key to its definition file
(`defineSpaces({ spaces: { notes: { definition: 'spaces/notes/space.config.ts' } } })`
from `@notis/sdk/config`); `entry` is relative to that file. A container has
children but no page.

## A complete view declaration

The `notes` resource must resolve to this installation's native database.

```ts
import { defineSpace } from '@notis/sdk/config';

export default defineSpace({
  specVersion: 2,
  name: 'Notes',
  icon: 'phosphor:notebook',
  path: 'notes',
  description: 'Browse notes and open one with its files.',
  readableContext: 'The note parameter opens one note. The list shows all notes available through this Space.',
  entry: './view.tsx',
  resources: { notes: { kind: 'database', key: 'notes' } },
  collection: { database: 'notes', titleProperty: 'title' },
  params: {
    note: { type: 'record', database: 'notes', main: true,
      description: 'The note to open beside the list.' },
  },
  shows: { notes: { database: 'notes', where: {}, open: 'note' } },
  memory: { markdown: true, attachments: true, screenshot: false, snapshots: [] },
  actions: {
    read: {
      tool: 'LOCAL_NOTIS_DATABASE_QUERY',
      inputs: { type: 'object', additionalProperties: false,
        required: ['request'], properties: { request: {
          type: 'object', additionalProperties: false,
          required: ['filter', 'page_size', 'include_content'],
          properties: {
            filter: { type: 'object', additionalProperties: false,
              required: ['field', 'op', 'value'], properties: {
                field: { type: 'object', additionalProperties: false,
                  required: ['column'], properties: { column: { const: 'record_key' } } },
                op: { const: 'equals' }, value: { type: 'string', format: 'uuid' },
              } },
            page_size: { const: 1 }, include_content: { const: true },
          },
        } } },
      arguments: { database_id: { $asset: 'notes' }, request: { $input: 'request' } },
    },
  },
});
```

`read` is pinned to one record; `shows.notes` owns the list. A Site also needs,
per listed database, a `read` action whose `filter` is a `const` equal to the
list's `where` plus the list's paging (`site_list_action_required` otherwise).
Anyone with the Site link can call it, so never leave `filter` open on a
database holding more than the Site shows.

## Records in the sidebar

`collection` lists records as sidebar rows. Use it only for short lists people
navigate like pages (folders, chapters); records that keep coming (leads,
tickets, logs) belong in the view through `shows`.

Sidebar options on `collection` (none affect pinned record Sites):
- `where`: fixed native filter narrowing which records appear in the sidebar.
- `groupBy`: property name or `{ property, groups?, param?, ungroupedLabel? }` on one `select` or `status` property to organize sidebar rows into folders. Clicking a folder with `group.params` (or `groupBy.param`) opens the root view with those params; declared `groups` stay visible when empty, while automatic schema folders appear when they have matching rows.
- `openChildSpace: true`: promotes any record that owns exactly one child Space into a single 1-level sidebar row that opens that child Space directly instead of nesting it under the record.

## Write the view

A list beside a reader is one `ListReader`:

```tsx
import { DocumentPage, useAction, useNotisRuntime, useShown } from '@notis/sdk';
import { ListReader, Row } from '@notis/sdk/ui';

type Note = { record_key: string; title: string; updated_at: string };
const keys = (items: Note[]) => ({ record_keys: items.map((n) => n.record_key) });
const copy = { en: { search: 'Search notes' }, fr: { search: 'Rechercher des notes' } };

export default function Notes() {
  const t = copy[useNotisRuntime()?.context.locale === 'fr' ? 'fr' : 'en'];
  const notes = useShown<Note>('notes', { allPages: true });
  const archive = useAction('archive_notes');
  const pin = useAction('pin_notes');
  return (
    <ListReader
      label={{ en: 'Notes', fr: 'Notes' }}
      items={notes.data?.rows ?? []}
      getId={(n) => n.record_key}
      openParam="note"
      search={{ placeholder: t.search,
        match: (n, query) => n.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()) }}
      row={(n) => <Row title={n.title} time={n.updated_at} />}
      readerLabel={(n) => n.title}
      crumbLabel={(n) => n.title}
      reader={(n) => <DocumentPage recordKey={n.record_key} />}
      actions={[
        { id: 'archive', run: (items) => archive.call(keys(items)) },
        { id: 'pin', key: 'shift+p', label: { en: 'Pin', fr: 'Épingler' },
          run: (items) => pin.call(keys(items)) },
      ]}
    />
  );
}
```

Keys, selection, the `?` sheet, open modes, the phone layout and Archive's words
come with it; `openParam` keeps the open note in the link. Add `tabs` for real
saved filters and `create` for a "+".

## A view of your own

When no piece fits, write the layout on the hooks and blocks:

```tsx
import { useShown, ViewSkeleton } from '@notis/sdk';
import { Button, EmptyState, Notice, Section, useShortcut } from '@notis/sdk/ui';
import { useState } from 'react';

type Flashcard = { record_key: string; front: string; back: string };
const words = {
  flip: { en: 'Show answer', fr: 'Voir la réponse' },
  next: { en: 'Next card', fr: 'Carte suivante' },
  done: { en: 'Every card is reviewed', fr: 'Toutes les cartes sont revues' },
  loading: { en: 'Loading cards', fr: 'Chargement des cartes' },
};

export default function Practice() {
  const cards = useShown<Flashcard>('due', { allPages: true });
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const rows = cards.data?.rows ?? [];
  const card = rows[index];
  const next = () => { setFlipped(false); setIndex((i) => i + 1); };
  useShortcut({ id: 'practice.flip', keys: 'f', scope: 'route', label: words.flip, run: () => setFlipped(true) });
  useShortcut({ id: 'practice.next', keys: 'arrowright', scope: 'route', label: words.next, run: next });

  if (cards.error && !cards.hasData) return <Notice tone="danger" onRetry={() => void cards.refetch()}>{cards.error.message}</Notice>;
  if (!cards.hasData) return <ViewSkeleton variant="detail" label={words.loading} />;
  if (!card) return <EmptyState title={words.done} />;
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-8 p-6">
      <Section kind="data" meta={`${index + 1} / ${rows.length}`} className="w-full max-w-xl">
        <p className="text-3xl font-medium text-foreground">{card.front}</p>
        {flipped && <p className="mt-6 text-xl text-muted-foreground">{card.back}</p>}
      </Section>
      <Button variant="primary" onClick={flipped ? next : () => setFlipped(true)}>{flipped ? words.next : words.flip}</Button>
    </div>
  );
}
```

The host still gives it the top bar, the `?` sheet, themes and the phone frame.
Keep hooks unconditional; split conditional branches into components.

## Params and declared lists

- Param types: `record`, `enum`, `text`, `number`, `date`, `boolean`, each
  described; a required param has no default. A record param names a declared
  database, has no default, and `main: true` claims its main view.
- One optional record param may declare `page: {where}` (fixed values over
  `record_key`, `file_type`, `title`, select, status or checkbox) so a matching
  saved HTML page or report opens full screen (Record pages in
  `docs/notis-spaces-platform.md`).
- `path`: lowercase words, up to four segments, no IDs or credentials.
- `shows` is `{database, where, open?}`; `where` is the native filter `useShown`
  runs (`{field: {property}, op, value}` in `and`/`or` groups).
- `in` matches any of up to 500 record keys or 100 select/status options:
  `{field: {property: 'Stage'}, op: 'in', value: ['Lead', 'Won']}`, never an
  `or` of `equals`. Each value counts toward 200 conditions; an empty list
  matches no row.
- `properties: [{property: 'Name'}]` trims returned fields. For "how many", use
  `useNativeCount` ([SDK](sdk.md#records-and-declared-reads)), never a list paged
  to the end.
- `when: 'late'` applies a condition only while that boolean param is true.
  `tasksViewFilter` pairs with `tasksViewParams`; bind them to the real schema.
- `value: '{project}'` binds a record param; `{project.Status}` reads its property.
- Keep each application's real option names; inspect its schema rather than
  copying labels.

## Create a database in the same release

```ts
resources: {
  notes: { kind: 'database', create: {
    name: 'Notes',
    schema: {
      schema_version: 1, value_encoding_version: 1, coercion_version: 1,
      title_property_id: 'title', property_order: ['title'],
      properties: { title: { id: 'title', name: 'Name', kind: 'title',
        storage_family: 'textish', description: '', order: 0, config: {} } },
    },
  } },
},
```

With a `main: true` record param over `notes`, promotion creates the database,
link, main view, optional fictional `starterRows` and source atomically. Later
schema edits use native database tools.

## 3D and canvas

A view shares the page with the rest of Notis: a heavy 3D scene can close the
whole tab, on a phone first.

- **One renderer per view.** Several models on a page show a still picture each,
  and the one on screen borrows the single canvas. Never one `WebGLRenderer`
  per item.
- **Book each frame once.** Draw on change and stop when nothing moves. In a
  render function, keep the pending frame's id set until its end: controls such
  as `OrbitControls` raise `change` inside `update()`, and booking there and
  again at the end doubles the work every frame.
- **Size it.** Pixel ratio at most 2, no `preserveDrawingBuffer`, textures no
  larger than they show (2048 px at most).
- **Let go.** On unmount cancel the frame, dispose geometries, materials,
  textures and render targets, then `renderer.dispose()` and
  `renderer.forceContextLoss()`. Release it too once out of view for a few
  seconds.
- **Expect to lose it.** Notis lets go of 3D canvases out of sight when the
  device is short of memory, and gives them back empty. On
  `webglcontextrestored`, rebuild render targets (an environment map from
  `PMREMGenerator` is one) and draw again, also in a view that draws on change. When WebGL
  is missing, show the still.
- **Keep pictures small.** Imported images are embedded in the view's code and
  load before it shows: AVIF or WebP at the size shown, a few MB in all. Larger
  sets belong in a database files property.

## Rendering and memory

Choose [memory](memory.md) deliberately. `chrome: 'hidden'` is for full-screen
presentations (hidden from sidebars, reachable by link). Optional
`markdown: './markdown.ts'` exports a pure function of `{params, shown}`
describing this view. Fixture success does not prove live permissions or data.
