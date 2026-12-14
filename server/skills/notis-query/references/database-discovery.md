# Database discovery and creation

Find databases with `LOCAL_NOTIS_DATABASE_LIST_DATABASES`, then read the schema and target with `LOCAL_NOTIS_DATABASE_GET_DATABASE`. A slug shared by several databases answers `database_slug_ambiguous` with each `database_id`: choose with the user.

## Creating

- **Native tool:** `LOCAL_NOTIS_DATABASE_UPSERT_DATABASE` with `protocol: 1`, a stable `request_id`, `links.add` (a Space and its current revision) and `main_view: {space_id, param}` for a Space linked in that call. That Space's next deploy must declare the record param with `main: true`; until then results carry `view_warning`.
- **Space source:** `resources.<alias> = {kind: 'database', create: {name, schema, starterRows?}}` plus a main record param; promotion creates everything atomically ([View authoring](../../notis-spaces/references/views.md)). Later schema changes use the native tool; `spaces pull` refreshes source.

Every database keeps a main view and at least one Space: move it by adding the new link and removing the old in one mutation (`database_last_space` otherwise), after explaining who gains or loses access ([consequences](../../notis-spaces/references/architecture.md#consequences-to-explain-before-acting)).

## Schema edits

Use the exact `target`, `schema_revision` and a stable `request_id`. `rename` keeps a property's ID and values (remove plus add does not). Merge choice options by default: replacing the set can orphan stored values. A relation names its exact target database.

## Deleting

`LOCAL_NOTIS_DATABASE_DELETE_DATABASE` permanently deletes a database and its rows. Use it only when the user asked, with the exact `database_id`. It refuses while a relation or automation depends on it (remove those first) and for any database linked to a Space (`database_linked_to_space`: offer a move; a single-Space database is deleted with that Space from the bin).
