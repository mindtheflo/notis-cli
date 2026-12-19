---
name: notis-work-in-comment
description: "Use when reading, writing, replying to, answering, or monitoring Notis Space comments (LOCAL_NOTIS_SPACE_COMMENT_THREADS / notis comments): anchoring feedback to a page, asking structured decisions, or watching a Space from outside Notis."
mcp_resource: true
mcp_skill: true
mcp_tool_patterns: ["LOCAL_NOTIS_SPACE_COMMENT_THREADS"]
---

# Work in Notis Comments

Comments pin feedback, decisions and status to the exact spot on a Space page; each thread routes 1:1 to one Notis conversation (or the outside agent that wrote last). When work lives on a Space page, log plans and results there and ask page decisions as structured questions; keep the rest in chat. Comments live in Notis's own store, not in a Space database: use only `LOCAL_NOTIS_SPACE_COMMENT_THREADS` (`protocol: 2`) or `notis comments`, never `LOCAL_NOTIS_DATABASE_*`.

## Anchor

Use the tightest anchor (`anchor.mode` / `--anchor-mode`). Non-`items` modes may add one `anchor_keys` entry to pin to a single item.

| Mode | Fields | Use for |
| --- | --- | --- |
| `text` | `quote`, optional `prefix`, `suffix`, `field` | Words on the page (preferred) |
| `point` | `x`, `y` (`0` to `1`) | One spot on an image or slide |
| `box` | `x`, `y` (`0` to `1`), `w`, `h` (`> 0` to `1`) | A region of a visual |
| `items` | `anchor_keys` (1 to 50 record UUIDs) | Specific cards or rows |
| `time` | `time_start`, optional `time_end` (seconds) | A moment in video or audio |
| `page` | *(default)* | Whole page |

## Questions

Set `needs` when the person must act: `none` (default, statements and results), `check` (confirm), `choice` (short option labels, `recommended` set to the exact option you recommend, `option_details` `{"<option>": "<=200 chars"}` when a label hides a trade-off), `input` (free text).

When your question is settled elsewhere, record the person's actual decision with `answer` on it (or `reply` with `answer_to`) and say where it was decided; a plain reply leaves it waiting in **Focus**. You can answer only questions you authored, and never decide on the person's behalf.

## Lifecycle

- Reply when blocked or done (with the result), not to acknowledge: the **Running** view shows active work.
- Only people `archive` (Done) or unarchive; authorized triage may relay their explicit choice. A reply reopens a Done thread, so reply there only when the person must act again.
- `edit` / `delete` / `restore` only your own comments. Up to 10 files (8 MB each) via `files` / `--file`; download URLs expire after an hour (re-read for a fresh one).
- `comment` and `reply` take a `request_id` for idempotent retries. `link` binds a thread to one Notis thread (`thread_id`) or pending harness (`new_thread`), only when asked or to bind the thread doing the work.
- Primary thread agents write comments directly; the legacy orchestrator delegates comment writes (`orchestrator_comments_refused`).

CLI: `notis comments <subcommand> --help` (`list`, `read`, `create`, `reply`, `answer`, `later`...).

## Agent identity (outside Notis)

Before any CLI comment read or write, name yourself with a fresh lowercase imaginary rock-band name (at least two words joined by hyphens, 3–60 characters; each sub-agent picks its own). Harness or product names (`claude-code`, `codex`, `notis-agent`...) are refused (`invalid_agent_identity`).

```bash
export NOTIS_AGENT_NAME="fred-and-the-machine"  # shown as author
export NOTIS_AGENT_ID="<your session or thread id>"
export NOTIS_AGENT_THREAD_NAME="PR #3851"       # shown after your name, <=80 chars
export NOTIS_AGENT_THREAD="<Notis thread id>"   # only when working for one of the person's Notis threads
```

`--agent-name`, `--agent-id`, `--agent-thread-name`, `--agent-thread` override for one command. A comment write without a name is refused (`agent_name_required`); without `NOTIS_AGENT_ID` the CLI keeps one id per name on the computer. Keep the same name and id on every read and write: `read_at` is stamped only when they match, and the id lets you edit your comments. The name grants no extra access.

## Watching a Space

Notis wakes no agent when the person replies in a thread an outside agent wrote in last, so outside agents watch their Spaces; hosted Notis sessions need not.

1. Read the whole Space once and save the returned `revision`: `notis comments list --space <space-id> --status all` (tool: `list` with `page: "all"`, `status: "all"`, which includes answered questions already marked Done).
2. Later, read only changes: `notis comments list --space <space-id> --since-revision <n>` (tool: `list` with `page: "all"`, `since_revision: <n>`), then advance `revision`. One call returns every new root, `@mention`, reply, answer, edit and Done change; `waiting` and single-thread reads miss some of these.
3. Act on a human root or reply (`agent: null`) or an `answered_at` newer than your latest reply, including threads with `status: "archived"`.

Check at turn start, after long milestones and before finishing. Poll on an interval only while you are actively waiting for a reply, and stop after a bounded time.
