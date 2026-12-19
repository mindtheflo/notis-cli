---
name: notis-query
description: Discover native Notis databases and query their records with exact structured filters, current Space authority and view-qualified links.
mcp_resource: true
mcp_skill: true
mcp_tool_patterns: ["LOCAL_NOTIS_DATABASE_*"]
mcp_references: ["references/database-discovery.md", "references/documents.md", "references/query.md"]
---

# Native database queries

Use `LOCAL_NOTIS_DATABASE_QUERY` for filters, sorts, counts and aggregates; memory for semantic discovery; view rendering for what a page shows.

- Know the database's exact target, or discover it, and read its schema (property descriptions, options, relation targets) with `LOCAL_NOTIS_DATABASE_GET_DATABASE` before filtering or writing. A denial never changes the owner.
- Query with `protocol: 1`, that `target` and a direct `input`. Prefer `count` or `aggregate` for totals; page to the end for full coverage and label partial results.
- Write with the current schema and record revisions and a stable request ID; the receipt confirms the effect. Recover a missing view link with `LOCAL_NOTIS_FIND_VIEWS`, without repeating the write.
- In authored Space code use `useShown` or declared actions, not account-wide tool calls ([Space authoring](../notis-spaces/references/views.md), hosted `notis://docs/notis-spaces/references/views.md`).

Guides (hosted: `notis://docs/notis-query/references/<file>.md`):

- [Database discovery and creation](references/database-discovery.md)
- [Query grammar](references/query.md)
- [Reading, updating and citing records](references/documents.md)
