---
name: notis-cli
description: Use when agents should work through the Notis CLI, especially to develop Notis Spaces locally or to access Notis, Composio, or MCP tools they do not currently have loaded directly.
mcp_resource: true
mcp_tool_patterns: ["LOCAL_NOTIS_GET_INTELLIGENCE_POLICY"]
mcp_references: ["references/app-delivery.md", "references/tool-examples.md", "references/native-databases.md", "references/troubleshooting.md", "references/intelligence.md"]
---

# Notis CLI

The CLI develops Notis Spaces locally and reaches native, connected-service or direct MCP tools the agent lacks.

Examples use `notis ...` (preinstalled on the Cloud Computer); when it is missing, run `npx --package @notis_ai/cli@latest -- notis ...`. `@latest` is right for every account: the profile pins its release channel and the CLI hands off to the matching build (`notis doctor` shows it), so never pin a channel by hand.

Hosted shells are pre-authenticated through `NOTIS_JWT`. Locally, `notis login` authorizes a browser grant when needed. Notis Desktop sign-in also authorizes the CLI, which refreshes the grant independently. The CLI bundles this `notis-cli` base skill and refreshes it under `~/.notis/skills/base/` on every launch.

## Profiles

A profile is one account on one endpoint; switching never signs another out. Desktop creates and removes one per signed-in account; only the active profile's skills are linked into Claude Code, Codex and Cursor.

- `notis profile list` / `notis profile use <name>` / `notis --profile <name> <command>` (one command) / `notis login --profile <name>` (add) / `notis logout [--all-profiles]`.
- Check `notis whoami` when the account or endpoint is unclear; keep a session's injected route and credentials.
- In a `./dev.sh` worktree the default is a `dev-*` profile on the local backend, alive only while `./dev.sh` runs (`dev_runtime_unavailable`); `notis --profile <name>` reaches a real account.

## Comments and agent identity

Space comments and the agent identity they need (`NOTIS_AGENT_NAME`, `NOTIS_AGENT_ID`, `agent_name_required`) are owned by the `notis-work-in-comment` base skill (`notis://docs/notis-work-in-comment`).

## Finding missing capabilities

Use the CLI to reach a native, MCP or connected-service capability missing
from the current tool list. Use first-class commands when they fit.

### Tool access workflow

- Unknown capability: `notis tools search "<task>" --timeout-ms 90000`, adding non-secret hints with `--known-fields "<key:value>"`. Use `notis tools toolkits` for an inventory.
- Incomplete schema: `notis tools describe <tool>` or `notis tools exec <tool> --get-schema`.
- Run: `notis tools exec <tool> --arguments '<json>'`; independent calls: `notis tools exec-parallel '<json-array>'`. Add `--dry-run` before destructive, bulk or publishing calls.
- Unconnected toolkit: `notis tools link <toolkit>`; replace one with `--reconnect` (`--connection-id <id>` when several), passing credential JSON on stdin with `--credentials -`, never inline.

Search once per capability and reuse names and schemas for the turn. Cold discovery can exceed 30 s, hence `--timeout-ms 90000`; after `network_timeout` retry the same command once. The CLI retries safe calls itself; recover a lost write receipt by repeating the same payload and request ID.

## Policy and guides

User or repository instructions (preview only, no deploy, deployment consent) override default delivery; Store publication needs its own approval. Guides (hosted: `notis://docs/notis-cli/references/<file>.md`):

- [Space delivery](references/app-delivery.md)
- [Toolkit examples](references/tool-examples.md)
- [Native database access](references/native-databases.md)
- [Supporting commands and errors](references/troubleshooting.md)
- [Intelligence levels](references/intelligence.md): skills request `low`, `medium` or `high`, resolved through `LOCAL_NOTIS_GET_INTELLIGENCE_POLICY`.
