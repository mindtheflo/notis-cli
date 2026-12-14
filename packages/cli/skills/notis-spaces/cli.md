# Notis CLI: Space commands

Build Notis Spaces locally with `notis` (`npx --package @notis_ai/cli@latest -- notis` when it is not installed).
The `notis-spaces` skill owns the workflow: `spaces pull` or `init`, then `build` and `verify` with
fictional fixtures, then `deploy` (or `preview` and `promote`) within the user's authorization, then
`views render` the live link. A read-only or no-deploy request stops at local artifacts; Store publication
needs separate approval.

- `notis spaces history <list|restore|read|diff|name|delete>`: List, read, diff, restore, name or delete saved Space versions.
- `notis spaces screenshot`: Capture a full-height PNG of a live view with your current access.
- `notis spaces init`: Scaffold an editable collection view with first-party record components.
- `notis spaces navigation bind`: Bind a named destination for the next source publication without granting target access.
- `notis spaces resources name`: Give an included resource a portable alias before the first source revision.
- `notis spaces links <list|remove>`: List or remove the databases, Skills, automations and records linked into a Space.
- `notis spaces records`: List the records of one database linked into a Space you edit: record key and title, oldest first, one page at a time.
- `notis spaces folder`: Show the folder a Space works in on your Cloud Computer or this computer, or map it to a folder of your own.
- `notis spaces pull`: Pull one editable Space source snapshot, its resource list and its Skill folders into an empty directory.
- `notis spaces verify`: Render one frozen Space with offline fixtures and validate its current action authorizations.
- `notis spaces preview`: Seal a checked unpublished revision of the same Space and return its authenticated preview link.
- `notis spaces deploy`: Publish one built Space with a retry-safe, independent source revision.
- `notis spaces promote`: Publish the exact sealed Space revision, with its pending Skill and link changes, after current permission and concurrency checks.
- `notis spaces abandon`: Close an unpublished Space preview without changing its live source, Skills or links, or deleting action history.
- `notis spaces list`: List Spaces currently available to your account.
- `notis spaces get`: Read one accessible Space and its scoped resources.
- `notis spaces action`: Execute a declared action using its saved authorization.
- `notis spaces viewer-read`: Run one declared viewer read as yourself.
- `notis spaces grants <list|create|revoke>`: Inspect, create or revoke a Space's saved authorizations.
- `notis spaces store <list|get|installs|check|publish|install|update|unpublish|submit>`: Browse, check, install, update, publish, submit or unpublish Store listings.
- `notis spaces build`: Build one independent Space and save its frozen source/artifact snapshot.
- `notis spaces inspect`: Inspect one local Space definition and its declared capabilities.
- `notis views find`: Find the views you can open for a record, database, view link, Space or search.
- `notis views render`: Render a live view as Markdown and a full-height PNG with your current access.

Run `notis spaces <cmd> --help` for flags.
