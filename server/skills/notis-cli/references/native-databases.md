# Native database access

Native databases go through `notis tools exec` with these tools (the `notis-query` skill owns the query grammar):

- `LOCAL_NOTIS_DATABASE_LIST_DATABASES`: find a database.
- `LOCAL_NOTIS_DATABASE_GET_DATABASE`: schema and its Space binding.
- `LOCAL_NOTIS_DATABASE_QUERY`: rows, counts, aggregates.
- `LOCAL_NOTIS_DATABASE_UPSERT_DATABASE`: create (linked to a Space with `links.add`, naming `main_view`) or change a schema.
- `LOCAL_NOTIS_DATABASE_DELETE_DATABASE`: permanent; refused for a database linked to a Space (`database_linked_to_space`: move it instead), and while a relation or automation depends on it.

Every database lives in a Space. A bare `database_id` read runs through your main view and returns `resolved_target` (`{space_id, binding}`); reuse it with `protocol: 1`, always for writes. Without a main view the query answers `database_in_spaces` with every link; a shared slug answers `database_slug_ambiguous`.
