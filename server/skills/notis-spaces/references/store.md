# Store publishing

To share or publish a Space (or an update) in the Store, prepare the submission
first. Once `can_publish` is true, either send the submission page link so the
user can review and press Share themselves, or — when the user explicitly asks
or confirms which place to share to (`link`, `team` or `public`) — call
`store_publish` with `confirmed: true`. Never share or publish without the
user's explicit request or confirmation for that place. Link and team shares go
live at once (`shared_link_url` holds the share link); public listings go to
review and Notis messages the publisher. Deploying the installed Space is
separate ([Delivery](release.md)).

## List what ships first

Only what the root's `defineSpace` lists ships: `store: { ships: { <source key>:
[<alias>, ...] } }`, with the root's key and each shipped sub-Space, each with
the aliases of its linked items. Everything else stays private. Ask which
sub-Spaces and items to share when unclear, keep personal ones out, and deploy
the root first. `store_prepare` refusals (`store_ships_undeclared`, `_unknown`,
`_ambiguous`, `_parent_private`, `_main_view_private`) name the fix. Spaces
between the root and a shipped one need published source; a listed view lists
every database it reads or writes (`view_database_private`).

## The flow

All steps use `LOCAL_NOTIS_MANAGE_SPACE` and return the submission view (findings,
screenshots, `ships` with `shipped` and `private`, `can_publish`,
`blocked_reason`, `link`). Tell the user both `ships` lists.

1. `store_prepare {space_id, request_id}` on the root copies the tree into a
   hidden review Space (automations paused), pins the revision, screenshots and
   scans it. Retry with the same `request_id`.
2. `store_submission_update {submission_id, metadata, locales}`: name, tagline,
   description, category, icon and accent in English; natural French (tu) in
   `locales.fr`, optional `locales.fr.items` by inventory `key`. Say what it does
   for an installer, with no personal or company data.
3. Whenever there are databases, `sample_rows: {<database_key>: [{key,
   properties, body}]}`: up to 8 per database, only properties listed in
   `sample_databases`, wholly synthetic and varied enough to fill every view.
   Never real people, contacts, companies or the user's own content (invented
   first names only). Then `retake_screenshots: true` and look at them.
4. Handle findings (below).
5. When `can_publish` is true:
   - If the user has not explicitly asked or confirmed which place to share to
     (`link`, `team` or `public`), say it is ready to share and give the `link`
     with your fixes, and offer to share it for them once they pick a place
     (never say it is ready to publish or that it is already published).
   - Once the user explicitly asks or confirms a place, call
     `store_publish {submission_id, channel, request_id, confirmed: true}` (add
     `team_id` from `submission.teams` for `team`, optional `notes`). Return
     `shared_link_url` for `link`, the live status for `team`, or say it is in
     review for `public`, along with the submission `portal_url`.
   Otherwise explain `blocked_reason`.

## Findings

Publishing needs no open red finding and no unanswered privacy question. A
`privacy: true` finding is a candidate: ask only about a real risk (an outside
host receiving installers' data, reads of private accounts or Spaces outside the
tree, a sharing change, personal data in listing or samples), never about sample
data. Ask one plain question naming what and where, **Remove** or **Keep** (its
note is shown to installers), and record the user's answer with
`store_finding_answer {submission_id, finding_id, answer, note, user_words}`.
Never answer it for them.

Fix other red findings in the source Space by a normal release, then
`store_prepare` with a new `request_id`. Tell the user each fix, and mention
amber findings an installer would notice. Never write sample rows or listing
fixes into the source Space's data.

## Updates and status

An update is `store_prepare` on the same root: a new version of the same
listing, never a new listing or Space. `store_submission_read {submission_id}`
returns `ready`, `in_review`, `published` or `rejected` (with what to fix).
