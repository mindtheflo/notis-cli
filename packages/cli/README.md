# @notis_ai/cli

Agent-first Notis CLI for Spaces, Skills and generic tool execution.

## Install

Requires Node.js 22.12.0 or newer (Node 24 LTS recommended). Update Node.js before installing or running the CLI; the CLI never upgrades your host runtime.

Use the Notis CLI through NPX; do not rely on an installed `notis` command. Run `notis login` once to authorize a scoped, revocable OAuth credential in the browser — that is how the CLI signs in everywhere, including on a machine that also runs Notis Desktop.

After local login, the CLI idempotently adds static Notis guidance to detected Codex and Claude Code user instruction files without changing their hooks. Run `notis agents install` when you explicitly want memory hooks that load the user's profile at session start, recall only new relevant memories before prompts, and save completed turns as automatic cross-session context. Codex then asks you to review and trust those hooks once in `/hooks`.

For CI, hosted agents, or internal scripts, pass a non-persisted token with `NOTIS_JWT=<token>`.

## Quick Start

```bash
npx --package @notis_ai/cli@latest -- notis --help
npx --package @notis_ai/cli@latest -- notis login
npx --package @notis_ai/cli@latest -- notis doctor
npx --package @notis_ai/cli@latest -- notis spaces list
npx --package @notis_ai/cli@latest -- notis tools search "list Notis databases"
```

Use `notis login --paste-code` for the HTTPS copy-paste fallback on a remote machine.

## Release channels

`@latest` is the only tag worth documenting, for beta accounts too.

The npm tag has to be chosen before the CLI starts, and the CLI only learns which Notis it talks to once it reads the profile — so no single install command can be right for both environments on its own. Instead the deployment answers the question: `/.well-known/oauth-protected-resource/cli` reports its channel, `notis login` pins it on the profile, and any later run that finds itself on the wrong build hands the whole invocation to the right one before it does anything else.

- `notis doctor` reports `release_channel`, `cli_version`, and a `channel` check.
- `--api-base <url>` decides the build for that one run, so a one-off call against another environment uses the matching CLI.
- `./dev.sh` profiles and source checkouts are never re-executed: whatever you started stays in control.
- `NOTIS_CLI_AUTO_CHANNEL=0` disables the hand-off; `doctor` then reports the mismatch instead of correcting it.

## Profiles

A profile is one account paired with one API endpoint. Every profile keeps its own credential, so switching between them never signs any of them out.

```bash
npx --package @notis_ai/cli@latest -- notis login --profile work
npx --package @notis_ai/cli@latest -- notis profile list
npx --package @notis_ai/cli@latest -- notis profile use work
npx --package @notis_ai/cli@latest -- notis --profile default tools search "..."
```

`notis logout` revokes and removes the OAuth grant for one profile; `--all-profiles` clears every one.

Credential precedence within the selected profile is: an active `./dev.sh` worktree credential, then `NOTIS_JWT`, then the profile's OAuth grant.

`./dev.sh` exposes its test account as a lease-backed `dev-<workspace>-<hash>` profile bound to its loopback backend. The credential stays in the worktree rather than the shared account config. That synthetic profile is the default only inside its active worktree; naming any stored profile with `--profile` runs against that real account instead.

The CLI defaults to `json` output in agent or non-TTY contexts and `table` output in interactive terminals.

## Global Flags

- `--json` — Shortcut for `--output json`
- `--output <table|json|yaml|ndjson>` — Output mode override
- `--non-interactive` — Disable prompts
- `--profile <name>` — Run as a stored profile instead of the active one
- `--api-base <url>` — Override the API base for one invocation
- `--timeout-ms <n>` — Time limit in milliseconds for each call, automatic retries included
- `--idempotency-key <key>` — Override the generated idempotency key for mutating commands
- `--no-retry` (or `NOTIS_NO_RETRY=1`): turn off automatic retries. By default the CLI retries an interrupted tool call (network error, timeout, 502, 503 or 504) when repeating it is safe: a read, or a write with an idempotency key. It makes up to 3 attempts within `--timeout-ms` and reports the count in `meta.attempts`, or `error.details.attempts` on a failure.
- `--agent-name <name>`, `--agent-id <id>`, `--agent-thread <thread>`, `--agent-thread-name <name>` (or `NOTIS_AGENT_NAME`, `NOTIS_AGENT_ID`, `NOTIS_AGENT_THREAD`, `NOTIS_AGENT_THREAD_NAME`): the agent making the call. See Agents declare themselves.

## Agents declare themselves

An agent using the CLI (Claude Code or Codex on your computer, a script, a session on your Cloud Computer) says who it is on every call, so what it writes is its own and not yours: a comment's Author is its name, the comment never counts as yours, and it never wakes the agent that wrote it. Set the variables once for the agent's session, or pass the flags on a call (a flag wins over its variable):

```bash
export NOTIS_AGENT_NAME="fred-and-the-machine"  # a fresh imaginary rock-band name, shown as "Fred And The Machine"
export NOTIS_AGENT_ID="<your session id>"  # your own unique id, such as your T3 thread or Codex session id
export NOTIS_AGENT_THREAD_NAME="PR #3851"  # the name of the thread you work in, shown after your name
```

- Every agent, and every sub-agent, picks a fresh lowercase imaginary rock-band name of its own, so the person sees which one wrote: lowercase letters and digits in at least two words joined by hyphens, 3 to 60 characters, such as `fred-and-the-machine`. A harness or product name (`claude`, `claude-code`, `codex`, `cursor`, `cursor-agent`, `gemini`, `notis`, `t3`, `t3-code`, `opencode`, `agent`, `assistant`, `bot`, also with `-cli` or `-agent`) is no band name. Anything else stops the command before it is sent (`usage_error`; the server answers `invalid_agent_identity`).
- The name is only a name; an id decides which comments are the agent's own. Set `NOTIS_AGENT_ID` (or `--agent-id`) to your own unique id, such as your session id: 3 to 128 letters, digits and `. _ : @ / + -`. Without one, the CLI generates a random id the first time a name is used on a computer, keeps it in `agents.json` next to the CLI config file and sends it with that name on every call, so two agents with the same name on two computers are two agents.
- `NOTIS_AGENT_THREAD_NAME` (or `--agent-thread-name`) names the thread you work in, whatever you call it (a T3 thread title, `PR #3851`): at most 80 characters on one line, shown after your name on your comments and on the Goes to line.
- The CLI tells Notis which harness runs it (Claude Code, Codex, Cursor...) from the variables that harness sets, so your comments show its logo; `NOTIS_AGENT_HARNESS` (`claude_code`, `codex`, `cursor_agent`...) overrides it.
- The name is required whenever an id, a thread or a thread name is set. The thread is an id or link of up to 512 characters without spaces. A Notis thread of yours named in `NOTIS_AGENT_THREAD` gets the replies to the agent's comments. A Notis thread you do not own is ignored; any other value (another tool's session id or link) is kept as a label.
- The declaration names the writer; it never grants access, and Notis records it as declared. A Notis agent's own Cloud Computer command already carries a signed identity, which wins over a declaration.
- A comment thread you wrote in last is yours: when the person replies or answers there, Notis wakes no agent of its own, so you own monitoring the Space. Keep the same `NOTIS_AGENT_NAME` and `NOTIS_AGENT_ID` on reads as on writes (so Notis stamps `read_at`), start with `notis comments list --space <space-id> --status all`, and poll the whole Space with `notis comments list --space <space-id> --since-revision <n>` (or `LOCAL_NOTIS_SPACE_COMMENT_THREADS` `list` with `page: "all"` and `since_revision`), checking at turn boundaries and via a 30–60 s background watcher while waiting for replies; until you read, the person sees that you have not read it yet. The person can hand the thread to a Notis thread with Change.
- Comments are being rolled out: on an account without them the comment tool is not available. Where they are on, comments written through the CLI always need a name, even when you type the command yourself: without one the comment is refused with `agent_name_required`, and a declaration without an id with `agent_id_required`. Other writes made with your own sign-in and no declaration count as yours. A primary agent comments directly under its own name. Only the legacy orchestrator needs a sub-agent to write comments.

## Authentication

### `npx --package @notis_ai/cli@latest -- notis login`

Authorize a CLI profile in a browser with scoped OAuth access.

When to use: Run this once per account you want the CLI to reach. Pass --profile to add a second account without signing the first one out.

Options:
- `--no-browser` — Print the authorization URL without opening a browser.
- `--print-url` — Print the authorization URL even when opening a browser.
- `--mode <mode>` — auto (default) hands the browser callback to a background listener when this command cannot wait; browser waits in-process; link (headless) gives the person a link and a code to compare, then `--approved` waits for their approval; code shows a one-time code to copy.
- `--paste-code` — Alias for --mode code.
- `--timeout-seconds <n>` — Authorization lifetime in seconds (default 300 while waiting in a terminal; 1800 for detached or code hand-offs).
- `--scope <scope>` — OAuth permission to request (repeatable). Default: every permission Notis offers the CLI.
- `--code <code>` — Redeem the code shown in the browser after a non-interactive login.
- `--approved` — Finish a link or code sign-in once the person approved it in their browser: waits for the approval, no code needed.
- `--wait <seconds>` — With --approved: how long to wait for the approval (0 to 1800, default 600).

Examples:
- `npx --package @notis_ai/cli@latest -- notis login`
- `npx --package @notis_ai/cli@latest -- notis login --profile work`
- `npx --package @notis_ai/cli@latest -- notis login --profile nightly --api-base https://api-nightly.notis.ai`
- `npx --package @notis_ai/cli@latest -- notis login --no-browser --print-url`
- `npx --package @notis_ai/cli@latest -- notis login --mode browser`
- `npx --package @notis_ai/cli@latest -- notis login --mode code`
- `npx --package @notis_ai/cli@latest -- notis login --code 4f3c2b1a`
- `npx --package @notis_ai/cli@latest -- notis login --api-base https://api-nightly.notis.ai --mode link --json`
- `npx --package @notis_ai/cli@latest -- notis login --approved`

### `npx --package @notis_ai/cli@latest -- notis logout`

Sign this computer out of one CLI profile: revoke and remove its OAuth credential.

When to use: Use this to disconnect a single account on this computer. Its sign-ins on other computers stay, and other profiles keep their credentials unless you pass --all-profiles.

Options:
- `--all-profiles` — Clear OAuth credentials and pending authorizations from every CLI profile.

Examples:
- `npx --package @notis_ai/cli@latest -- notis logout`
- `npx --package @notis_ai/cli@latest -- notis logout --profile work`
- `npx --package @notis_ai/cli@latest -- notis logout --all-profiles`


## Agent context

### `npx --package @notis_ai/cli@latest -- notis agents install`

Install Notis instructions for local agents and recall/capture hooks where supported.

When to use: Run after login to give local agents (Claude Code, Codex, Cursor, OpenCode, Grok Build, Pi, fx, Muse Code, Antigravity / Google CLI, Kiro, and Grok Bot as a `notis` skill in ~/agent-data/workflows) durable Notis CLI guidance, plus session-start profile context, deduplicated relevant recall, and automatic completed-turn capture for Codex and Claude Code. Hosted Notis sandboxes are skipped unless --recall-only is given: that mode installs only recall hooks into the hosted agent's own config folder, signed in with the session's injected credential.

Options:
- `--agent <id>` — Configure one or more specific harnesses (repeatable or comma-separated: claude-code, codex, opencode, grok-build, pi, fx, cursor, muse, antigravity, kiro, grok-bot).
- `--codex-only` — Configure only Codex.
- `--claude-only` — Configure only Claude Code.
- `--no-memory-hooks` — Install static instructions and remove Notis recall/capture hooks.
- `--recall-only` — Hosted coding agents: install only recall hooks (no capture, no instructions) into CODEX_HOME or CLAUDE_CONFIG_DIR, signed in with the injected NOTIS_JWT.
- `--env-file <path>` — With --recall-only: a shell file each hook sources first to pick up the current injected sign-in.

Examples:
- `npx --package @notis_ai/cli@latest -- notis agents install`
- `npx --package @notis_ai/cli@latest -- notis agents install --agent antigravity`
- `npx --package @notis_ai/cli@latest -- notis agents install --agent grok-bot`
- `npx --package @notis_ai/cli@latest -- notis agents install --codex-only`
- `npx --package @notis_ai/cli@latest -- notis agents install --claude-only`
- `npx --package @notis_ai/cli@latest -- notis agents install --no-memory-hooks`
- `npx --package @notis_ai/cli@latest -- notis agents install --recall-only --codex-only`


## Skills

### `npx --package @notis_ai/cli@latest -- notis skills list`

List every Skill you can see, with its kind, editability and Space links.

When to use: Find a Skill and its exact edit target before reading or editing it, or see what a Space and its sub-Spaces list. Links to Spaces you cannot open are omitted; an unavailable link gives no access.

Options:
- `--space <id>` — Only Skills listed by this Space and, by default, its sub-Spaces.
- `--no-child-spaces` — With --space: direct links of that Space only.
- `--include-disabled` — Include Skills you disabled.
- `--after <cursor>` — Continue from the next cursor of the previous page.
- `--limit <n>` — Page size between 1 and 100 (default 50).

Examples:
- `npx --package @notis_ai/cli@latest -- notis skills list`
- `npx --package @notis_ai/cli@latest -- notis skills list --space <space-id> --no-child-spaces --json`

### `npx --package @notis_ai/cli@latest -- notis skills create <file>`

Create a native Skill, standalone or linked to an editable Space.

When to use: Create complete instructions or files without provider installation. Choose an optional Space destination, dry-run, and keep the exact request key on retry.

Options:
- `--request-id <key>` — Stable creation intent key; reuse after an uncertain reply.
- `--dry-run` — Validate without creating an identity or uploading files.

Examples:
- `npx --package @notis_ai/cli@latest -- notis skills create ./skill.json --request-id create-1 --dry-run`

### `npx --package @notis_ai/cli@latest -- notis skills settings read <skill-id>`

Read a native Skill personal enablement, agent targets and settings revision.

When to use: Inspect direct-owner preferences without changing shared instructions or Space access.

Examples:

### `npx --package @notis_ai/cli@latest -- notis skills settings update <file>`

Update personal native Skill settings with a current revision and stable retry key.

When to use: Enable or disable your agents without changing a shared Skill definition or another Space.

Options:
- `--request-id <key>` — Stable settings intent; reuse after a lost reply.
- `--dry-run` — Validate current ownership and revision without changing settings.

Examples:

### `npx --package @notis_ai/cli@latest -- notis skills read [skill-id]`

Inspect a native Skill through direct ownership or an editable Space link.

When to use: Read the exact target and content version before editing. A Skill ID opens your own Skill, or a Space Skill through a Space where you are an Editor, and answers that link as its target; a Space target uses its current Editor authority, never a personal fallback. A refusal names the Skill and what is missing.

Options:
- `--files` — Include every verified supporting file as base64.
- `--target <json>` — Exact {skill_id} or {space_id,binding_id} read target; do not combine with a Skill ID.

Examples:
- `npx --package @notis_ai/cli@latest -- notis skills read <skill-id> --files`
- `npx --package @notis_ai/cli@latest -- notis skills read --target '{"space_id":"<id>","binding_id":"<binding>"}' --files`

### `npx --package @notis_ai/cli@latest -- notis skills update <file>`

Edit a native Skill through its direct or Space target, preserving its ID and supporting files.

When to use: Use the target/version from skills list or skills read, dry-run, then reuse the same request key and bytes to save or recover a lost reply. The same edit file works for a standalone or a Space target; an optional links key changes where the Skill is listed in the same transaction.

Options:
- `--request-id <key>` — Stable edit intent key; reuse after lost replies.
- `--dry-run` — Check current access, content and revisions without uploading or saving.

Examples:
- `npx --package @notis_ai/cli@latest -- notis skills update ./skill-edit.json --request-id edit-1 --dry-run`

### `npx --package @notis_ai/cli@latest -- notis skills links <skill-id>`

Add, remove or move a Skill between Spaces; the Skill keeps its ID.

When to use: Change where a Skill is listed without editing its content. A move is one add plus one remove in one transaction. You must be an Editor of every Space you touch and able to edit the Skill; removing its last available link keeps it as your own standalone Skill.

Options:
- `--add <json>` — JSON array of {space_id, space_revision, alias?} links to add; alias defaults to the Skill name.
- `--remove <json>` — JSON array of {binding_id, binding_revision} links to remove, from skills list.
- `--request-id <key>` — Stable intent key; reuse it unchanged when retrying this change.

Examples:
- `npx --package @notis_ai/cli@latest -- notis skills links <skill-id> --add '[{"space_id":"<space-id>","space_revision":3}]' --request-id link-1`
- `npx --package @notis_ai/cli@latest -- notis skills links <skill-id> --add '[{"space_id":"<to-space-id>","space_revision":3}]' --remove '[{"binding_id":"<binding-id>","binding_revision":2}]' --request-id move-1`

### `npx --package @notis_ai/cli@latest -- notis skills sync`

Synchronize account skills and keep the four Notis base skills current.

When to use: Run manually whenever local agent skills should be reconciled. Manual runs ignore the Desktop automatic-sync preference.

Options:
- `--electron-repeat` — Honor the automatic Desktop sync preference (used by Notis Desktop).

Examples:
- `npx --package @notis_ai/cli@latest -- notis skills sync`
- `npx --package @notis_ai/cli@latest -- notis skills sync --json`


## Spaces

Build, verify and publish Space views, their linked Skills and resources. The product `notis-spaces` skill owns the workflow and the consequences of links, moves and the bin.

### `npx --package @notis_ai/cli@latest -- notis spaces history list <space-id>`

Read a Space’s saved view versions, newest first.

When to use: Inspect when and by whom a view changed, before restoring or undoing a change.

Options:
- `--before <revision>` — Read versions before this cursor.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces history list <space-id>`

### `npx --package @notis_ai/cli@latest -- notis spaces history restore <space-id>`

Republish a saved view and its settings as a new version; records stay unchanged.

When to use: Restore a chosen version, or undo your last change using the version immediately before it.

Options:
- `--target-revision <revision>` — The saved version to restore.
- `--revision <revision>` — Current Space metadata revision from history list.
- `--request-id <id>` — Stable restore request ID; reuse on retry.
- `--dry-run` — Check current access, bindings and saved source without publishing.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces history restore <space-id> --target-revision 2 --revision 5 --request-id undo-last-change --dry-run`

### `npx --package @notis_ai/cli@latest -- notis spaces history read <space-id>`

Read the files of one saved Space version.

When to use: See exactly what a saved version contained, before comparing or restoring it. Editors only.

Options:
- `--revision <revision>` — The saved version from history list.
- `--path <path>` — Read only this file or folder.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces history read <space-id> --revision 3 --path app/page.tsx`

### `npx --package @notis_ai/cli@latest -- notis spaces history diff <space-id>`

Compare two saved Space versions, or one with the current version.

When to use: See what changed between versions. Prints the unified diff; pass --json for the full comparison.

Options:
- `--from <revision>` — The older saved version.
- `--to <revision>` — The newer saved version, or current (default).
- `--path <path>` — Compare only this file or folder.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces history diff <space-id> --from 3`
- `npx --package @notis_ai/cli@latest -- notis spaces history diff <space-id> --from 3 --to 5 --json`

### `npx --package @notis_ai/cli@latest -- notis spaces history name <space-id>`

Name a saved Space version, or clear its name.

When to use: Mark a version worth keeping, such as a launch. Named versions are kept past the usual retention.

Options:
- `--revision <revision>` — The saved version from history list.
- `--name <name>` — The version name.
- `--clear` — Remove the version name.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces history name <space-id> --revision 3 --name "Launch"`
- `npx --package @notis_ai/cli@latest -- notis spaces history name <space-id> --revision 3 --clear`

### `npx --package @notis_ai/cli@latest -- notis spaces history delete <space-id>`

Delete one saved Space version for good.

When to use: Only when the user asked to delete this version. It cannot be restored afterwards.

Options:
- `--revision <revision>` — The saved version from history list.
- `--yes` — Confirm the user asked to delete this version for good.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces history delete <space-id> --revision 3 --yes`

### `npx --package @notis_ai/cli@latest -- notis spaces screenshot <url>`

Capture a full-height PNG of a live view with your current access.

When to use: Check the actual deployed view; writes are blocked and current access is checked again before any output is saved.

Options:
- `--width <pixels>` — 1440 (default) or 390.
- `--view-as <audience>` — public: render the view as the public sees it (no editor-only parts).
- `--output-dir <path>` — New output directory; defaults to a unique .notis/renders directory. Existing files are never overwritten.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces screenshot <view-link> --width 390`

### `npx --package @notis_ai/cli@latest -- notis spaces init <name> [dir]`

Scaffold an editable collection view with first-party record components.

When to use: Start a local Space collection source for an existing linked database. Does not create or deploy remote resources.

Options:
- `--database-key <key>` — Portable key of the database this Space links.
- `--path <path>` — Descriptive view path; defaults to records.
- `--title-property <id>` — Canonical title/number property ID, or the title column (default).

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces init Notes ./notes --database-key notes --path notes`

### `npx --package @notis_ai/cli@latest -- notis spaces navigation bind <space-id>`

Bind a named destination for the next source publication without granting target access.

When to use: Connect a portable navigation alias to an existing Space or exact record before building and publishing.

Options:
- `--alias <name>` — Declared portable navigation alias.
- `--target <json>` — Exact {space_id,document_id?}, or null to remove the draft binding.
- `--revision <number>` — Current source Space metadata revision.
- `--dry-run` — Check current source/target access and revision without changing anything.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces navigation bind <space-id> --alias history --target '{"space_id":"<history-id>"}' --revision 2 --dry-run`

### `npx --package @notis_ai/cli@latest -- notis spaces resources name <space-id> <binding-id>`

Give an included resource a portable alias before the first source revision.

When to use: Prepare staged resources for source authoring without replacing their IDs, scope or owners.

Options:
- `--alias <name>` — Stable lowercase alias to use in source.
- `--revision <number>` — Current Space metadata revision.
- `--dry-run` — Check naming, current access and revision without changing metadata.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces resources name <space-id> <binding-id> --alias weekly-report --revision 0 --dry-run`

### `npx --package @notis_ai/cli@latest -- notis spaces links list <space-id>`

List the databases, Skills, automations and records linked into one Space.

When to use: Find a link binding and its revision before removing it, including a link left behind by a deleted Skill.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces links list <space-id>`

### `npx --package @notis_ai/cli@latest -- notis spaces records <space-id> <binding>`

List the records of one database linked into a Space you edit: record key and title, oldest first, one page at a time.

When to use: Find the record keys and titles of a linked database, for example to write fixtures or link to one record. Editors only; anyone else reads through the Space's declared actions.

Options:
- `--limit <number>` — Records per page, 1 to 100; defaults to 20.
- `--offset <number>` — Zero-based start; pass next_offset from the previous page.
- `--record <record-key>` — Fixed record context, when this is a record-scoped Space.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces records <space-id> tasks --limit 20`

### `npx --package @notis_ai/cli@latest -- notis spaces links remove <space-id> <binding-id>`

Remove one database, Skill or automation link from a Space by its binding.

When to use: Unlist a resource from a Space you edit, including a link whose Skill was deleted. The resource keeps its ID; removing the last available link of a live resource keeps it as its owner's standalone resource.

Options:
- `--revision <number>` — Current binding revision from spaces links list.
- `--request-id <key>` — Stable intent key; reuse it unchanged when retrying this removal.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces links remove <space-id> <binding-id> --revision 1 --request-id remove-link-1`

### `npx --package @notis_ai/cli@latest -- notis spaces folder <space-id>`

Show the folder a Space works in on your Cloud Computer or this computer, or map it to a folder of your own.

When to use: Find where a Space keeps its files and builds, or point it at an existing project folder. Each person maps their own folder; clearing a mapping goes back to the Space's own folder, which is never deleted by it.

Options:
- `--map <path>` — Use this folder instead: inside /home/user on the Cloud Computer, absolute or ~/ on this computer.
- `--unmap` — Go back to the Space's own folder.
- `--target <where>` — cloud (default) for the Cloud Computer, desktop for this computer through Notis Desktop.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces folder <space-id>`
- `npx --package @notis_ai/cli@latest -- notis spaces folder <space-id> --map /home/user/my-app`
- `npx --package @notis_ai/cli@latest -- notis spaces folder <space-id> --target desktop --map ~/code/my-app`
- `npx --package @notis_ai/cli@latest -- notis spaces folder <space-id> --unmap`

### `npx --package @notis_ai/cli@latest -- notis spaces aliases list`

List the old App page links you manage and the Space each one opens.

When to use: Find an old App page link that opens a binned Space (trashed: true) before repointing it.

Options:
- `--legacy-id <id>` — Old App ID the links belong to.
- `--kind <kind>` — app (default), report or html.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces aliases list --legacy-id <app-id>`

### `npx --package @notis_ai/cli@latest -- notis spaces aliases repoint`

Point one old App page link at a live Space you edit.

When to use: Repair an old App page link whose Space was binned. You must own the old App or edit the Space the link opens now, and edit the new Space; everyone who opens the link still needs their own access to it.

Options:
- `--legacy-id <id>` — Old App ID the link belongs to.
- `--route <slug>` — Old App page route from spaces aliases list.
- `--space <space-id>` — Live Space the old link should open.
- `--expected-space <space-id>` — Space the link opens now; the change is refused if it moved since you listed it.
- `--selection-param <name>` — Declared view parameter that receives the old page selection, if any.
- `--request-id <key>` — Stable intent key; reuse it unchanged when retrying this change.
- `--dry-run` — Check authority and the new Space without changing the link.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces aliases repoint --legacy-id <app-id> --route pages --space <space-id> --expected-space <binned-space-id> --request-id repoint-pages --dry-run`

### `npx --package @notis_ai/cli@latest -- notis spaces pull <space-id> [dir]`

Pull one editable Space source snapshot, its resource list and its Skill folders into an empty directory.

When to use: Edit a Space you can administer: the source, its links (resources.json) and every editable linked Skill (skills/<alias>/) arrive together, with a local lock file so a later deploy sends only what you changed.

Options:
- `--revision <number>` — Exact published source revision; defaults to the current one.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces pull <space-id> ./space-source`

### `npx --package @notis_ai/cli@latest -- notis spaces verify [dir]`

Render one frozen Space with offline fixtures and validate its current action authorizations.

When to use: Check immutable build bytes and authoring compatibility without executing actions or publishing.

Options:
- `--space <key>` — Exact source key from the workspace index. Optional when the workspace holds one Space.
- `--space-id <id>` — Exact existing destination Space. Optional in a pulled workspace: the Space it was pulled from.
- `--reuse-grants <json>` — Explicit action-key to saved-grant-ID map. Otherwise your own connections are used.
- `--reuse-grants-only` — Never authorize new actions. Reuse only the supplied saved grants; other declarations remain unavailable. Requires existing bound databases.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces verify . --space overview --space-id <space-id>`

### `npx --package @notis_ai/cli@latest -- notis spaces preview [dir]`

Seal a checked unpublished revision of the same Space and return its authenticated preview link.

When to use: Review a checked candidate using current Editor access without changing live source or cloning the Space.

Options:
- `--space <key>` — Exact source key from the workspace index. Optional when the workspace holds one Space.
- `--space-id <id>` — Exact existing destination Space. Optional in a pulled workspace: the Space it was pulled from.
- `--reuse-grants <json>` — Explicit action-key to saved-grant-ID map. Otherwise your own connections are used.
- `--reuse-grants-only` — Never authorize new actions. Reuse only the supplied saved grants; other declarations remain unavailable. Requires existing bound databases.
- `--request-id <key>` — Stable intent key. Reuse after timeouts or lost replies.
- `--dry-run` — Validate without uploading or publishing.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces preview . --space overview --space-id <space-id> --request-id release-1`

### `npx --package @notis_ai/cli@latest -- notis spaces deploy [dir]`

Publish one built Space with a retry-safe, independent source revision.

When to use: Update only the selected existing Space; this does not publish to the Store or change siblings.

Options:
- `--space <key>` — Exact source key from the workspace index. Optional when the workspace holds one Space.
- `--space-id <id>` — Exact existing destination Space. Optional in a pulled workspace: the Space it was pulled from.
- `--reuse-grants <json>` — Explicit action-key to saved-grant-ID map. Otherwise your own connections are used.
- `--reuse-grants-only` — Never authorize new actions. Reuse only the supplied saved grants; other declarations remain unavailable. Requires existing bound databases.
- `--request-id <key>` — Stable intent key. Reuse after timeouts or lost replies.
- `--dry-run` — Validate without uploading or publishing.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces deploy . --space overview --space-id <space-id> --request-id release-1`

### `npx --package @notis_ai/cli@latest -- notis spaces promote <release-id> [dir]`

Publish the exact sealed Space revision, with its pending Skill and link changes, after current permission and concurrency checks.

When to use: Finish a reviewed preview without rebuilding or substituting a different candidate. The Skill edits, new Skills and list changes the preview carried go live in the same transaction.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces promote <release-id>`

### `npx --package @notis_ai/cli@latest -- notis spaces abandon <release-id>`

Close an unpublished Space preview without changing its live source, Skills or links, or deleting action history.

When to use: Stop using a candidate while preserving live source and completed effects.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces abandon <release-id>`

### `npx --package @notis_ai/cli@latest -- notis spaces list`

List Spaces currently available to your account.

When to use: Discover accessible Spaces without exposing an issuer-wide resource catalogue.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces list`

### `npx --package @notis_ai/cli@latest -- notis spaces get <space-id>`

Read one accessible Space and its scoped resources.

When to use: Inspect the current published revision and named capabilities before executing.

Options:
- `--record <record-key>` — Fixed record context, when this is a record-scoped Space.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces get <space-id>`

### `npx --package @notis_ai/cli@latest -- notis spaces action <space-id> <action-id>`

Execute a declared action using its saved authorization.

When to use: Use Space capabilities as the actual actor, with the saved issuer connection and payer.

Options:
- `--revision <number>` — Exact published source revision.
- `--preview-release <id>` — Exact sealed candidate ID; requires current Editor access.
- `--schema-revision <number>` — Native schema revision; required for native row writes.
- `--inputs <json>` — Declared action input values; defaults to {}.
- `--record <record-key>` — Fixed record context, when this is a record-scoped Space.
- `--request-id <key>` — Stable intent key. Reuse after timeouts or lost replies.
- `--dry-run` — Validate current access and action inputs without executing or billing.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces action <space-id> refresh --revision 1 --inputs '{}' --request-id refresh-1 --dry-run`

### `npx --package @notis_ai/cli@latest -- notis spaces viewer-read <space-id> <operation>`

Run one declared viewer read as yourself.

When to use: Check what an explorer Space shows you: the databases or Skills you can open, with your own access and never an issuer grant.

Options:
- `--revision <number>` — Exact published source revision.
- `--preview-release <id>` — Exact sealed candidate ID; requires current Editor access.
- `--input <json>` — Read input, e.g. {"database_id":"<id>"}; defaults to {}.
- `--record <record-key>` — Fixed record context, when this is a record-scoped Space.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces viewer-read <space-id> list_databases --revision 3`
- `npx --package @notis_ai/cli@latest -- notis spaces viewer-read <space-id> query_database --revision 3 --input '{"database_id":"<id>","request":{"page_size":20}}'`

### `npx --package @notis_ai/cli@latest -- notis spaces grants list <space-id>`

Inspect authorization records for a Space you can edit.

When to use: Inspect issuers and exact constraints without exposing connection secrets.

Options:
- `--record <record-key>` — Fixed record context, when this is a record-scoped Space.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces grants list <space-id>`

### `npx --package @notis_ai/cli@latest -- notis spaces grants create <space-id>`

Authorize an exact template using your current connection.

When to use: Create a Space-bound authorization; the server resolves the signed-in issuer connection.

Options:
- `--template <file>` — Canonical action template JSON file.
- `--record <record-key>` — Fixed record context, when this is a record-scoped Space.
- `--request-id <key>` — Stable intent key. Reuse after timeouts or lost replies.
- `--dry-run` — Validate the template and Editor access without creating a grant.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces grants create <space-id> --template action.json --request-id grant-1 --dry-run`

### `npx --package @notis_ai/cli@latest -- notis spaces grants revoke <grant-id>`

Revoke one saved Space authorization.

When to use: Stop future dispatches for an authorization you issued or can administer.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces grants revoke <grant-id>`

### `npx --package @notis_ai/cli@latest -- notis spaces store list`

List Space Store listings you can see.

When to use: Find Space templates published to your team or approved for everyone, and your own listings.

Options:
- `--channel <team|public>` — Only one channel.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store list --channel team`

### `npx --package @notis_ai/cli@latest -- notis spaces store get <listing-id>`

Read one Store listing with its versions and your installs.

When to use: Check what a listing contains, its review state and whether your copies have an update.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store get <listing-id>`

### `npx --package @notis_ai/cli@latest -- notis spaces store installs`

List the Spaces you installed from the Store.

When to use: See which installed copies have an update or conflicts to resolve.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store installs`

### `npx --package @notis_ai/cli@latest -- notis spaces store check <listing-id>`

Check a Store listing, or the update of an installed copy, before installing it.

When to use: Always before store install or store update: it returns the risks in plain words, a recommendation, the trust line of a Space shared by link and a receipt valid one hour. Tell the person, wait for their yes, then install with --receipt and --confirmed.

Options:
- `--install <install-id>` — Check only what the update of this installed copy changes.
- `--locale <en|fr>` — The person's language for the risks and the trust line.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store check <listing-id>`
- `npx --package @notis_ai/cli@latest -- notis spaces store check <listing-id> --install <install-id> --locale fr`

### `npx --package @notis_ai/cli@latest -- notis spaces store publish <space-id>`

Publish what a Space's source lists in store.ships as the next Store version.

When to use: Share a Space you own as an installable template: link and team listings publish at once, public ones wait for review. A link listing never shows in the Store; only people with its link see it. Only what the root's defineSpace lists in store: { ships: { <source key>: [<alias>, ...] } } ships; every other sub-Space and linked item stays private, and publishing (an update of an existing listing included) is refused until that list is deployed. The result (and --dry-run) names what ships and what stays private under ships. Notis runs the same safety scan and Owner check as the submission page and explains any refusal, including a shipped view that reads or writes a database that stays private.

Options:
- `--channel <link|team|public>` — Where to publish: anyone with the link, your team or everyone.
- `--metadata <json>` — Listing name, tagline, description, category, icon, accent.
- `--starter <json>` — Starter row IDs per database ({"<database-id>":["<record-key>"]}).
- `--notes <text>` — Release notes for this version.
- `--request-id <key>` — Stable intent key. Reuse after timeouts or lost replies.
- `--dry-run` — Show what ships and stays private, the package counts and the review diff without publishing.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store publish <space-id> --channel team --request-id publish-1 --dry-run`
- `npx --package @notis_ai/cli@latest -- notis spaces store publish <space-id> --channel link --request-id share-link-1`

### `npx --package @notis_ai/cli@latest -- notis spaces store install <listing-id>`

Install a Store listing as your own independent copy.

When to use: Add a published Space template to your account after store check and the person's yes; your copy keeps your changes on later updates and its automations arrive paused.

Options:
- `--name <name>` — Name of the installed top Space.
- `--parent <space-id>` — Install under one of your Spaces.
- `--receipt <receipt-id>` — The receipt_id store check returned for this exact version.
- `--confirmed` — The person said yes to the risks store check reported.
- `--request-id <key>` — Stable intent key. Reuse after timeouts or lost replies.
- `--dry-run` — Show what the copy contains without installing.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store install <listing-id> --request-id install-1 --receipt <receipt-id> --confirmed`

### `npx --package @notis_ai/cli@latest -- notis spaces store update <install-id>`

Update an installed copy, keeping your changes, or resolve its conflicts.

When to use: Take a newer Store version: unchanged parts update, your edits stay, and parts both sides changed become conflicts you resolve.

Options:
- `--resolve <json>` — Per conflict key: "keep_mine" or "take_theirs".
- `--receipt <receipt-id>` — The receipt_id store check returned for this exact version.
- `--confirmed` — The person said yes to the risks store check reported.
- `--request-id <key>` — Stable intent key. Reuse after timeouts or lost replies.
- `--dry-run` — Show the three-way plan without changing anything.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store update <install-id> --request-id update-1 --dry-run`
- `npx --package @notis_ai/cli@latest -- notis spaces store update <install-id> --request-id update-1 --receipt <receipt-id> --confirmed`
- `npx --package @notis_ai/cli@latest -- notis spaces store update <install-id> --resolve '{"skill:<key>":"keep_mine"}' --request-id resolve-1`

### `npx --package @notis_ai/cli@latest -- notis spaces store unpublish <listing-id>`

Stop new installs of a Store listing.

When to use: Withdraw a listing: existing copies keep working and a version waiting for review is withdrawn.

Options:
- `--request-id <key>` — Stable intent key. Reuse after timeouts or lost replies.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store unpublish <listing-id> --request-id unpublish-1`

### `npx --package @notis_ai/cli@latest -- notis spaces store review-queue`

List Store review submissions waiting for an operator decision or already decided.

When to use: Notis Store operators only: inspect pending public Store reviews (or completed history with --history) with their current revision and staged recommendation.

Options:
- `--history` — Read decided Store reviews instead of the pending queue.
- `--offset <n>` — Pagination offset from next_offset.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store review-queue`
- `npx --package @notis_ai/cli@latest -- notis spaces store review-queue --history --offset 25`

### `npx --package @notis_ai/cli@latest -- notis spaces store review-decide <submission-id>`

Approve or reject a reviewed public Store submission (Store operators only).

When to use: Notis Store operators only: commit approve or reject on a submission awaiting decision using its exact updated_at revision.

Options:
- `--decision <approve|reject>` — Decision to commit: approve or reject.
- `--revision <iso>` — Exact updated_at timestamp of the reviewed submission.
- `--summary <text>` — Publisher feedback (required when --decision reject).

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store review-decide <submission-id> --decision approve --revision <updated_at>`
- `npx --package @notis_ai/cli@latest -- notis spaces store review-decide <submission-id> --decision reject --revision <updated_at> --summary "Fix missing delete button."`

### `npx --package @notis_ai/cli@latest -- notis spaces store submit <submission-id>`

Submit a prepared Store submission to public review, team, or link channel.

When to use: Publish a prepared submission (from store_prepare / store_submission_update) once can_publish is true; public submissions automatically start the Store review run.

Options:
- `--channel <public|team|link>` — Target channel: public, team or link.
- `--team-id <id>` — Team ID when publishing to --channel team.
- `--notes <text>` — Release notes for this Store version.
- `--request-id <key>` — Stable intent key. Reuse after timeouts or lost replies.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces store submit <submission-id> --channel public --request-id submit-v9`

### `npx --package @notis_ai/cli@latest -- notis spaces build [dir]`

Build one independent Space and save its frozen source/artifact snapshot.

When to use: Prepare a selected Space for verification without publishing it or changing siblings.

Options:
- `--space <key>` — Exact source key from the workspace Space index. Optional when the workspace holds one Space.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces build . --space overview`

### `npx --package @notis_ai/cli@latest -- notis spaces inspect [dir]`

Inspect one local Space definition and its declared capabilities.

When to use: Read the selected source definition without loading sibling definitions or account resources.

Options:
- `--space <key>` — Exact source key from the workspace Space index. Optional when the workspace holds one Space.

Examples:
- `npx --package @notis_ai/cli@latest -- notis spaces inspect . --space overview`


## Comments

List, filter, read, create, reply to, answer and manage Space comment threads with the same operations as the Portal: Focus (`--waiting`), Later (`--later`), conversation-linked threads (`--thread`), per-Space pagination, attachments, links and routing. The `notis-work-in-comment` base skill owns the commenting, question, reply and Space-monitoring workflow. Every comment write through the CLI requires a named agent (`--agent-name` / `NOTIS_AGENT_NAME` or a managed session).

### `npx --package @notis_ai/cli@latest -- notis comments list`

List comment threads across all Spaces and conversations, for one conversation thread, or inside one Space/conversation.

When to use: Inspect open, waiting (Focus), Later, Done, or conversation-linked comment threads with the same filters as the Portal.

Options:
- `--space <space-id>` — List comments of one Space (paginated by thread, or all comments of one --page).
- `--conversation <thread-id>` — List comments written inside one conversation.
- `--page <record-key|home|all>` — Page of the Space: a record key, "home" for the Space home, or "all" (default).
- `--thread <thread-id>` — Filter to comment threads linked to one of your conversation threads.
- `--waiting` — Focus: list only open comment threads waiting for you (not Later), without truncation by non-waiting threads.
- `--later` — Later: list only open comment threads you put off with Later.
- `--done` — With --thread: include archived (Done) comment threads linked to that conversation too.
- `--status <open|done|all>` — With --space or --conversation: thread status filter (open by default).
- `--limit <count>` — With --space or --conversation: maximum comment threads to return (1 to 200; default 50).
- `--before <cursor>` — With --space or --conversation: pagination cursor from the previous response’s next field.
- `--since-revision <n>` — With --space or --conversation: read only comments changed after this revision number.
- `--root <comment-id>` — With --space or --conversation: fetch only specific comment thread(s) by comment ID (repeatable).
- `--include <comment-id>` — With --space or --conversation: include specific comment thread(s) regardless of status/page (repeatable).

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments list --waiting`
- `npx --package @notis_ai/cli@latest -- notis comments list --thread <thread-id>`
- `npx --package @notis_ai/cli@latest -- notis comments list --thread <thread-id> --done`
- `npx --package @notis_ai/cli@latest -- notis comments list --space <space-id> --status open --limit 50`
- `npx --package @notis_ai/cli@latest -- notis comments list --space <space-id> --page home`
- `npx --package @notis_ai/cli@latest -- notis comments list --conversation <thread-id>`

### `npx --package @notis_ai/cli@latest -- notis comments waiting`

Count unanswered comment threads waiting for you across all Spaces, pages and conversations.

When to use: Quickly see which Spaces, pages and conversations have comments waiting for you, matching the Portal sidebar counts.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments waiting`
- `npx --package @notis_ai/cli@latest -- notis comments waiting --json`

### `npx --package @notis_ai/cli@latest -- notis comments read <comment-id>`

Read one full comment thread (first comment and all replies).

When to use: Inspect every message, question, option, answer and attachment in one comment thread by its root or any reply ID.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments read <comment-id>`

### `npx --package @notis_ai/cli@latest -- notis comments create [space-id]`

Start a new comment thread on a Space, page, or conversation.

When to use: Post a new comment or question (check, choice or input) on a Space page or inside a conversation. Requires a named agent (--agent-name / NOTIS_AGENT_NAME or a managed session).

Options:
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.
- `--body <text>` — Comment text (required unless --file is attached).
- `--page <record-key|home>` — Target page record key, or "home" for the Space home (default).
- `--view <path>` — Optional view path the page shows in.
- `--anchor-mode <page|text|point|box|items|time>` — Anchor mode (default page).
- `--quote <text>` — Quoted passage for --anchor-mode text.
- `--prefix <text>` — Text before --quote for --anchor-mode text.
- `--suffix <text>` — Text after --quote for --anchor-mode text.
- `--field <name>` — Field name for --anchor-mode text.
- `--anchor-key <uuid>` — Anchored record key (repeatable for --anchor-mode items).
- `--x <0..1>` — Horizontal coordinate (0 to 1) for point or box.
- `--y <0..1>` — Vertical coordinate (0 to 1) for point or box.
- `--w <0..1>` — Box width (0 to 1) for box.
- `--h <0..1>` — Box height (0 to 1) for box.
- `--time-start <seconds>` — Start timestamp in seconds for --anchor-mode time.
- `--time-end <seconds>` — End timestamp in seconds for --anchor-mode time.
- `--needs <none|check|choice|input>` — What the person must do: check, choose one of --option, or type an answer.
- `--option <text>` — One choice for --needs choice (repeatable, up to 20).
- `--recommended <option>` — The option you recommend (must match one of --option exactly).
- `--option-detail <option=detail>` — One short detail line under an option (repeatable).
- `--option-details <json>` — JSON object mapping option names to short detail lines.
- `--file <path>` — Local file to upload and attach to the comment (repeatable, up to 10 files, 8 MB each).
- `--request-id <id>` — Stable idempotency key; reuse on retry so the comment is never written twice.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments create <space-id> --body "Ready for review."`
- `npx --package @notis_ai/cli@latest -- notis comments create --conversation <thread-id> --body "Please clarify step 2."`
- `npx --package @notis_ai/cli@latest -- notis comments create <space-id> --page <record-key> --body "Ship today?" --needs choice --option "Ship" --option "Wait" --recommended "Ship"`

### `npx --package @notis_ai/cli@latest -- notis comments reply <comment-id>`

Reply to an existing comment thread.

When to use: Post a reply in a comment thread (optionally answering a question via --answer-to or asking a follow-up). Reopens archived threads.

Options:
- `--body <text>` — Reply text (required unless --file is attached).
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.
- `--answer-to <comment-id>` — Comment ID of the question in this thread that this reply answers.
- `--needs <none|check|choice|input>` — What the person must do: check, choose one of --option, or type an answer.
- `--option <text>` — One choice for --needs choice (repeatable, up to 20).
- `--recommended <option>` — The option you recommend (must match one of --option exactly).
- `--option-detail <option=detail>` — One short detail line under an option (repeatable).
- `--option-details <json>` — JSON object mapping option names to short detail lines.
- `--file <path>` — Local file to upload and attach to the comment (repeatable, up to 10 files, 8 MB each).
- `--request-id <id>` — Stable idempotency key; reuse on retry.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments reply <comment-id> --body "Done and verified."`
- `npx --package @notis_ai/cli@latest -- notis comments reply <comment-id> --answer-to <question-id> --body "Tuesday at 10:00"`

### `npx --package @notis_ai/cli@latest -- notis comments answer <comment-id>`

Record an answer on a comment question (check, choice or input).

When to use: Answer a comment’s question with the chosen option or text. Agents can close their own questions once decided.

Options:
- `--answer <text>` — The answer value (must match one of the options for needs=choice).
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments answer <comment-id> --answer "Ship"`

### `npx --package @notis_ai/cli@latest -- notis comments edit <comment-id>`

Edit the body of a comment you wrote.

When to use: Correct or update the text of an existing comment you authored.

Options:
- `--body <text>` — Replacement comment text.
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments edit <comment-id> --body "Updated wording."`

### `npx --package @notis_ai/cli@latest -- notis comments delete <comment-id>`

Delete a comment (soft delete; first comments move to the Bin).

When to use: Delete a comment you authored (or, as a person with edit rights, another comment in the Space or conversation).

Options:
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments delete <comment-id>`

### `npx --package @notis_ai/cli@latest -- notis comments restore <comment-id>`

Restore a deleted comment back to open.

When to use: Undo deleting a comment.

Options:
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments restore <comment-id>`

### `npx --package @notis_ai/cli@latest -- notis comments archive <comment-id>`

Mark a comment thread Done (archived).

When to use: Archive an open comment thread by its first comment ID (people only; agents are refused by policy).

Options:
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments archive <comment-id>`

### `npx --package @notis_ai/cli@latest -- notis comments unarchive <comment-id>`

Reopen an archived (Done) comment thread.

When to use: Move a Done comment thread back to open (people only; agents are refused by policy).

Options:
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments unarchive <comment-id>`

### `npx --package @notis_ai/cli@latest -- notis comments later <comment-id>`

Put an open comment thread off to Later, or bring it back with --undo.

When to use: Defer an open comment thread out of Focus into Later (for you only), or bring it back immediately.

Options:
- `--undo` — Bring the thread back from Later immediately (sends later: false).
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments later <comment-id>`
- `npx --package @notis_ai/cli@latest -- notis comments later <comment-id> --undo`

### `npx --package @notis_ai/cli@latest -- notis comments links <comment-id...>`

Inspect which conversation threads one or more comment threads go to.

When to use: Check the ordered conversation links (primary first) or outside-agent claims for comment threads.

Options:
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments links <comment-id>`
- `npx --package @notis_ai/cli@latest -- notis comments links <comment-id-1> <comment-id-2>`

### `npx --package @notis_ai/cli@latest -- notis comments link <comment-id>`

Link a comment thread to an existing conversation thread or a new thread on a harness.

When to use: Route replies on a comment thread to a specific Notis conversation thread, a new harness thread, or none.

Options:
- `--thread <thread-id>` — Link to an existing conversation thread ID of yours.
- `--new-thread <harness>` — Start a new thread on this harness with the next reply (e.g. notis, codex, claude, none).
- `--no-primary` — Add after existing links instead of putting it first.
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments link <comment-id> --thread <thread-id>`
- `npx --package @notis_ai/cli@latest -- notis comments link <comment-id> --new-thread codex`

### `npx --package @notis_ai/cli@latest -- notis comments unlink <comment-id>`

Remove a conversation thread link from a comment thread.

When to use: Disconnect a linked conversation thread (or pending new-thread link with --pending) from a comment thread.

Options:
- `--thread <thread-id>` — Linked conversation thread ID to remove.
- `--pending` — Remove the pending new-thread link (thread_id: null).
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments unlink <comment-id> --thread <thread-id>`
- `npx --package @notis_ai/cli@latest -- notis comments unlink <comment-id> --pending`

### `npx --package @notis_ai/cli@latest -- notis comments page-link <comment-id>`

Get the Portal path that opens a comment thread on its page or conversation.

When to use: Get the exact page link and in-place view link for a comment thread (root or reply ID).

Options:
- `--space <space-id>` — Optional Space ID to pin the comment to one Space.
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments page-link <comment-id>`

### `npx --package @notis_ai/cli@latest -- notis comments marks [space-id]`

List a Space’s or conversation’s open comment threads marked Later or currently Running.

When to use: Match the Portal Comments switch’s Later and Running views for one Space or conversation.

Options:
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments marks <space-id>`
- `npx --package @notis_ai/cli@latest -- notis comments marks --conversation <thread-id>`

### `npx --package @notis_ai/cli@latest -- notis comments viewer [space-id]`

Inspect your comment permissions, people and outside agents for a Space or conversation.

When to use: Check whether you can edit/comment on a Space or conversation and see who can be @mentioned there.

Options:
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments viewer <space-id>`
- `npx --package @notis_ai/cli@latest -- notis comments viewer --conversation <thread-id>`

### `npx --package @notis_ai/cli@latest -- notis comments best-match [space-id]`

Find the conversation thread a new comment on a Space, page, or conversation would route to.

When to use: Preview the Portal’s default routing target for a new comment before creating or linking one.

Options:
- `--conversation <thread-id>` — Conversation thread ID for comments inside a conversation.
- `--page <record-key>` — Optional record key of the page.
- `--page-context <json>` — Optional page context JSON object.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments best-match <space-id>`
- `npx --package @notis_ai/cli@latest -- notis comments best-match <space-id> --page <record-key>`
- `npx --package @notis_ai/cli@latest -- notis comments best-match --conversation <thread-id>`

### `npx --package @notis_ai/cli@latest -- notis comments thread-ranks`

List your conversation threads ranked by recent use (the Portal thread picker order).

When to use: Order conversation threads the same way the Portal’s comment thread picker does.

Examples:
- `npx --package @notis_ai/cli@latest -- notis comments thread-ranks`


## Views

### `npx --package @notis_ai/cli@latest -- notis views find`

Find the views you can open for a record, database, view link, Space or search.

When to use: Get fresh view-qualified links and declared URL parameters before citing or opening a view.

Options:
- `--record-key <id>` — Find views that show this exact native record.
- `--database-id <id>` — Find views over this database.
- `--url <url>` — Resolve this view link and its current parameters.
- `--space-id <id>` — Describe this Space view.
- `--query <text>` — Search accessible view names, descriptions and readable context.

Examples:
- `npx --package @notis_ai/cli@latest -- notis views find --record-key <record-key>`
- `npx --package @notis_ai/cli@latest -- notis views find --url <view-link>`
- `npx --package @notis_ai/cli@latest -- notis views find --query inbox`

### `npx --package @notis_ai/cli@latest -- notis views render <url>`

Render a live view as Markdown and a full-height PNG with your current access.

When to use: Check the actual deployed view; writes are blocked and current access is checked again before any output is saved.

Options:
- `--outputs <kinds>` — Comma-separated markdown,screenshot (default both).
- `--width <pixels>` — 1440 (default) or 390.
- `--view-as <audience>` — public: render the view as the public sees it (no editor-only parts).
- `--output-dir <path>` — New output directory; defaults to a unique .notis/renders directory. Existing files are never overwritten.

Examples:
- `npx --package @notis_ai/cli@latest -- notis views render <view-link> --outputs markdown,screenshot`


## Reports and saved HTML

Create independently authored interactive reports as Space views with the product `notis-spaces` guidance and its reports reference. Build and verify the selected source, deploy within the user's authorization, then render its current view link.

Self-contained pages and reports are Space views too. Standalone HTML pages are retired: `notis files upload` refuses an HTML file (`html_page_retired`), and pages and reports saved before stay readable in Notis Notes. A raw download URL is never a page link.

## Hand-over

Give the branch you are on to a Notis agent, which continues the work in a git worktree on the Notis cloud computer. The caller chooses who runs it and how from the user's words and passes all three: `--route` (notis, codex or claude), `--intelligence` (low, medium or high) and `--speed` (normal, priority or flex, flex on Notis only). None has a default; `auto` leaves the agent or the intelligence to Notis, only when the user asks for that. `--branch-mode same` makes the agent commit onto your branch; the default cuts a new branch from it. The hand-over starts a Notis thread, shown in the Manager; follow it with `notis handover status <request-id>`. When a start cannot say whether the work began, check `notis handover status` before handing it over again.

### `npx --package @notis_ai/cli@latest -- notis handover start <task>`

Hand the current branch to a Notis agent and keep working.

When to use: Use this when you want Notis to continue work on the branch you are on -- long refactors, test fixing, or anything that should keep running after you close the laptop. Choose the agent, intelligence and speed yourself from the user's words, even loose ones ("get Claude on it", "this one is tricky", "no rush"), and pass all three; with no agent named, codex for code work. Use auto only when the user asks Notis to pick.

Options:
- `--route <agent>` — Required. Which agent runs it: notis, codex or claude, or auto only when the user asks Notis to pick.
- `--intelligence <level>` — Required. low (quick, simple tasks), medium (most multi-step work and coding), high (hard reasoning, investigations, complex code), or auto only when the user asks Notis to pick.
- `--speed <speed>` — Required. normal (the usual choice), priority (faster, costs more; for Codex or Claude only when the user asks for their fast mode) or flex (cheaper and slower, Notis only).
- `--branch-mode <mode>` — same = the agent commits onto your branch. new = the agent cuts a new branch from it (default).
- `--repo <slug>` — Configured repository slug on the cloud computer, when you know it.
- `--no-wip` — Refuse on a dirty tree instead of committing the changes first.

Examples:
- `npx --package @notis_ai/cli@latest -- notis handover start "fix the failing auth tests" --route codex --intelligence medium --speed normal`
- `npx --package @notis_ai/cli@latest -- notis handover start "finish the migration" --branch-mode same --route codex --intelligence high --speed normal`
- `npx --package @notis_ai/cli@latest -- notis handover start "add integration tests" --route claude --intelligence medium --speed normal`
- `npx --package @notis_ai/cli@latest -- notis handover start "review and clean up this branch" --route notis --intelligence low --speed flex`

### `npx --package @notis_ai/cli@latest -- notis handover status [request-id]`

Follow a hand-over, or list the work Notis is running for you.

When to use: Use this after a hand-over. Pass the request_id `handover start` returned to read its progress and result; with no id it lists the threads still running.

Examples:
- `npx --package @notis_ai/cli@latest -- notis handover status`
- `npx --package @notis_ai/cli@latest -- notis handover status 6f1c2e8a-4b7d-5c3e-9a1f-2d8b7e6c5a4f`


## Cloud Computer

Run commands on your Cloud Computer and follow long work as background jobs. A job started with `--detach` keeps running when the terminal closes; read its output with `notis cc job logs <job-id> --follow`.

### `npx --package @notis_ai/cli@latest -- notis cc run <command>`

Run a shell command on your Cloud Computer, or start it as a background job.

When to use: Use this for builds, installs, scripts and servers on the Cloud Computer. Add --detach for work longer than 12 minutes, then follow it with notis cc job logs. Add --space to run in a Space folder (you must be able to edit that Space).

Options:
- `--detach` — Start it as a background job and print its job id at once.
- `--space <space-id>` — Run in this Space folder: NOTIS_SPACE_DIR is set, and without --cwd the command starts there.
- `--cwd <dir>` — Folder to start in, inside /home/user.
- `--timeout-ms <n>` — Time limit of the command (1000 to 720000), or of the detached job (up to 21600000, 6 hours).

Examples:
- `npx --package @notis_ai/cli@latest -- notis cc run "npm test" --cwd /home/user/app`
- `npx --package @notis_ai/cli@latest -- notis cc run "npm run build" --space <space-id> --detach --timeout-ms 3600000`

### `npx --package @notis_ai/cli@latest -- notis cc push <local>`

Copy a file or folder from this computer to your Cloud Computer, straight to the machine.

When to use: Use this for big files and whole project folders (videos, datasets, builds). Small files travel in batches, big ones in 32 MB parts over parallel streams; the bytes never pass through Notis servers. If the link drops or you stop it, run the same command again: it sends only what is missing. Links are followed like scp unless --skip-links is set.

Options:
- `--space <space-id>` — Put it in this Space folder (you must be able to edit the Space).
- `--dest <folder>` — With --space: a folder inside the Space folder (default files). Without: a full folder inside /home/user.
- `--streams <n>` — Parallel streams (default 8).
- `--skip-links` — Do not follow symbolic links.

Examples:
- `npx --package @notis_ai/cli@latest -- notis cc push ./launch-video --space <space-id> --dest files/launch`
- `npx --package @notis_ai/cli@latest -- notis cc push dataset.parquet --dest /home/user/data`

### `npx --package @notis_ai/cli@latest -- notis cc pull <remote> <local>`

Copy a file or folder from your Cloud Computer to this computer, straight from the machine.

When to use: Use this to bring renders, exports or results back. Downloads resume where they stopped when you run the same command again, and every file is checked against its sha256.

Options:
- `--space <space-id>` — Read from this Space folder.
- `--streams <n>` — Parallel streams (default 8).

Examples:
- `npx --package @notis_ai/cli@latest -- notis cc pull files/render.mp4 ./ --space <space-id>`
- `npx --package @notis_ai/cli@latest -- notis cc pull /home/user/app/dist ./dist`

### `npx --package @notis_ai/cli@latest -- notis cc job status <job-id>`

Show whether a Cloud Computer job is running, and how it ended.

When to use: Use this after notis cc run --detach to check a background job.

Examples:
- `npx --package @notis_ai/cli@latest -- notis cc job status <job-id>`

### `npx --package @notis_ai/cli@latest -- notis cc job logs <job-id>`

Read the output of a Cloud Computer job, or follow it until the job ends.

When to use: Use this to see what a background job printed. --follow checks every 2 seconds and prints only new output; pass --offset to continue from an earlier next_offset.

Options:
- `--offset <n>` — Byte to start reading from (default 0).
- `--follow` — Keep reading every 2 seconds until the job ends and all output is read.

Examples:
- `npx --package @notis_ai/cli@latest -- notis cc job logs <job-id>`
- `npx --package @notis_ai/cli@latest -- notis cc job logs <job-id> --follow`
- `npx --package @notis_ai/cli@latest -- notis cc job logs <job-id> --offset 65536`

### `npx --package @notis_ai/cli@latest -- notis cc job cancel <job-id>`

Stop a running Cloud Computer job.

When to use: Use this to stop a background job started with notis cc run --detach.

Examples:
- `npx --package @notis_ai/cli@latest -- notis cc job cancel <job-id>`


Open SSH from this device to your Cloud Computer. The first `notis computer ssh` creates this device's key, registers it and adds a `notis-computer` host to `~/.ssh/config`; after that `ssh notis-computer` and tools that read your SSH config (T3, editors) connect directly. A stopped computer starts on connect, and an open connection keeps it on. Agents list and remove keys with `LOCAL_NOTIS_GET_CLOUD_COMPUTER` and `LOCAL_NOTIS_MANAGE_CLOUD_COMPUTER`; only the CLI on a device adds its key.

`notis computer status` says when your Cloud Computer stopped answering. `notis computer restart` restarts it with its files kept; `notis computer recover`, only after a restart failed, brings it back from its last save and loses what came after. Both show what they will do and ask first.

### `npx --package @notis_ai/cli@latest -- notis computer status`

Show whether your Cloud Computer is working, asleep or not responding.

When to use: Check your Cloud Computer, for example when a command on it fails or an agent says it stopped answering.

Examples:
- `npx --package @notis_ai/cli@latest -- notis computer status`

### `npx --package @notis_ai/cli@latest -- notis computer restart`

Restart your Cloud Computer, awake or not responding. Its files are kept.

When to use: When it is stuck, slow or not responding. Whatever was running on it stops; it answers again in 1 to 2 minutes. An asleep one has nothing to restart.

Options:
- `--yes` — Apply without the Continue? [y/N] question.

Examples:
- `npx --package @notis_ai/cli@latest -- notis computer restart`
- `npx --package @notis_ai/cli@latest -- notis computer restart --yes`

### `npx --package @notis_ai/cli@latest -- notis computer recover`

Bring back a Cloud Computer that cannot restart, from its last save.

When to use: Only after notis computer restart failed. Anything written after the last save is lost, and this cannot be undone; the preview says when that save was made.

Options:
- `--yes` — Apply without the Continue? [y/N] question.

Examples:
- `npx --package @notis_ai/cli@latest -- notis computer recover`

### `npx --package @notis_ai/cli@latest -- notis computer ssh [ssh_args...]`

Open SSH to your Cloud Computer from this device.

When to use: Use a terminal, an editor or T3 on your Cloud Computer. The first run sets this device up; after that `ssh notis-computer` works anywhere. A stopped computer starts; it stays on while you are connected.

Options:
- `--setup` — Create and register this device's key and write the notis-computer SSH host, then stop.
- `--list` — List the devices that can open SSH to your Cloud Computer.
- `--revoke <key_id>` — Remove a device's key; it can no longer connect.
- `--proxy` — Used by ssh as the notis-computer ProxyCommand.

Examples:
- `npx --package @notis_ai/cli@latest -- notis computer ssh`
- `npx --package @notis_ai/cli@latest -- notis computer ssh --setup`
- `npx --package @notis_ai/cli@latest -- notis computer ssh -- -L 3000:localhost:3000`
- `npx --package @notis_ai/cli@latest -- notis computer ssh --list`
- `npx --package @notis_ai/cli@latest -- notis computer ssh --revoke <key_id>`

### `npx --package @notis_ai/cli@latest -- notis computer tools list`

List curated base CLIs and declared tools in your Cloud Computer Tool Manifest.

When to use: Inspect which CLIs are baked into the base image, which tools are declared to survive resets/forks, and their Vault auth linkage.

Examples:
- `npx --package @notis_ai/cli@latest -- notis computer tools list`

### `npx --package @notis_ai/cli@latest -- notis computer tools add <slug>`

Declare a CLI or tool in your Cloud Computer Tool Manifest so it survives resets and forks.

When to use: Run immediately after installing a CLI on your Cloud Computer, and link its Vault env var or CLI credential bundle paths.

Options:
- `--check <cmd>` — Idempotent check command (exits 0 when tool is installed).
- `--install <cmd>` — Non-interactive install command replayed on Master/forks if missing.
- `--name <label>` — Human-friendly display name (defaults to slug).
- `--version <version>` — Optional pinned version string.
- `--vault-env <name>` — Optional Vault environment variable name (e.g. STRIPE_API_KEY).
- `--vault-bundle <name>` — Optional Vault CLI credential bundle name (e.g. vercel-cli).
- `--bundle-path <path>` — Relative home path to auto-sync into the Vault CLI bundle (repeatable).
- `--installed` — Mark tool as already installed on this Master sandbox.

Examples:
- `npx --package @notis_ai/cli@latest -- notis computer tools add vercel --name "Vercel CLI" --check "command -v vercel" --install "npm i -g vercel" --vault-bundle vercel-cli --bundle-path ".local/share/com.vercel.cli/auth.json"`
- `npx --package @notis_ai/cli@latest -- notis computer tools add stripe --name "Stripe CLI" --check "command -v stripe" --install "brew install stripe/stripe-cli/stripe" --vault-env STRIPE_API_KEY`

### `npx --package @notis_ai/cli@latest -- notis computer tools remove <slug>`

Remove a declared tool from your Cloud Computer Tool Manifest.

When to use: Stop replaying a declared CLI on future Cloud Computer resets or forks.

Examples:
- `npx --package @notis_ai/cli@latest -- notis computer tools remove vercel`


## AI proxy credentials

Set the client's base URL to your signed-in profile's API origin followed by `/ai_proxy` (Anthropic Messages) or `/ai_proxy/v1` (OpenAI Responses). Use `notis --profile <name> ai-proxy token` as the client's credential command. The command writes one token to its output pipe. Tokens expire after ten minutes. Configure the client to refresh within five minutes.

### `npx --package @notis_ai/cli@latest -- notis ai-proxy token`

Write a short-lived Central AI Proxy token to a credential helper pipe.

When to use: Configure a local coding client to authenticate to the active profile’s /ai_proxy endpoint.

Examples:
- `npx --package @notis_ai/cli@latest -- notis ai-proxy token`



## Repository secrets

Keep a repository's secrets encrypted for your team (or for you alone without a team): single variables, such as `STRIPE_SECRET_KEY`, or whole env files named by their path in the repository, such as `server/.env`. Notis never shows a value again, to you or anyone: `list` answers names, kinds, who set each one and when. `set` reads the value here (`--file` or `--stdin`, never an argument) and any team member can replace one. `exec` runs a command with the repository's secrets as environment variables, never as a file: everything after `--` is the command, and it never prints a value (names of secrets it left out go to stderr). Branch dev servers get them this way. Agents use `LOCAL_NOTIS_LIST_REPOSITORY_SECRETS` and `LOCAL_NOTIS_MANAGE_REPOSITORY_SECRETS`, which never return a value; people use Settings, Cloud Computer, Repository secrets.

### `npx --package @notis_ai/cli@latest -- notis repository-secrets list`

List the repository secrets of your team (or your own): names, kinds, who set each one and when.

When to use: See which variables and env files Notis keeps for a repository. Values are never shown.

Options:
- `--repository <name>` — Only this repository.

Examples:
- `npx --package @notis_ai/cli@latest -- notis repository-secrets list`
- `npx --package @notis_ai/cli@latest -- notis repository-secrets list --repository notis`

### `npx --package @notis_ai/cli@latest -- notis repository-secrets set`

Store or replace a variable or an env file as a repository secret, encrypted. It is never shown again.

When to use: Give the team's dev servers a key (--name STRIPE_SECRET_KEY --stdin) or a whole env file (--file server/.env). Any team member can replace one.

Options:
- `--repository <name>` — The repository's short name, such as notis.
- `--name <name>` — A variable's name, such as STRIPE_SECRET_KEY, or the env file's path in the repository, such as server/.env (defaults to --file).
- `--file <path>` — Read the value from this file.
- `--stdin` — Read the value from standard input.

Examples:
- `npx --package @notis_ai/cli@latest -- notis repository-secrets set --repository notis --file server/.env`
- `printf %s "$KEY" | notis repository-secrets set --repository web --name STRIPE_SECRET_KEY --stdin`

### `npx --package @notis_ai/cli@latest -- notis repository-secrets delete`

Remove a repository secret.

When to use: A variable or env file the repository no longer needs.

Options:
- `--repository <name>` — The repository's short name, such as notis.
- `--name <name>` — The variable's name or the env file's path, such as server/.env.

Examples:
- `npx --package @notis_ai/cli@latest -- notis repository-secrets delete --repository notis --name portal/.env.local`
- `npx --package @notis_ai/cli@latest -- notis repository-secrets delete --repository web --name STRIPE_SECRET_KEY`

### `npx --package @notis_ai/cli@latest -- notis repository-secrets exec [command...]`

Run a command with the repository's secrets as environment variables. Never prints a value.

When to use: Start a dev server or a script that needs the repository's keys, without writing them to a file. Everything after -- is the command; it gets your environment plus the secrets, and NOTIS_REPOSITORY_SECRET_NAMES lists their names. Needs a CLI sign-in that can write.

Options:
- `--repository <name>` — The repository's short name, such as notis.

Examples:
- `npx --package @notis_ai/cli@latest -- notis repository-secrets exec --repository notis -- ./dev.sh`
- `npx --package @notis_ai/cli@latest -- notis repository-secrets exec --repository web -- npm run dev`

### `npx --package @notis_ai/cli@latest -- notis repository-secrets sync`

Append-only, hash-diffed sync of local .env* files with Notis Vault (never prints values).

When to use: Keep local Mac .env files, Notis Vault, and Cloud Computer workspaces in sync. Defaults to two-way append-only on local machines and pull-only on Cloud Computer sandboxes.

Options:
- `--repository <name>` — The repository's short name, such as notis.
- `--dir <path>` — Repository checkout directory to sync (default: current directory).
- `--mode <mode>` — Sync direction: sync (two-way append-only), pull (Vault -> local only), or push (local -> Vault only).
- `--prefer <side>` — Conflict policy for differing values: none (default, keep both), local (overwrite Vault), or vault (overwrite local).
- `--file <path>` — Sync only specific relative .env path(s), repeatable (e.g. server/.env).

Examples:
- `npx --package @notis_ai/cli@latest -- notis repository-secrets sync --repository notis`
- `npx --package @notis_ai/cli@latest -- notis repository-secrets sync --repository notis --mode pull --file server/.env`
- `npx --package @notis_ai/cli@latest -- notis repository-secrets sync --repository notis --prefer local`


## Generic Tools

### `npx --package @notis_ai/cli@latest -- notis tools toolkits`

List toolkit namespaces and connection statuses available to the active user.

When to use: Use this to inspect connection state before searching or executing generic tools.

Examples:
- `npx --package @notis_ai/cli@latest -- notis tools toolkits`
- `npx --package @notis_ai/cli@latest -- notis tools toolkits --json`

### `npx --package @notis_ai/cli@latest -- notis tools search <query>`

Search across toolkit namespaces using natural language.

When to use: Use this when you need a generic capability that does not have a first-class CLI command.

Options:
- `--known-fields <text>` — Optional known field hints, such as channel_name:general or user_email:a@example.com.

Examples:
- `npx --package @notis_ai/cli@latest -- notis tools search "send an email"`
- `npx --package @notis_ai/cli@latest -- notis tools search "post on LinkedIn" --known-fields "platform:linkedin"`

### `npx --package @notis_ai/cli@latest -- notis tools describe <tool-name>`

Describe a generic tool by name.

When to use: Use this when you know the tool name and want its parameter schema before execution.

Examples:
- `npx --package @notis_ai/cli@latest -- notis tools describe composio-gmail-send_email`
- `npx --package @notis_ai/cli@latest -- notis tools describe LOCAL_NOTIS_DATABASE_QUERY`

### `npx --package @notis_ai/cli@latest -- notis tools exec <tool-name>`

Execute a generic tool by canonical tool name.

When to use: Use this as the escape hatch for integrations or Notis tools without a first-class CLI wrapper.

Options:
- `--arguments <json>` — JSON object, @file path, or - for stdin.
- `--arguments-file <path>` — Read the JSON arguments object from a file.
- `--file <argument-path=local-path>` — Upload a local file into a file-uploadable tool argument. Repeatable.
- `--get-schema` — Display the tool parameter schema without executing.
- `--dry-run` — Validate arguments against the tool schema without executing.
- `--yes` — Apply a change that asks for confirmation without the Continue? [y/N] prompt.

Examples:
- `npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --arguments '{"database_slug":"tasks","query":{}}'`
- `npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --arguments '{"protocol":1,"target":{"database_id":"<database id>"},"input":{"mode":"rows"}}'`
- `npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_GET_DATABASE --arguments '{"database_slug":"tasks"}'`
- `npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --get-schema`
- `npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --dry-run --arguments '{"database_slug":"tasks","query":{}}'`
- `npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --arguments @query.json`
- `npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --arguments-file query.json`
- `npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --arguments - < query.json`
- `npx --package @notis_ai/cli@latest -- notis tools exec composio-dropbox-upload_file --arguments '{"path":"/target/in/dropbox.pdf"}' --file content=./Invoice.pdf`

### `npx --package @notis_ai/cli@latest -- notis tools exec-parallel <calls>`

Execute multiple tools concurrently.

When to use: Use this when you need to run independent tool calls simultaneously for speed.

Options:
- `--file <argument-path=local-path>` — Unsupported for exec-parallel; use tools exec for file uploads.

Examples:
- `npx --package @notis_ai/cli@latest -- notis tools exec-parallel '[{"tool_name":"LOCAL_NOTIS_DATABASE_QUERY","arguments":{"database_slug":"tasks","query":{}}},{"tool_name":"LOCAL_NOTIS_DATABASE_LIST_DATABASES","arguments":{}}]'`

### `npx --package @notis_ai/cli@latest -- notis tools link <toolkit>`

Connect or reconnect an integration toolkit.

When to use: Use this when a tool requires authentication or an active connection must be replaced.

Options:
- `--reconnect` — Replace the existing account instead of adding another connection.
- `--connection-id <id>` — Exact connection id to replace when multiple accounts exist.
- `--label <label>` — Account label for a new or replacement connection.
- `--credentials <json>` — Credential JSON object, @file path, or - for stdin. Prefer stdin so secrets do not enter shell history.

Examples:
- `npx --package @notis_ai/cli@latest -- notis tools link github`
- `npx --package @notis_ai/cli@latest -- notis tools link dataforseo --reconnect --credentials - < credentials.json`


## Profile Commands

### `npx --package @notis_ai/cli@latest -- notis profile list`

List every CLI profile with its account, API endpoint, and credential state.

When to use: Use this to see which accounts and environments this machine can reach before choosing one.

Examples:
- `npx --package @notis_ai/cli@latest -- notis profile list`
- `npx --package @notis_ai/cli@latest -- notis profile list --json`

### `npx --package @notis_ai/cli@latest -- notis profile use <name>`

Switch the default profile without signing any profile out.

When to use: Use this to change which account and API subsequent commands target. Every other profile keeps its credential. Its skills replace the previous default's in the agent folders (Claude Code, Codex, Cursor) straight away.

Examples:
- `npx --package @notis_ai/cli@latest -- notis profile use work`
- `npx --package @notis_ai/cli@latest -- notis profile use default`

### `npx --package @notis_ai/cli@latest -- notis profile show [name]`

Show one profile in detail, including scopes and credential expiry.

When to use: Use this to inspect exactly which account and endpoint a profile resolves to.

Examples:
- `npx --package @notis_ai/cli@latest -- notis profile show`
- `npx --package @notis_ai/cli@latest -- notis profile show work --json`

### `npx --package @notis_ai/cli@latest -- notis profile remove <name>`

Delete a CLI profile from this machine.

When to use: Use this after logging a profile out. Removing a still-authorized profile requires --force and leaves the grant live server-side.

Options:
- `--force` — Discard a profile that still holds a credential.

Examples:
- `npx --package @notis_ai/cli@latest -- notis profile remove old-work`
- `npx --package @notis_ai/cli@latest -- notis profile remove old-work --force`


## Meta Commands

### `npx --package @notis_ai/cli@latest -- notis doctor`

Run a quick CLI health check for config, auth, and API reachability.

When to use: Use this before relying on the CLI in automation or after changing environments.

Examples:
- `npx --package @notis_ai/cli@latest -- notis doctor`
- `npx --package @notis_ai/cli@latest -- notis doctor --json`

### `npx --package @notis_ai/cli@latest -- notis whoami`

Display the active profile, user, and available toolkit connection statuses.

When to use: Use this to quickly confirm which account and environment a command will target.

Examples:
- `npx --package @notis_ai/cli@latest -- notis whoami`
- `npx --package @notis_ai/cli@latest -- notis whoami --json`

### `npx --package @notis_ai/cli@latest -- notis describe <command...>`

Describe a first-class CLI command in detail.

When to use: Use this when an agent or human needs the exact shape, examples, and semantics of a command.

Examples:
- `npx --package @notis_ai/cli@latest -- notis describe spaces deploy`
- `npx --package @notis_ai/cli@latest -- notis describe tools exec`


## Local Development

```bash
cd packages/cli
npm install
node ./bin/notis.js --help
npm run docs:generate
npm test
```
