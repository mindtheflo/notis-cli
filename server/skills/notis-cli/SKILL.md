---
name: notis-cli
description: Use when agents should work through the Notis CLI, especially to develop Notis Spaces locally or to access Notis, Composio, or MCP tools they do not currently have loaded directly.
mcp_resource: true
mcp_tool_patterns: ["LOCAL_NOTIS_GET_INTELLIGENCE_POLICY"]
mcp_references: ["references/app-delivery.md", "references/tool-examples.md", "references/native-databases.md", "references/troubleshooting.md", "references/intelligence.md"]
---

# Notis CLI Skill

Use this skill when the user wants work done through the Notis CLI.

This skill covers two main CLI workflows:

1. Developing Notis Spaces (views, their source and linked Skills) locally.
2. Accessing Notis, Composio, and MCP tools through the CLI.
## When to use this skill

Activate this skill when:

- the user wants to init, pull, build, verify, preview, deploy or promote a Notis Space through the CLI
- the current agent does not have the tool it needs in its direct tool list
- the user wants direct MCP access through Notis
- the user wants to use an integration-backed capability through Notis rather than a first-class local tool
- the task mentions the `notis` CLI directly

Use the registry-resolved published npm package everywhere:

- `npx --package @notis_ai/cli@latest -- notis ...`

Always use this NPX command form so the agent runs the current published CLI, with one exception: on the Notis Cloud Computer (home folder `/home/user`) the CLI is preinstalled and kept current, so run `notis ...` there with the same arguments, and use the NPX form only if `notis` is not found. Parallel NPX runs reinstall the package and can break each other. In hosted shells, the CLI is pre-authenticated through `NOTIS_JWT`. On a local machine the CLI holds its own OAuth grant: `notis login` authorizes one in the browser, and signing in to the Notis desktop app authorizes one automatically for that account. Either way the grant belongs to the CLI, which refreshes it without the desktop app running.

`@latest` is correct for every account, including nightly ones. Each account reports the release channel it belongs to, `notis login` pins that on the profile, and a later run that finds itself on the wrong build hands the invocation to the right one before doing anything. Never substitute a channel by hand: pinning `@nightly` on a stable profile is how a machine ends up running a build its API does not expect. `notis doctor` reports the active channel, and `NOTIS_CLI_AUTO_CHANNEL=0` turns the hand-off off for a run.

The CLI bundles this `notis-cli` base skill and refreshes its canonical copy under `~/.notis/skills/base/` on every launch. It is independent of account-skill sync, feature flags, target selection, and cloud deletion.

## Profiles: accounts and endpoints

A profile is one account paired with one API endpoint. Profiles live side by side; switching between them never signs any of them out.

Notis Desktop signs the CLI in for every account saved in the app, one profile each. `default` keeps its name; each added account gets a profile named after its email with `@` turned into `-` (for example `flo-mindtheflo.com`), and a nightly account adds `-nightly`. Switching accounts in Desktop never changes the active profile. Only the active profile's skills are linked into Claude Code, Codex and Cursor; every other account's skills sync into their own folder. Signing an account out of Desktop signs it out of the CLI on this computer and removes the profile and skills Desktop made for it. If that was the active profile, the CLI switches to the account Desktop opens next; with no other signed-in Desktop account it stays signed out. Profiles made with `notis login` are never removed or picked automatically.

- `npx --package @notis_ai/cli@latest -- notis profile list`: every profile on this machine, with its endpoint, user, and whether it is signed in. The active one is marked.
- `npx --package @notis_ai/cli@latest -- notis profile use <name>`: change which account subsequent commands run as, and link that account's skills into the agent folders straight away.
- `npx --package @notis_ai/cli@latest -- notis --profile <name> <command>`: run a single command as another account without changing the active one.
- `npx --package @notis_ai/cli@latest -- notis login --profile <name>`: add an account. The existing profiles keep their credentials.
- `npx --package @notis_ai/cli@latest -- notis logout`: sign this computer out of the active profile only; the account stays signed in on other computers. Pass `--all-profiles` to clear every profile on this computer.

Read the profile before acting on the user's data. `notis whoami` reports the account and endpoint a command will hit; if that is not the account the user meant, switch profiles rather than proceeding.

### Working against a local `./dev.sh` backend

`./dev.sh` exposes its test account as a lease-backed profile (`dev-<workspace>-<hash>`) pointing at the local backend, and prints the name on startup. Its credential stays in that worktree and it is the automatic default there, so `notis ...` targets the local API and test user with no extra flags. It is not a stored account profile and cannot be selected outside the worktree.

Two rules follow from the dev credential being scoped to that local backend:

- A `dev-*` profile only exists while its `./dev.sh` lease is running. If it is stopped, the CLI fails with `dev_runtime_unavailable` instead of sending the test user's token to the live API.
- To reach a real account from inside a worktree — including when the local backend is wedged — name a real profile explicitly: `notis --profile <name> ...`. That is the supported escape hatch.

## Declare who you are before writing

When you are an agent (Claude Code, Codex, a script) and not the person typing, name yourself so what you write is yours, not the person's: a comment then shows your name as its author, never counts as the person's comment and never wakes you up. Pick a fresh lowercase imaginary rock-band name of your own (lowercase letters and digits in at least two words joined by hyphens, 3 to 60 characters, such as `fred-and-the-machine`, shown as "Fred And The Machine"); every sub-agent picks its own, so the person sees which one wrote, and a harness or product name (`claude-code`, `codex`, `cursor-agent`, `notis-agent`, `t3-code`, `assistant`, `bot`...) is refused (`invalid_agent_identity`). Set it once per session with your own unique id and the name of the thread you work in:

```bash
export NOTIS_AGENT_NAME="fred-and-the-machine"   # your band name
export NOTIS_AGENT_ID="<your session id>"        # your own unique id, such as your T3 thread or Codex session id
export NOTIS_AGENT_THREAD_NAME="PR #3851"        # the thread you work in, shown after your name (80 characters at most)
export NOTIS_AGENT_THREAD="<Notis thread id>"    # only when you work for one of the person's Notis threads
```

or pass `--agent-name`, `--agent-id`, `--agent-thread-name` and `--agent-thread` on a single command (a flag wins over its variable). Without `NOTIS_AGENT_ID` the CLI generates one id for each name the first time it is used on the computer and keeps sending it; the id is what makes your comments yours to edit or delete. Keep the exact same `NOTIS_AGENT_NAME` and `NOTIS_AGENT_ID` on every comment read/poll as well as every write: Notis stamps `read_at` (clearing `"<your name> has not read it yet"`) only when the reader matches the writer's identity, and changing either forks your identity across comments. The CLI also sends the harness that runs it (Claude Code, Codex, Cursor), detected from that harness's own variables, so your comments show its logo; `NOTIS_AGENT_HARNESS` overrides it. Name a Notis thread only when you work for one of the person's Notis threads: replies to your comments then wake that thread; anything else is kept as a label. Comments are being rolled out: where the person does not have them, `LOCAL_NOTIS_SPACE_COMMENT_THREADS` is not available. Where they are on, every comment written through the CLI needs the name, even one the person types: without it the write is refused (`agent_name_required`), and a name sent without an id is refused too (`agent_id_required`). Other writes with the person's own sign-in and no name are the person's. A name that breaks the rule is sent as written and the server refuses the call (`invalid_agent_identity`), reads included. A declaration names you; it never gives access to anything more. The Notis assistant itself never writes comments (`orchestrator_comments_refused`): it starts a sub-agent for comment work, signed with that sub-agent's band name.

Space comments are not database rows: read and write them only with `notis comments` or `LOCAL_NOTIS_SPACE_COMMENT_THREADS`, never with `LOCAL_NOTIS_DATABASE_QUERY` or an upsert. Follow the `notis-work-in-comment` base skill (`notis://docs/notis-work-in-comment`) for the full comment workflow (anchor modes, structured choices, closing settled questions, and reply discipline), and check `--get-schema` or `notis comments --help` for exact flags. Agents never archive comments.

A comment thread you wrote in last is held by you: when the person replies or answers there, Notis wakes no agent of its own, so you own monitoring the Space:

- **Cold read:** start with a whole-Space read across all statuses — `notis comments list --space <space-id> --status all` (or `LOCAL_NOTIS_SPACE_COMMENT_THREADS` `{"protocol":2,"operation":"list","space":"<space-id>","page":"all","status":"all"}`) — and save the returned `revision`. Passing `status: "all"` catches questions the person answered and marked Done (which the default `status: "open"` omits).
- **Incremental polls:** poll the whole Space with `notis comments list --space <space-id> --since-revision <n>` (or `list` with `page: "all"` and `since_revision: <n>`), using your same `NOTIS_AGENT_NAME` + `NOTIS_AGENT_ID`. One call returns every new root comment, `@mention`, reply, answer, edit, and Done change across every status. Prefer it over `waiting` (which only lists questions waiting on the user and drops them the moment they answer) or single-thread `thread` reads (which miss new root comments and `@mentions`).
- **Actionable signals:** act on any thread with a human-authored root or reply (`agent: null`) newer than your latest reply, or a question with `answer` set (`answered_at` newer than your latest reply, even when `status: "archived"`).
- **Cadence:** check at the start of every turn, after long milestones, and before finishing; when waiting on user replies or answers in an active Space, keep an in-session background watcher/loop polling `since_revision` every 30–60 s so you wake as soon as they respond.

## Critical rule for missing tools

If the tool you need is not already available in your current tool surface, do not stop and do not assume the task is blocked.

Use the Notis CLI as the fallback access layer.

This is especially important when:

- you need direct MCP tools
- you need a Composio-backed integration tool
- you need a Notis tool that is not exposed as a first-class command in your current environment
- you need to discover the canonical tool name before execution

Treat the Notis CLI the same way you would treat a Composio-style tool router flow: discover what is available first, then execute the right tool through the CLI.

## User and repository policy takes precedence

Default delivery below applies only when no more restrictive user or repository
instruction exists. Explicit preview-only/no-deploy requests and standing requirements
for explicit deployment consent override the default. Preserve that authority across
local and cloud runs. For local-only work, build and run stub verification; do not
create remote resources or deploy a Space. Use the CLI's documented
build/verification harness. Store publication remains
separately authorized.

### Tool access workflow

1. List available toolkit namespaces:
   - `npx --package @notis_ai/cli@latest -- notis tools toolkits --timeout-ms 90000`
2. Search for the capability you need using natural language:
   - `npx --package @notis_ai/cli@latest -- notis tools search "<query>" --timeout-ms 90000`
   - optionally add known field hints with `--known-fields "<key:value>"`
3. If needed, inspect the exact tool and parameter schema:
   - `npx --package @notis_ai/cli@latest -- notis tools describe <tool-name> --timeout-ms 90000`
   - `npx --package @notis_ai/cli@latest -- notis tools exec <tool-name> --get-schema --timeout-ms 90000`
4. Validate arguments before execution when the tool is mutating or the schema is non-trivial:
   - `npx --package @notis_ai/cli@latest -- notis tools exec <tool-name> --dry-run --arguments '<json>'`
5. Execute the tool:
   - `npx --package @notis_ai/cli@latest -- notis tools exec <tool-name> --arguments '<json>'`
6. If multiple independent calls are needed, use:
   - `npx --package @notis_ai/cli@latest -- notis tools exec-parallel '<json-array>'`
7. If the toolkit is not connected yet, start its connection flow:
   - `npx --package @notis_ai/cli@latest -- notis tools link <toolkit>`
   - For a revoked or invalid credential-based connection, reconnect with credential JSON on stdin: `npx --package @notis_ai/cli@latest -- notis tools link <toolkit> --reconnect --credentials -`

### Discovery latency and caching

The discovery bridge may query several connected MCP servers on a cold run and
can legitimately take longer than the CLI's general 30-second timeout. Always
use `--timeout-ms 90000` for `tools toolkits`, `tools search`, `tools describe`,
and schema-only discovery calls. If a discovery call returns `network_timeout`,
retry that same command once with `--timeout-ms 90000`; do not start a new
query, invent a tool name, or loop on the default 30-second command.
The CLI itself retries dropped connections and gateway errors when repeating a
call is safe, within that same budget, so never wrap a CLI call in your own
retry loop ([details](references/troubleshooting.md)).

Discovery is idempotent but should be bounded: run the toolkit listing once per
task, run one natural-language search per distinct capability, and cache the
returned canonical tool names and schemas for the rest of the current turn.
After a successful search/schema response, call the returned canonical tool
directly (with a dry-run before mutations) instead of repeating the same
discovery request before every connected-service action.

### Tool access rules

- Never guess tool names. Discover them with `npx --package @notis_ai/cli@latest -- notis tools search` first.
- Prefer first-class CLI commands when they exist, but use `npx --package @notis_ai/cli@latest -- notis tools ...` whenever the capability is not covered by a dedicated command.
- When you know the tool name but not the argument shape, use `npx --package @notis_ai/cli@latest -- notis tools describe` or `--get-schema` before execution.
- Use `--dry-run` before mutating calls when you want schema validation without execution.
- If a toolkit is missing, use `npx --package @notis_ai/cli@latest -- notis tools link <toolkit>` to start the connection flow.
- Use `--reconnect` to replace an existing connection. If multiple accounts exist, select one with `--connection-id <id>`.
- For API keys, basic auth, or other credential JSON, prefer `--credentials -` and pipe or redirect stdin. Avoid inline secrets because they can enter shell history and process listings.

## Task guides

Read only the guide needed for this task. Relative links resolve in the skill bundle.
For hosted MCP, fetch the matching `notis://docs/notis-cli/references/<file>.md` URI
with resources/read or the available Notis resource-fetch tool; the root resource
also rewrites these links to their published URIs.

- [Space delivery](references/app-delivery.md)
- [Toolkit mental model](references/tool-examples.md)
- [Native database access](references/native-databases.md)
- [Supporting commands](references/troubleshooting.md)

## Intelligence for skills and delegated work

Skills request `low`, `medium`, or `high`, never a fixed model name. Discover the
read-only `LOCAL_NOTIS_GET_INTELLIGENCE_POLICY` tool to obtain the shared `contract`
and current mapping
for `notis`, `codex`, or `claude_code` and the requested `level`. Resolve model and
reasoning effort together at the start of each job; validate the selected options
with the executing harness. Explicit invocation overrides win. A fixed-model
harness may inherit and disclose that the level was not applied; an automated
launcher needing an exact selection stops before side effects if policy is unavailable.
Repository and installed skills consume that same response; neither needs a
checkout-relative document. Record actual execution receipts, not the level name, as model provenance. Media
engines remain separate capabilities selected by their tools. See
[the intelligence contract](references/intelligence.md) for cross-environment details.
