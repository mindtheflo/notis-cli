# SDK reference for Space views

Before writing `verificationFixtures`, read [the fixture contract](fixtures.md):
it holds the list-case format and every required initial-read fixture.

| Import | Holds |
| --- | --- |
| `@notis/sdk` | Data hooks ([Records and declared reads](#records-and-declared-reads)), navigation, host interactions, record components, `ViewSkeleton` |
| `@notis/sdk/ui` | Toolkit pieces and their hooks |
| `@notis/sdk/config` | `defineSpace` and view declarations |
| `@notis/sdk/words` | Action ids, EN and FR words, key specs, `pluralWords` |

`@notis/sdk` and `@notis/sdk/ui` are provided live by the host inside the
Space's Shadow DOM: do not vendor, copy or deep-import them
(`@notis/sdk/src/...`) or import the toolkit stylesheet. Source never holds an
account credential or backend transport. Props live in each piece's types; this
page names what each is for.

## Toolkit pieces

- **Lists**: `ListReader` draws the list chrome from props (`search`, `tabs`,
  `create`, `viewMenu`, `infoLine`, `filters`, `readerActions`, `crumbLabel`,
  `readerLayout`, `renderTile`, `empty`...), with drag-to-select and opt-in
  `reorder`. `Row` (`onPress` + `pressLabel` when alone), `TabRow`,
  `SelectionBar`, `Panels`, `OpenAsMenu`, `Keycap`, `StatusIcon`, `useReorder`.
- **Boards**: `BoardView`, a Kanban over `ListReader`; `onMove` returns an undo.
- **Time and numbers**: `PeriodPicker` with `usePeriod`, `DayPicker`,
  `CalendarView`, `TimelineView`, `Chart`, `StatRow`, `ChartTable`,
  `CalendarHeatmap`, `RenderChartData`, `Meter`, `DataTable`, `formatDuration`
  ([Charts, meters and tables](#charts-meters-and-tables)).
- **Floating**: `Menu`, `Popover`, `Tooltip`, `InfoTip` (explanations; a
  `Tooltip` never shows on touch).
- **Files and pictures**: `AttachmentGallery`, `ImageViewer`.
- **Comments**: `useComments`, `CommentPane`, `CommentPins`,
  `usePassageComments` ([Comments](comments.md)); never a Comments database.
- **Second screen**: `useAudienceScreen` (`open` from the Present press).
- **Blocks**: `Section` (`kind`: `bar`, `stats`, `chart`, `data`, `form`),
  `Badge`, `Button` (`pressed` for one toggle), `ToggleGroup`,
  `SegmentedControl` (a mode switch inside a section), `NativeSelect` (`options`
  with `{ en, fr }` labels; `onChange` gets the value string), `EmptyState`,
  `Notice` (`urgent` only for something to act on now), `Metric`, `FilterChip`,
  `Icon`. Icon names are `ICON_NAMES` from `@notis/sdk/ui`; build refuses an
  unknown name and suggests the closest. For any other icon pass a
  `@phosphor-icons/react` element.
- **Fields**: `EditableFields` / `FieldList` with `FieldRow` and `Field*` controls.
- **Hooks for your own layout**: `useListKeys`, `useSelection`, `useShortcut`,
  `usePanels`, `useOpenMode`, `useActions`, `useLayerRoot`, `useEscapeLayer`,
  `useTopBarTitleLeaf`.

A standard action is an id (`archive`, `complete`, `star`, `later`, `move`,
`assign`, `read`, `delete`...) plus `run`; without `run` it is hidden. `delete`
hides rows while `run` works and restores those returned in `{ failed }`. An own
action is `{ id, label: { en, fr }, icon?, key?, tone?, bulk?, appliesTo?, run }`;
a standard id with a `label` keeps its key, icon and toast.

## Charts, meters and tables

- `Chart`: bars or areas, `stacked`, `horizontal`, `barColor` per row, `domain`;
  series use `--chart-1` to `--chart-5`, so give a sixth its own `color`.
- `Meter`: set `limit` only to a real threshold, never to `max`.
- `DataTable`: read-only rows; `CalendarHeatmap`: days coloured by value.

Give a chart of your own its numbers through `RenderChartData`; the renderer
never reads numbers from SVG or canvas geometry.

### Dates in words

Use `formatLongDay`, `formatDayHeading`, `formatShortDay`, `formatMonthYear`,
`formatDateRange` (never a dash), `weekdayNames(locale, width)` and
`formatDuration(ms, locale, { units, smallest })` with the runtime locale. They
capitalise by default for headings; inside a sentence pass `{ inSentence: true }`
so French keeps weekdays and months in lower case ("Publiée le lundi 9 novembre
2026").

## Records and declared reads

| API | Use |
| --- | --- |
| `useViewParams<typeof definition>()` | Typed declared params; `setParams(changes, {replace?})` changes the view's own state. |
| `useSpaceStorage(key, initial)` | Small interface preferences of this person in this Space, kept by the host on this device: `{ value, set, remove, available }`. Use it instead of `localStorage`. JSON up to 8,192 characters a value, 64 keys. Never rows or secrets. |
| `useShown<Row>(name, options?)` | Run `shows[name]`; `data?.rows`, `data?.schema_revision`, `hasData`, `isFetching`, `error`, `refetch`. |
| `useAction(name)` / `useActionQuery(name, inputs, options?)` | Call or read a declared action. `SpaceActionError` codes: `rate_limited` (no effect; offer a retry), `rate_limited_unconfirmed` (may have applied; do not resend on your own), `read_timeout`. |
| `useNativeMutation(binding, operation)` | One-row write through the declared `LOCAL_NOTIS_DATABASE_INSERT`/`_UPDATE`/`_DELETE` action; `mutate(input, {schemaRevision, requestId})` is optimistic with rollback, one request ID per effect. |
| `useNativeCount(binding, {query?})` | How many rows match, loading none. |
| `useNativeDocuments(binding, {query})` | Rows through the query action. |
| `useNativeDelete(binding)` | `deleteMany` trashes many rows, resolving `{done, failed}`. |
| `useNativeDocumentBody(binding, recordKey, opts)` | Markdown body with revision-checked saves. |
| `useNotis()` | Host resource (`resource.id`), route, ready state. |

Do not copy rows into mount-only state or clear them on error
([loading rules](design.md#loading-empty-and-error)). `ViewSkeleton` shapes are
measured at verify time (other tabs via fixtures' `context.skeletonParams`).

Other reads:

- PostHog: the EXEC tool with exactly `{project_id, query, context, llm_model}`
  and one fixed SELECT, run read-only.
- Supabase: EXECUTE_SQL with only `query`: `/* notis-postgres-read-v4 */` then
  one schema-qualified SELECT, on a server saved as read-only. Through the
  connected Supabase account instead: `SUPABASE_MCP_EXECUTE_SQL` with a fixed
  `project_id` and the `-v6` header.
- Other idempotent reads: `useQuery(key, read, { readOnly: true })` with every
  input in the key. The host caches per account, Space and permission; add no
  module-global or `localStorage` cache of user data.

## Record components

| Component | Purpose |
| --- | --- |
| `<DocumentPage recordKey>` | A record as the main content; the usual `ListReader` `reader`. `share` stays off for report records. |
| `<DocumentEditor recordKey>` / `<RecordProperties>` | Native body and files / properties. |
| `<HtmlFrame recordKey>` | Attached HTML in an opaque-origin sandbox that source cannot relax; its actions are navigation only. |
| `<ReportFrame recordKey>` | A report row's saved implementation. |
| `<ShareControl recordKey>` | Private/shared record Site. |
| `<SpacePageFrame href>` | Another Space view of the same origin, live with the viewer's own access; any other link shows an Open page card. |
| `MarkdownEditor` | A view-owned Markdown draft that saves byte for byte; native documents use `DocumentEditor`. |

A record Site is a read-only snapshot of its pinned record; a report row cannot
be one. Never put credentials or filesystem URLs in props.

## Navigation and host

- `useNotisNavigation()`: `toSpace` and `toNamedSpace(alias)` return promises;
  bind each declared alias before deploy (`notis spaces navigation bind`).
- `useNotisSettings().openSettings(...)` opens repository secrets from a click;
  a Space never writes secrets itself.
- `useHandover()`: `handover({skill, prompt, record?})` to a linked Skill.
- `useAgentContext`, `NotisSelectionBoundary`: [Context sharing](context.md).
- `Dialog`: themed modal; for confirmations pass `nativeOnTouch` and mark
  `data-dialog-confirm` / `data-dialog-cancel`.

## Access and capabilities

- **Viewer reads**: `viewerReads` lets a signed-in viewer inspect what they
  already reach; no shared grant.
- **Editors and the public**: everything declared is public unless marked
  `editorsOnly: true` (the whole view, a `shows` list, an action, a param with a
  default, or `resources[alias].columns`). The server enforces it on every
  request (`editor_only_column`); in the page use `<Editors>`, `<Public>`,
  `useAudience()`. Check with `notis views render <link> --view-as public`.
- **Store**: only the root `defineSpace` declares `store: { ships: { key:
  [aliases] } }`; unlisted items stay private ([Store publishing](store.md#list-what-ships-first)).
- **Cloud computer**: `cloudComputer: 'shell'` or `'read'` with
  `useCloudComputerShell()`; the viewer approves each release's exact code.
  Never put secrets in a command (send them as upload content); pass
  `requestId` so a run is never repeated.
- **Connected apps**: `useConnection('github')` reads the viewer's own account;
  call `connect()` straight from a click. Never ask for a token in a page.

## Functions

`functions` in `defineSpace` runs server-side code for logic one declared action
cannot express. Each declares `description`, `kind` (`read`, `write`,
`action`), a closed `input` schema, `output?`, `expose` (`page`, `api`,
`agents`), `access` (default `editor`), `uses` and `handler` (`async (input,
ctx) => result`). The handler has no network and no secrets, only the `ctx`
capabilities named in `uses`; a thrown `Error` message is shown to the reader;
60 s per run. Call with `useFunction(name)` / `useFunctionQuery`; agents use
`LOCAL_NOTIS_SPACE_FUNCTIONS`. A function can also run from a thread item
action, `threadHooks` (make it idempotent), an item kind's `settle` or
`commentOptions`.

## Offline fixtures

Read the complete [offline fixture contract](fixtures.md). Fixtures stay
fictional; verification never falls back to the user's real account.
