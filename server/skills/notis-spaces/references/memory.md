# Memory policy

Every view sets `memory: {markdown, attachments, screenshot, snapshots}`: keep
what is useful to retrieve. Records follow their database's main-view policy.

| Switch | Turn on for | Usually off for |
| --- | --- | --- |
| `markdown` | Human-written notes, meetings, journal, tasks, tickets | Bulk observations, leads, run logs |
| `attachments` | Scans, receipts, document or meal photos, release media | Decorative covers, chart exports |
| `screenshot` | Charts, maps, calendars, visual boards | Prose and tables already in Markdown |

`snapshots` (view history):

- `'on_render'`: when an agent, check or export renders it. The only choice for
  a view with paid connected-service reads.
- `{scheduled: '<five-field UTC cron>'}` with a fixed minute, at the data's pace.
- `{on_change: {debounceSeconds: 300}}` (60–86,400) for slowly changing native
  data; not for busy automated streams.
- `[]` when records already enter memory individually. Forms and utilities turn
  all switches off with `snapshots: []`.

## Reading a memory hit

A hit (`link`, `captured_at`, `fresh`) points to evidence, not current data.
When it is stale, of unknown freshness or sensitive (identity numbers, money),
render its `render` link ([Read and render](reading.md)) and cite the current
link. Lost access excludes the old content; never use another person's view.
