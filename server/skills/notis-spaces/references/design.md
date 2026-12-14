# Design

Decide what the view is for, then take what fits from `@notis/sdk/ui`
([SDK](sdk.md#toolkit-pieces)). The [SKILL invariants](../SKILL.md#invariants)
hold the frame, key, layer and colour rules.

## Host and pieces

- Use `ListReader` `search` and `crumbLabel` (or `useTopBarTitleLeaf`) for the
  host top bar; do not rebuild the sidebar, chat, help sheet or selection bar.
- Theme tokens take any opacity (`bg-accent/10`, `text-foreground/60`). Row and
  tile states come from the pieces; do not restyle them.
- Pieces run in the Space's Shadow DOM: toolkit field styles (no `<style>`),
  no toolkit stylesheet import. `Panels` gives the one-pane phone layout.

## Words

- Standard actions bring Notis's EN and FR words, key and toast; do not relabel
  them. A Space's own action brings `label: { en, fr }` and a key that clashes
  with nothing; host-reserved keys (`/`, `c`, `?`, `mod+k`, `escape`...) are
  refused.
- Every other string comes from EN and FR copy keyed by
  `useNotisRuntime()?.context.locale`, with dates and numbers formatted in that
  locale ([dates in words](sdk.md#dates-in-words)). French runs 15 to 30 percent
  longer: leave room in tabs, buttons, badges and table cells.
- Counts take their plural per language with `pluralWords` from
  `@notis/sdk/words` (French uses the singular for 0 and 1); never "(s)".

## Loading, empty and error

- First read keeps the final layout: tab row and panes in place, `ViewSkeleton`
  only where content is missing (one `skeletonKey` per separately loading
  region). No page spinner, no hand-drawn skeleton: verify measures the shapes.
- No empty state before the first successful read (`hasData`); an empty result
  shows `EmptyState` (or `ListReader` `empty`) with a next step.
- A background refresh keeps content and selection; do not swap rows for a
  skeleton on `isFetching`.
- A failed read shows a scoped `Notice` with Retry and keeps cached content.
- Saves and uploads show progress in their own button or section.

Change view state with `useNotisNavigation` or `setParams` (both return
promises; `await` or `void` them), never a reload. Edit simple values inline
with rollback; use `Dialog` for multi-field edits and destructive confirmations.

## Checking it

`notis spaces verify` draws each view at 390 and 1440 px in EN and FR, with data
and while pending. Look at the images for what matters here (French clipping, a
pending layout that differs, wrong data); use fictional fixtures, not real
records, for slow, empty and failed states.

## Schemas and writes

Inspect the live database schema before editing a view. Source names resources
by alias; the backend resolves IDs. Write at runtime through declared actions or
record components with current schema and record revisions and a stable request
ID; an uncertain response keeps that ID for reconciliation.
