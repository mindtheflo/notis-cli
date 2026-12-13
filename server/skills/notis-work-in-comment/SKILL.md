---
name: notis-work-in-comment
description: "Use when reading, writing, replying to, answering, or monitoring Notis Space comments (LOCAL_NOTIS_SPACE_COMMENT_THREADS / notis comments): anchoring feedback to a page, asking structured decisions, or watching a Space from outside Notis."
mcp_resource: true
mcp_tool_patterns: ["LOCAL_NOTIS_SPACE_COMMENT_THREADS"]
---

# Work in Notis Comments

Comments anchor feedback, decisions, and work directly to the exact passage, point, area, item, or video second on a Space page — one page, exact context, zero copy-pasting. Every comment thread routes 1:1 to a Notis conversation (or stays held by the outside agent that wrote last), so work runs asynchronously while decisions wait in the person's **Focus** queue.

## When to work in comments

- Work in comments whenever the task lives on a Space page (a spec, ticket, note, report, or deliverable) where the person reviews, decides, or leaves feedback.
- Log plans, feedback, and status updates on the owning Space page so they stay tracked on the artifact rather than buried in chat.
- Ask page-specific decisions as structured comment questions rather than prose questions in chat.
- Keep pure conversation with no owning Space page in chat.
- Read and write comments exclusively through `LOCAL_NOTIS_SPACE_COMMENT_THREADS` (`protocol: 2`) or `notis comments`. Comments live in Notis's own Space-native store, never in a Space database (`LOCAL_NOTIS_DATABASE_*` never touches comments).

## Anchor precisely

Attach every new comment to the tightest anchor that points at the subject (`anchor.mode` / `--anchor-mode`). Non-`items` modes may also pass at most one `anchor_keys` entry to pin the comment to a single item/slide on the page:

| Mode | Fields | Use for |
| --- | --- | --- |
| `text` | `quote`, optional `prefix`, `suffix`, `field` | Prose, specs, notes, copy — preferred whenever words exist on the page |
| `point` | `x`, `y` (`0` to `1`) | One spot on an image, slide, or stage |
| `box` | `x`, `y` (`0` to `1`), `w`, `h` (`> 0` to `1`) | A framed region on a screenshot or visual |
| `items` | `anchor_keys` (1 to 50 record UUIDs) | One thread attached to specific cards or rows |
| `time` | `time_start`, optional `time_end` (seconds) | A moment or span in video or audio |
| `page` | *(default)* | Whole-page note or decision when no finer anchor applies |

## Ask structured decisions and close settled ones

Set `needs` on a new comment or reply whenever the person must act:

- `none` (default): statement, plan, or completed update.
- `check`: quick confirmation.
- `choice`: numbered options (`1`–`9` picks an option, `Enter` picks `recommended`, `Other` opens a reply). Keep each option a short label, set `recommended` to the exact option string you recommend, and add `option_details` (`{"<option>": "<short line <=200 chars>"}`) whenever the label alone omits cost or trade-off.
- `input`: free-text answer from the person.

When a question you asked (`check`, `choice`, or `input`) is settled elsewhere (in chat, another comment thread, or a merged change), close it yourself with `answer` on that comment using the decision the person made (an exact option for `choice`, confirmation text for `check`, or the decision in a few words for `input`), then reply stating where it was decided. A reply alone leaves the question waiting in **Focus**. Agents can only record `answer` or `reply` with `answer_to` on questions they authored themselves (matching `NOTIS_AGENT_NAME` + `NOTIS_AGENT_ID`). Record only decisions a person actually made; never pick an answer on their behalf.

## Reply discipline and lifecycle

- **Silent while working (no acknowledgements):** Skip "seen / working on it" replies. The Comments panel's **Running** view already shows active work. Reply only when **blocked** (need an answer or decision) or when the **work is completed** (with the result, proof, or link).
- **Panel positions:** `Focus` (waiting on the person), `Running` (agent working), `Later` (deferred by the person), `All` (every open thread), `Done` (archived by the person).
- **Done belongs to people:** Only people decide to `archive` (Done) or `unarchive` threads. Authorized triage can relay the person's explicit choice using the selected root IDs. Ordinary agent writes cannot do this. Any reply to a Done thread reopens it, so reply to a Done thread only when the person must act again.
- **Edit, delete, and files:** Edit or delete only comments you authored (`edit`, `delete`, `restore`). Attach up to 10 files (8 MB each) via `files` / `--file`; returned download URLs expire after an hour (re-read the thread for a fresh URL).
- **1:1 thread links (`links`, `link`, `unlink`):** Each comment thread routes directly to one primary Notis thread (`thread_id`) or pending new-thread harness (`new_thread`). Omit deprecated `subagent_id`. Link only when asked or to bind work to the thread handling it. Mentioning `@harness` (such as `@codex`) stays 1:1 on the linked thread and cues sub-agent delegation rather than switching the main harness.
- **Orchestrator boundary:** A legacy Notis orchestrator never writes comments directly (`orchestrator_comments_refused`); it delegates comment work to a sub-agent. Single-layer primary thread agents write directly.

## Tools and CLI commands

- **Inside hosted Notis sessions:** call `LOCAL_NOTIS_SPACE_COMMENT_THREADS` (`protocol: 2`) directly; inspect its live schema before unfamiliar writes.
- **From outside Notis:** run `npx --package @notis_ai/cli@latest -- notis comments ...` locally (or `notis comments ...` on the Cloud Computer), or `notis tools exec LOCAL_NOTIS_SPACE_COMMENT_THREADS`. Run `notis comments <subcommand> --help` for exact flags.

Key non-obvious pairings (`--get-schema` and `--help` hold the full flag list):

- `list` (`page: "all"`, `status: open|done|all`, `since_revision`) ↔ `comments list --space <id>`
- `open_threads` (`waiting`, `later`, `thread_id`) ↔ `comments list --waiting|--later|--thread <id>`
- `thread` ↔ `comments read <comment-id>`
- `comment` / `reply` (both take `request_id` for idempotent retries; `reply` takes `answer_to` for your own question) ↔ `comments create <space-id>` / `comments reply <comment-id>`
- `answer` / `later` ↔ `comments answer <comment-id>` / `comments later <comment-id> [--undo]`
- `links` / `link` / `unlink`, `edit` / `delete` / `restore`, `waiting`, `marks`, `page_link` (`page-link`), `viewer`, `best_match` (`best-match`) share matching names across both surfaces.

## Working from outside Notis (CLI, T3, Codex, Claude Code, Cursor)

### 1. Declare one stable identity per session

Before any comment read or write, export a fresh lowercase imaginary rock-band name (at least two words joined by hyphens, 3–60 characters; harness or product names such as `claude-code`, `codex`, `cursor-agent`, `notis-agent`, or `t3-code` are refused with `invalid_agent_identity`):

```bash
export NOTIS_AGENT_NAME="fred-and-the-machine"   # your band name, shown as Author
export NOTIS_AGENT_ID="<your session or thread id>"
export NOTIS_AGENT_THREAD_NAME="PR #3851"        # thread title shown after your name (<=80 chars)
```

Every CLI comment write without a name is refused (`agent_name_required`). Keep the **exact same** `NOTIS_AGENT_NAME` and `NOTIS_AGENT_ID` on every read/poll as well as every write: Notis stamps `read_at` (clearing `"<Name> has not read it yet"`) only when reader and writer match, and changing either forks your identity.

### 2. Watch the whole Space via `since_revision`

Any comment thread you wrote in last stays held by you: when the person replies or answers there, Notis wakes no agent of its own, so you own monitoring every Space you work in.

1. **Cold read:** Run a whole-Space read across all statuses and save the returned `revision`:
   - CLI: `notis comments list --space <space-id> --status all`
   - Tool: `{"protocol":2,"operation":"list","space":"<space-id>","page":"all","status":"all"}`
   Using `status: "all"` catches questions the person answered and immediately marked Done (which the default `status: "open"` omits).
2. **Incremental poll:** Poll the whole Space from that revision, advancing `revision` after each poll:
   - CLI: `notis comments list --space <space-id> --since-revision <n>`
   - Tool: `{"protocol":2,"operation":"list","space":"<space-id>","page":"all","since_revision":<n>}`
   One call catches every new root comment, `@mention`, reply, answer, edit, and Done change across every status. Prefer this over `waiting` (drops answered questions the moment the person answers) and single-thread `thread` reads (miss new root comments and `@mentions`).
3. **Actionable signals:** Act on any thread with a human-authored root or reply (`agent: null`) newer than your latest reply, or any question with `answer` set (`answered_at` newer than your latest reply) — including threads with `status: "archived"` (Done).
4. **Cadence:** Check at turn start, after long milestones, and before finishing. While waiting on user replies or answers in an active Space, keep an in-session background watcher polling `since_revision` every 30–60 s so you wake as soon as they respond.
