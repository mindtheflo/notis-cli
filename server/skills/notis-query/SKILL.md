---
name: notis-query
description: Discover native Notis databases and query their records with exact structured filters, current Space authority and view-qualified links.
mcp_resource: true
mcp_tool_patterns: ["LOCAL_NOTIS_DATABASE_*"]
mcp_references: ["references/database-discovery.md", "references/documents.md", "references/query.md"]
---

# Native database queries

Use structured native queries for filtering, sorting, counts, aggregates and
pagination. Use memory for semantic discovery; use view rendering for what a page
shows. The live tool `inputSchema` is authoritative.

- For a known record or view link, use [Reading records](references/documents.md)
  directly. Sensitive or stale evidence needs a fresh render.
- For a database, reuse its exact current target or discover it if unknown.
  Inspect the schema, property descriptions, relation targets and options with
  `LOCAL_NOTIS_DATABASE_GET_DATABASE` before filtering or writing. Keep the
  returned schema revision and operations. A denial never changes the owner.
- Query with `LOCAL_NOTIS_DATABASE_QUERY` using `protocol: 1`, that `target`
  and direct `input`. Prefer a count or aggregate for a total. For full coverage,
  page until the continuation ends. Label partial results.
- Dry-run writes with current schema and record revisions and a stable request
  ID. Use the receipt to confirm the effect. Read back the exact row for a
  missing field or uncertain result. Recover a missing view link with
  `LOCAL_NOTIS_FIND_VIEWS` without repeating the write.

In authored Space code use `useShown` or declared actions, not account-wide tool
calls. Load `notis-spaces` for [Space authoring](../notis-spaces/references/views.md);
its hosted reference is `notis://docs/notis-spaces/references/views.md`.

## Guides

- [Database discovery and creation](references/database-discovery.md)
- [Structured native query grammar](references/query.md)
- [Reading, updating and citing records](references/documents.md)

Hosted MCP exposes these references under
`notis://docs/notis-query/references/<file>.md`; load only the relevant guide.
