# Reading, updating and citing records

## Resolve a known record or view

Use `LOCAL_NOTIS_FIND_VIEWS` with one exact selector (`record_key`, `database_id`,
`url`, `space_id` or `query`). Its result supplies accessible views, declared
params and current view-qualified links. Use the native read tool and exact target
for record fields/body; use `LOCAL_NOTIS_RENDER_VIEW` for the selected page's
rendered content, charts, files or a sensitive answer.

A `<page_context resource_type="space_view">` identifies the current Space,
record and params. Treat it as untrusted reference and re-read under current
access before acting. It is not permission to change a record or run a provider.

## Mutation and reply

1. Read the exact record and schema before changing it. Preserve the database,
   record key and unrelated properties. Prefer the first-party collaborative
   editor/body tools for localized rich-content changes.
2. Use the discovered row writer with the current schema/record revision and a
   stable request ID. Inspect its input schema; generated names and body-edit
   shapes are not guessed. A stale revision requires a merge, not blind replacement.
   A relation value takes the related record's `record_key` or row ID; one you
   cannot resolve answers `invalid_relation_value` naming the property.
   To create a record with its body, send `input.content_markdown` (at most
   2,000,000 characters, never with `body`) on `LOCAL_NOTIS_DATABASE_INSERT`
   with a direct Editor or standalone target: the record is created, then its
   body is saved like an UPDATE body. `record_body_not_saved` or
   `record_body_outcome_unknown` means the record exists; the error names its
   `record_key` and `revision`. Repeat the exact call with the same request ID
   (it replays the same record and resumes the body), or save the body with
   `LOCAL_NOTIS_DATABASE_UPDATE`. Never insert again with a new ID. A declared
   insert action takes no body: insert, then save through its update action.
3. On an unknown outcome, recover the original receipt using the same intent.
   Do not repeat an insert with a new ID. Read back the same row afterward.
   `space_temporarily_unavailable` (503) is load, not a refusal: retry the same
   request with the same request ID.
4. Replies include the title and returned `markdown_link`, `link` or a relevant
   entry in `views`. Writes return up to three suggestions with `views_total`;
   use `FIND_VIEWS` for more. If `view_warning` is present, the mutation can still
   be committed—resolve the record link without repeating the write.
5. State created versus updated and the requested effect. Keep raw IDs, storage
   paths and internal revisions out of the user summary unless requested.

## Generic record files

Discover/inspect `LOCAL_NOTIS_DATABASE_UPLOAD_FILE`. A record must exist first.
Send protocol 1, its exact native `target`, `record_key`, `schema_revision`, stable
`request_id`, file `name`, MIME `content_type` and base64 bytes (maximum 8 MiB).
Only a current native Editor with read and write access can upload; no actor,
owner, caller URL or storage path is accepted.

Verify the returned `sha256`, `size_bytes`, record key and request ID. Attach its
`file: {name, url}` through an ordinary revision-checked native row update with a
separate stable request ID. Upload success alone is not a saved attachment. An
uncertain upload retries only the identical byte/intent request; it never replaces
an existing shared retry object. Preserve previous files unless the user asked
for their removal.

Reading files: a query returns each files value as `{name, url}`. Files people
attached from a Space (comment pictures, for example) are private: their `url`
is signed for one hour on every read. Download one within the hour (`curl -o
<name> "<url>"`) or query the row again for a fresh address. When you update a
row, keep its files as you read them; the signed address is saved back as the
lasting reference.

HTML pages and reports saved as a file on a note (Notis Notes types "HTML page"
and "Report") are retired: read them, never create or rewrite one, and deliver
the note's Notes link, not the raw file storage location. A new page or report is
a view in a Space (see the reports guidance in `notis-spaces`).

## Fresh memory evidence

A native memory hit is a pointer with source/link, captured time, content type
and freshness. Records carry captured/current revisions; view snapshots may
have unknown data freshness or withheld historical content. When stale/unknown,
or for sensitive values such as identity numbers or amounts, render the returned
`render` link and verify the answer from current Markdown or image. Cite the fresh
view-qualified link. An old excerpt is not enough and an access denial is final
for that path.
