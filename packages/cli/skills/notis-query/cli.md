# Notis CLI — Database Tool Workflow

Use `notis tools` with the current authorized account. The Cloud Computer has a preinstalled `notis` and an injected route. Keep them unchanged. Locally, use `npx --package @notis_ai/cli@latest -- notis login` only if authentication is missing.

## Canonical database tools

- `LOCAL_NOTIS_DATABASE_LIST_DATABASES` — list native databases.
- `LOCAL_NOTIS_DATABASE_GET_DATABASE` — inspect one database schema.
- `LOCAL_NOTIS_DATABASE_QUERY` — query native database documents.
- `LOCAL_NOTIS_DATABASE_UPSERT_DATABASE` — create or update database schema. Creation links the database to at least one Space with `links.add` and names its main view in that Space with `main_view`.

## Example reads

List databases only if the target is unknown. Inspect the current schema before filtering or writing, and use its exact binding. Dry-run mutations before execution.

```bash
npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_GET_DATABASE --arguments '{"database_slug":"tasks"}'
npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --arguments '{"protocol":1,"target":{"space_id":"<space id>","binding":"<binding id>"},"input":{"mode":"rows","page_size":10}}'
```

A read by slug or bare `database_id` of a database used in Spaces runs through your main view of it and returns `resolved_target` (`{space_id, binding}`): reuse it for the next call and for every write, which never takes a bare ID.

## Supporting command

### `npx --package @notis_ai/cli@latest -- notis doctor`

Run a quick CLI health check for config, auth, and API reachability.

When to use: Use this before relying on the CLI in automation or after changing environments.

Examples:
- `npx --package @notis_ai/cli@latest -- notis doctor`
- `npx --package @notis_ai/cli@latest -- notis doctor --json`
