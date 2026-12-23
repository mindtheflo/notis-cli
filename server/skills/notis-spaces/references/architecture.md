# Platform boundaries

A Space has Editors, resources and optional child Spaces; views present it. The
backend owns authority, schemas, connections and billing. Views run in a Shadow
DOM host, which isolates styles, not authority: hooks get a scoped runtime, never
an account tool, JWT or transport. Views declare actions and resource aliases,
which the backend binds ([View authoring](views.md)). `viewerReads` lets a
signed-in viewer read only what they already reach; Sites have none.

Every database stays linked to at least one Space and has one main view. A link
makes one resource reachable to that Space's Editors and those above; it is not
a copy, and edits show through every link. A failed target never falls back to
another authority. `LOCAL_NOTIS_SPACE_SHARING` `read` shows who reaches a Space
and how, with its Store places and Sites (refused inside Space views).

## Consequences to explain before acting

Before a link, move, unlink, bin or restore, and when asked about removing a
member, Delete now or a Site, tell the user who gains or loses access and what
happens to data and links, then act within their authorization.

- **Link** (`links.add` on the resource's writer): the Space's Editors and those
  above gain the same resource; nothing is copied, no grant or connection moves.
  Needs Editor on the Space and edit rights on the resource.
- **Move** (`links.add` plus `links.remove` in one update): the new Space's
  people gain it; those who reached it only through the old link lose it. IDs,
  records and automations are kept. A database moved across Space trees needs
  Editor on it and both Spaces; its main view stays pending until the new Space
  deploys a `main: true` record param (`view_warning`).
- **Unlink**: those who reached it only through that link lose it. A last Skill
  or automation link leaves it standalone for the remover (automations pause).
  A database's last link is refused (`database_last_space`): offer a move.
  Deleting a linked database is refused (`database_linked_to_space`).
- **Move a Space** (`move`): the same, for the whole subtree.
- **Bin** (`trash`, after the user confirms): the subtree leaves everyone's
  Spaces for 30 days. Databases linked only inside it go too; one linked
  elsewhere stays usable there. Automations created inside it pause.
- **Restore**: same IDs, Editors, links and databases; automations resume. A
  Space whose parent is still binned returns at top level.
- **Delete now** (Portal Bin, no agent tool): permanently removes the Spaces,
  pages and the databases only they link, with all rows and files. Skills and
  automations stay elsewhere or become standalone. `bin_entry_in_use` names a
  Space still using one of its records.
- **Invite or share with the team** (`LOCAL_NOTIS_SPACE_SHARING` `invite`,
  `set_team_access`): they become Editors of the Space and its sub-Spaces, and
  reach the databases, Skills and automations it links. There is no view-only
  role: offer a Site instead. `set_sub_space_access` off keeps sub-Spaces apart.
- **Remove a member or leave** (`remove_member`, `leave`): the person
  loses the subtree. Keep a copy (default) gives them private copies of what
  they lose and relinks their own Spaces to them; otherwise those links become
  unavailable. The owner hands ownership over
  (`transfer_ownership`) before leaving; only the new owner can hand it back.
- **Site** (`publish_site`, `update_site`, `unpublish_site`): anyone with the
  link, signed out, reaches only declared actions and read-only snapshots; paid
  reads bill the grant issuer. No agent, Skill, automation, upload or
  collaboration; a record Site cannot reach sibling records. Turning it off
  denies the next request.

An unavailable link never switches silently to another source of access: offer
to relink, duplicate or remove it. A Store install is an independent copy with
remapped IDs and three-way updates ([Store publishing](store.md)).
