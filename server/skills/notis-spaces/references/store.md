# Store publishing

Use this when the user asks to share or publish a Space, or an update to one,
in the Store. You prepare everything; the user chooses where it goes and presses
Share on the submission page. Store publication stays separate from deploying
the installed Space ([Delivery](release.md)).

## Never publish for the user

There is no agent publish operation, and you never press, simulate or script
the Share button. Do not search for a publish or share tool: none exists, and
looking for one only delays the page link. Only the page's Share button publishes, after the user picks
the places there: anyone with the link, their team's Store or the public Store.
Asking you to share or publish means: prepare the submission and send the page
link. A link or team listing goes live as soon as the user presses Share; a
public listing goes to the sandbox reviewer. The Store operator reads the
recommendation and approves the version or confirms the feedback before
rejecting it. Notis messages the publisher with the final decision.

## List what ships first

Only what the root's source lists goes to the Store; everything else stays in
the user's account, including anything they link later. Before preparing, the
root's own `defineSpace` declares `store: { ships: { <source key>: [<alias>, ...] } }`
with its own source key and each sub-Space that ships, each with the aliases
of the linked items (databases, Skills, automations, pages) that go with it.
Ask the user which sub-Spaces and items to share when it is not obvious, and
keep personal ones out. Deploy the root, then prepare. Without the list
`store_prepare` is refused with `store_ships_undeclared` (an update of a
listing already in the Store too); `store_ships_unknown` names a key or alias
the Space does not have, `store_ships_ambiguous` a key two sub-Spaces share
(a copy built from the same source: give each its own key), and
`store_ships_parent_private` a listed sub-Space whose parent is not listed,
and `store_ships_main_view_private` a listed database whose record view sits in
a Space or link that stays private (list that view and its link too).
Every Space between the root and a shipped one needs published source: a
folder made in the Portal has no key to list, so deploy it from source first. A listed view must list every database it reads or
writes, or the scan raises a red `view_database_private` finding. Spaces inside
records travel with their record and are never listed.

## The flow

All steps use `LOCAL_NOTIS_MANAGE_SPACE`. Each answer is the submission view:
status, listing text, locales, sample rows and counts, screenshots, findings,
`ships` (`shipped` and `private`: the Spaces and linked items that go to the
Store and the ones that stay private), `can_publish`, `blocked_reason` and `link`.
Tell the user both lists before sending the link.

1. **Prepare.** Call `store_prepare {space_id, request_id}` with the root of the
   tree to publish and a stable request ID. Notis copies the tree into the
   user's hidden Store review Space (the test copy, automations paused), pins
   the source revision, takes screenshots and runs the safety scan. Retry with
   the same request ID; never prepare twice to recover a lost answer.
2. **Write the listing** with `store_submission_update {submission_id, metadata,
   locales}`: name, tagline, description, category, icon and accent in
   `metadata` (English), and the French name, tagline and description in
   `locales.fr`. The optional `locales.fr.items` maps `pages`, `databases`,
   `skills` and `automations` by the immutable `key` returned in the submission's
   item inventory. Supply display-only `name` and `description` (`summary` for
   automations), preserving the package's identities and order. A null or blank
   leaf clears that translation, so the viewer falls back to English. Say what the Space does for the person who installs it, from
   its views, databases and Skills. Write French as natural French (tu), not a
   word-for-word translation. No personal names, account details, customer or
   company data from the source.
3. **Write sample rows** with `store_submission_update {submission_id,
   sample_rows}` (see below) whenever the Space has databases, even when the
   user did not mention them: without them the screenshots and every installed
   copy start empty, and the scan says so in an amber finding. Then read the
   screenshots. Pass
   `retake_screenshots: true` after sample rows or listing text change what the
   views show.
4. **Handle the findings** (see below): ask about privacy, fix the rest in the
   source Space, and list every fix.
5. **Send the link.** When `can_publish` is true, say it is ready to share and
   give the user the submission page `link`, where they choose the places and
   press Share; add the fixes you made and their answers. Never say it is ready
   to publish or that it is published: nothing is shared until they press Share.
   If it stays false, say what still blocks it from `blocked_reason` and what
   they can do.

## Sample rows

- Up to 8 rows per database, keyed by database key: `{database_key:
  [{key, properties, body}]}`. The submission's `sample_databases` lists each
  database's `key`, `name` and `properties` (a choice property's `options`, a
  relation's target `database`). Use only those properties, by name; a
  relation lists the `key` of another row in the same sample set. `body` is
  optional plain text (one paragraph per line); `key` is optional short text.
- Realistic and wholly synthetic: plausible titles, dates, amounts and states
  that show every main view working (a few statuses, a spread of dates, at
  least one row in each group a view shows).
- Never a real person's name, email address, phone number, company, address or
  account identifier, and never content copied or paraphrased from the user's
  own rows, notes, contacts or history. Use invented first names only when a
  field needs a person ("Alex", "Camille"), and no contact details at all.
- Sample rows exist only in the test copy and the published version. They never
  enter the source Space. Installs start with them, and the installer removes
  all of them with one click; updates never bring them back.

## Findings

Each finding has `id`, `check`, `severity` (`red` or `amber`), `privacy`,
`where`, `message`, `fix` and `status`. Publish needs no open red finding and no
unanswered privacy question.

**Privacy.** A finding with `privacy: true` is a candidate, not yet a question.
Judge whether it carries a real privacy risk for the publisher or for people in
their data: an outside host that would receive installers' data, an integration
or MCP call that reads private accounts, a read of Spaces outside the published
tree, a sharing change, personal data in the listing, screenshots or samples. A
candidate with no real risk is treated like any other finding. Sample or fake
data is never a risk: the scan already skips tests, fixtures and placeholder
hosts, so never ask the user to confirm data you can see is a sample. If one
still shows up, say it is sample data the scan missed instead of asking about
it. For each real risk, ask the user one plain question naming what and where, with two choices:

- **Remove**: take it out of what is published.
- **Keep**: publish it as it is; Notis adds your note to the listing so
  installers see it.

Record their answer with `store_finding_answer {submission_id, finding_id,
answer: 'remove'|'keep', note, user_words}`. `user_words` are the user's own
words; `note` is the short listing sentence for a Keep, written in plain words.
Never answer a privacy question for the user.

**Everything else.** Fix each non-privacy red finding in the source Space
through the normal release path: pull, change, build, verify, deploy, read back
([Delivery](release.md)). Then call `store_prepare` again for the same Space
with a new request ID, so the open submission pins the new revision and scans
again. List every fix for the user: what was found, where, and what you changed.
A finding you cannot fix keeps Publish blocked; say so plainly. Amber findings
need no fix; mention the ones an installer would notice.

Test chats about the submission run on the test copy only; never write sample
rows, listing text or fixes for the listing into the source Space's data.

## Updates

Publishing an update follows the same flow: `store_prepare` on the same root
creates a new submission on the same listing, and Publish adds a new version to
it. Never create a second listing, a copy of the Space or a new Space to ship an
update. Installs that differ only in listing text or screenshots update
themselves; installs of a version that changes code or databases show an
Update available card and update when their owner chooses.

## Status

Read the submission with `store_submission_read {submission_id}`. `ready` means
it is ready to share from its submission page; `in_review` means the public review is running and Notis
will message the user with the result; `published` is live; `rejected` lists what
to fix, which starts again from step 4 with a new `store_prepare`.
