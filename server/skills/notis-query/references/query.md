# Query grammar

`LOCAL_NOTIS_DATABASE_QUERY` takes `protocol: 1`, the exact discovered `target` and the query directly in `input`:

```json
{
  "protocol": 1,
  "target": {"space_id": "<exact-discovered-space-id>", "binding": "<exact-discovered-binding-id>"},
  "input": {
    "mode": "rows",
    "filter": {"field": {"property": "Status"}, "op": "equals", "value": "Done"},
    "sorts": [{"field": {"column": "updated_at"}, "direction": "desc"}],
    "page_size": 20,
    "offset": 0,
    "include_content": false
  }
}
```

A bare `{"database_id": ...}` target runs through your main view and returns `resolved_target`; reuse it, and always for writes. Without a main view it answers `database_in_spaces`. After a denial, never switch database or owner.

## Fields and filters

A field is `{property_id}`, an unambiguous `{property}` label, or a `{column}`: `record_key`, `id`, `title`, `created_at`, `updated_at`, `last_edited_time`, `content_type`, `file_type`. A condition is `{field, op, value}` (`is_empty` / `is_not_empty` omit `value`), grouped with nonempty `{and: [...]}` / `{or: [...]}`. Invalid conditions fail rather than widening the query.

Operators: `equals` and `not_equals` everywhere except multi-select/relation; `in` for record identity and select/status (up to 100 options); `contains`, `not_contains`, `starts_with`, `ends_with` for text; `greater_than`, `less_than` and inclusive variants for numbers; `before`, `after`, `on_or_before`, `on_or_after` for ISO dates; `contains`, `does_not_contain` for multi-select and relations (by related record identity). Checkboxes take booleans; options take an ID or unambiguous label.

## Pages and projection

`page_size` 1–500; follow the returned continuation until done. Results are `rows` with `record_key`, revision and schema metadata. Multi-select and relation fields cannot be sorted. Keep `include_content: false` for lists; `properties: [{"property": "Status"}, ...]` returns only those fields. Archived rows need `include_archived: true`. A missing page is not a zero count.

## Other modes

- `count`: same filter, returns the count.
- `aggregate`: `aggregate: {op: 'sum'|'avg'|'min'|'max', field}` over a number field.
- `search`: `search: {text, fields: [...]}`, structured text search (not semantic memory).
- `document_body`: `{mode: 'document_body', record_key}` returns one body as Markdown with revisions.

For a dashboard or a link's selected params, render the view rather than recreating it with a query.
