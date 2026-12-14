# Delivery

The rules behind the skill's author, verify, deliver steps.

A create/edit request authorizes deploying the installed Space unless the user
or policy says preview-only/read-only/no-deploy; that request stops at local artifacts and checks, with no remote mutation.
Store publication is a separate action that needs the user's explicit approval
([Store publishing](store.md)). Data and resource edits apply immediately; only source needs a release.

## Update one Space

- `notis spaces pull <space-id> <dir>` brings source, `resources.json`,
  `skills/<alias>/` and `.notis/space-lock.json`. Keep the lock; never advance a
  stale checkout or create a duplicate to dodge a conflict. Several Spaces in one
  workspace need `--space <key>`.
- `spaces build` freezes source and checks the contract and design. `spaces
  verify` renders fictional fixtures ([Fixtures](fixtures.md)) at 390 and 1440 px
  in EN and FR. Missing browser tooling blocks release: put `agent-browser` on PATH
  (driving it: notis-browser-control, `notis://docs/notis-browser-control`).
- Deploy the frozen, verified snapshot: `spaces deploy <dir> --request-id <id>`,
  or `spaces preview` then `spaces promote <release-id> <dir>`.
- Render the live view; fixtures do not prove live data or access. Report the
  boundary: local-only, deployed/verified, deployed/unverified, failed or
  unknown. A committed release whose live verification failed is deployed but unverified.
  After an uncertain response, read the same request before retrying.

## Create without duplicates

Start with `spaces init`, then reconcile the exact identity and parent Space
before creating one with `LOCAL_NOTIS_MANAGE_SPACE` and a stable `request_id`.
If the first release fails, retry it into the same Space; never create a second one.

## Conflicts and restores

Skills, resources and source commit together; a conflict publishes nothing:
pull fresh, merge, keep the new lock. Restoring old source is a new revision on
a fresh pull and does not revert data.

## Direct CLI Store publication

Only with explicit authorization to bypass the submission page: no personal
data, identifiers, credentials, paths or logs; `--starter` rows wholly
fictional; review `spaces store publish <space-id> --dry-run` first.
`spaces store update <install-id> --dry-run` shows a three-way plan (`keep_mine`
or `take_theirs` per conflict).
