# Offline fixtures for Space views

Declare a `verificationFixtures` JSON source with `actions` and optional
`context`/`contexts`, `shown`, `viewerReads`, `documentBodies`, `recordViews`
and `images`. Cases match exact action inputs and list params. Each `useShown`
name maps to `{params, result}` cases:

```json
{
  "actions": {},
  "shown": {
    "tasks": [{"params": {"status": "inbox"}, "result": {"rows": []}}]
  }
}
```

- Cover every load-time read with its exact initial params (defaults included);
  put fictional rows in `result.rows` to check populated states. Keep fixtures
  fictional; there is no fallback to the real account.
- `useNativeCount` is an `actions` case of the binding's query action:
  `{"inputs": {"request": {"filter": ..., "mode": "count"}}, "result": {"count": 3,
  "schema_revision": 1}}` (no `filter` key when there is none).
- Record views: `{operation: 'record'|'html'|'report', record_key, result}`,
  backed by a declared native database; record snapshots need `writable:
  false`. An `HtmlFrame` reads `{operation: 'html', record_key: '<uuid>',
  result: {record_key: '<same uuid>', html: '<!doctype html>...'}}`. A missing
  one makes verify print a valid entry to copy.
- `context`: `params` (flat opening view params), `now` (ISO time pinning the
  clock), `views` (other param sets, each its own state) and `skeletonParams`.
  For several states declare `contexts` instead: 1 to 4 `{name, params, now}`
  with unique lowercase names, e.g. `[{"name": "week", "params": {"period":
  "week"}}, {"name": "opened", "params": {"open": "<row uuid>"}}]`. Other cases
  are shared by every context.
- Verify draws each state in EN and FR at 390 and 1440 px
  (`.notis/view-<key>[.<name>]-<width>-<locale>.png`), with loading skeletons.
- `images` maps an exact fixture URL to a local picture
  (`{"https://example.com/meal.jpg": "./photos/meal.jpg"}`; png, jpg, webp, gif,
  avif; at most 32 files of 2 MB, 16 MB total). They publish with the source.
