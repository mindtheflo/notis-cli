# Notis CLI: database tools

Run with `notis tools exec <TOOL> --arguments '<json>'` (`npx --package @notis_ai/cli@latest -- notis` when `notis` is not installed; on the
Cloud Computer keep the preinstalled `notis` and injected route).

- `LOCAL_NOTIS_DATABASE_LIST_DATABASES`: list native databases, only when the target is unknown.
- `LOCAL_NOTIS_DATABASE_GET_DATABASE`: read one database schema before filtering or writing.
- `LOCAL_NOTIS_DATABASE_QUERY`: query rows, e.g. `{"protocol":1,"target":{"space_id":"<id>","binding":"<binding>"},"input":{"mode":"rows","page_size":10}}`.
- `LOCAL_NOTIS_DATABASE_UPSERT_DATABASE`: create or change a schema; creation links it to a Space (`links.add`) and names its `main_view`.

A read by slug or bare `database_id` returns `resolved_target` (`{space_id, binding}`): reuse it for later calls and every write.
