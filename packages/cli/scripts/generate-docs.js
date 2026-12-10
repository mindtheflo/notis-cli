import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { COMMAND_SPECS } from '../src/command-specs/index.js';

const repoRoot = resolve(import.meta.dirname, '../../..');
const cliRoot = resolve(import.meta.dirname, '..');
const NPX_NOTIS = 'npx --package @notis_ai/cli@latest -- notis';

function npxCommand(command) {
  return command.replace(/^notis\b/, NPX_NOTIS);
}

function commandLine(spec) {
  const args = (spec.args_schema?.arguments || []).map((arg) => arg.token).join(' ');
  return `${NPX_NOTIS} ${spec.command_path.join(' ')}${args ? ` ${args}` : ''}`;
}

function renderCommandBlock(spec) {
  const options = spec.args_schema?.options || [];
  const lines = [
    `### \`${commandLine(spec)}\``,
    '',
    spec.summary,
    '',
    `When to use: ${spec.when_to_use}`,
    '',
  ];

  if (options.length) {
    lines.push('Options:');
    for (const option of options) {
      lines.push(`- \`${option.flags}\` — ${option.description}`);
    }
    lines.push('');
  }

  lines.push('Examples:');
  for (const example of spec.examples || []) {
    lines.push(`- \`${npxCommand(example)}\``);
  }
  lines.push('');

  return lines.join('\n');
}

function specsFor(prefix) {
  return COMMAND_SPECS.filter(
    (spec) =>
      spec.command_path[0] === prefix &&
      !spec.deprecated_alias_for
  );
}

function renderReadme() {
  const spaceSpecs = specsFor('spaces');
  const commentSpecs = specsFor('comments');
  const viewSpecs = specsFor('views');
  const agentSpecs = specsFor('agents');
  const skillSpecs = specsFor('skills');
  const computerSpecs = specsFor('computer');
  const repositorySecretSpecs = specsFor('repository-secrets');
  const handoverSpecs = specsFor('handover');
  const toolSpecs = specsFor('tools');
  const ccSpecs = specsFor('cc');
  const doctorSpec = COMMAND_SPECS.find((spec) => spec.command_path.join(' ') === 'doctor');
  const whoamiSpec = COMMAND_SPECS.find((spec) => spec.command_path.join(' ') === 'whoami');
  const describeSpec = COMMAND_SPECS.find((spec) => spec.command_path.join(' ') === 'describe');
  const loginSpec = COMMAND_SPECS.find((spec) => spec.command_path.join(' ') === 'login');
  const profileSpecs = specsFor('profile');
  const logoutSpec = COMMAND_SPECS.find((spec) => spec.command_path.join(' ') === 'logout');

  return `# @notis_ai/cli

Agent-first Notis CLI for Spaces, Skills and generic tool execution.

## Install

Requires Node.js 22.12.0 or newer (Node 24 LTS recommended). Update Node.js before installing or running the CLI; the CLI never upgrades your host runtime.

Use the Notis CLI through NPX; do not rely on an installed \`notis\` command. Run \`notis login\` once to authorize a scoped, revocable OAuth credential in the browser — that is how the CLI signs in everywhere, including on a machine that also runs Notis Desktop.

After local login, the CLI idempotently adds static Notis guidance to detected Codex and Claude Code user instruction files without changing their hooks. Run \`notis agents install\` when you explicitly want memory hooks that load the user's profile at session start, recall only new relevant memories before prompts, and save completed turns as automatic cross-session context. Codex then asks you to review and trust those hooks once in \`/hooks\`.

For CI, hosted agents, or internal scripts, pass a non-persisted token with \`NOTIS_JWT=<token>\`.

## Quick Start

\`\`\`bash
npx --package @notis_ai/cli@latest -- notis --help
npx --package @notis_ai/cli@latest -- notis login
npx --package @notis_ai/cli@latest -- notis doctor
npx --package @notis_ai/cli@latest -- notis spaces list
npx --package @notis_ai/cli@latest -- notis tools search "list Notis databases"
\`\`\`

Use \`notis login --paste-code\` for the HTTPS copy-paste fallback on a remote machine.

## Release channels

\`@latest\` is the only tag worth documenting, for beta accounts too.

The npm tag has to be chosen before the CLI starts, and the CLI only learns which Notis it talks to once it reads the profile — so no single install command can be right for both environments on its own. Instead the deployment answers the question: \`/.well-known/oauth-protected-resource/cli\` reports its channel, \`notis login\` pins it on the profile, and any later run that finds itself on the wrong build hands the whole invocation to the right one before it does anything else.

- \`notis doctor\` reports \`release_channel\`, \`cli_version\`, and a \`channel\` check.
- \`--api-base <url>\` decides the build for that one run, so a one-off call against another environment uses the matching CLI.
- \`./dev.sh\` profiles and source checkouts are never re-executed: whatever you started stays in control.
- \`NOTIS_CLI_AUTO_CHANNEL=0\` disables the hand-off; \`doctor\` then reports the mismatch instead of correcting it.

## Profiles

A profile is one account paired with one API endpoint. Every profile keeps its own credential, so switching between them never signs any of them out.

\`\`\`bash
npx --package @notis_ai/cli@latest -- notis login --profile work
npx --package @notis_ai/cli@latest -- notis profile list
npx --package @notis_ai/cli@latest -- notis profile use work
npx --package @notis_ai/cli@latest -- notis --profile default tools search "..."
\`\`\`

\`notis logout\` revokes and removes the OAuth grant for one profile; \`--all-profiles\` clears every one.

Credential precedence within the selected profile is: an active \`./dev.sh\` worktree credential, then \`NOTIS_JWT\`, then the profile's OAuth grant.

\`./dev.sh\` exposes its test account as a lease-backed \`dev-<workspace>-<hash>\` profile bound to its loopback backend. The credential stays in the worktree rather than the shared account config. That synthetic profile is the default only inside its active worktree; naming any stored profile with \`--profile\` runs against that real account instead.

The CLI defaults to \`json\` output in agent or non-TTY contexts and \`table\` output in interactive terminals.

## Global Flags

- \`--json\` — Shortcut for \`--output json\`
- \`--output <table|json|yaml|ndjson>\` — Output mode override
- \`--non-interactive\` — Disable prompts
- \`--profile <name>\` — Run as a stored profile instead of the active one
- \`--api-base <url>\` — Override the API base for one invocation
- \`--timeout-ms <n>\` — Time limit in milliseconds for each call, automatic retries included
- \`--idempotency-key <key>\` — Override the generated idempotency key for mutating commands
- \`--no-retry\` (or \`NOTIS_NO_RETRY=1\`): turn off automatic retries. By default the CLI retries an interrupted tool call (network error, timeout, 502, 503 or 504) when repeating it is safe: a read, or a write with an idempotency key. It makes up to 3 attempts within \`--timeout-ms\` and reports the count in \`meta.attempts\`, or \`error.details.attempts\` on a failure.
- \`--agent-name <name>\`, \`--agent-id <id>\`, \`--agent-thread <thread>\`, \`--agent-thread-name <name>\` (or \`NOTIS_AGENT_NAME\`, \`NOTIS_AGENT_ID\`, \`NOTIS_AGENT_THREAD\`, \`NOTIS_AGENT_THREAD_NAME\`): the agent making the call. See Agents declare themselves.

## Agents declare themselves

An agent using the CLI (Claude Code or Codex on your computer, a script, a session on your Cloud Computer) says who it is on every call, so what it writes is its own and not yours: a comment's Author is its name, the comment never counts as yours, and it never wakes the agent that wrote it. Set the variables once for the agent's session, or pass the flags on a call (a flag wins over its variable):

\`\`\`bash
export NOTIS_AGENT_NAME="fred-and-the-machine"  # a fresh imaginary rock-band name, shown as "Fred And The Machine"
export NOTIS_AGENT_ID="<your session id>"  # your own unique id, such as your T3 thread or Codex session id
export NOTIS_AGENT_THREAD_NAME="PR #3851"  # the name of the thread you work in, shown after your name
\`\`\`

- Every agent, and every sub-agent, picks a fresh lowercase imaginary rock-band name of its own, so the person sees which one wrote: lowercase letters and digits in at least two words joined by hyphens, 3 to 60 characters, such as \`fred-and-the-machine\`. A harness or product name (\`claude\`, \`claude-code\`, \`codex\`, \`cursor\`, \`cursor-agent\`, \`gemini\`, \`notis\`, \`t3\`, \`t3-code\`, \`opencode\`, \`agent\`, \`assistant\`, \`bot\`, also with \`-cli\` or \`-agent\`) is no band name. Anything else stops the command before it is sent (\`usage_error\`; the server answers \`invalid_agent_identity\`).
- The name is only a name; an id decides which comments are the agent's own. Set \`NOTIS_AGENT_ID\` (or \`--agent-id\`) to your own unique id, such as your session id: 3 to 128 letters, digits and \`. _ : @ / + -\`. Without one, the CLI generates a random id the first time a name is used on a computer, keeps it in \`agents.json\` next to the CLI config file and sends it with that name on every call, so two agents with the same name on two computers are two agents.
- \`NOTIS_AGENT_THREAD_NAME\` (or \`--agent-thread-name\`) names the thread you work in, whatever you call it (a T3 thread title, \`PR #3851\`): at most 80 characters on one line, shown after your name on your comments and on the Goes to line.
- The CLI tells Notis which harness runs it (Claude Code, Codex, Cursor...) from the variables that harness sets, so your comments show its logo; \`NOTIS_AGENT_HARNESS\` (\`claude_code\`, \`codex\`, \`cursor_agent\`...) overrides it.
- The name is required whenever an id, a thread or a thread name is set. The thread is an id or link of up to 512 characters without spaces. A Notis thread of yours named in \`NOTIS_AGENT_THREAD\` gets the replies to the agent's comments. A Notis thread you do not own is ignored; any other value (another tool's session id or link) is kept as a label.
- The declaration names the writer; it never grants access, and Notis records it as declared. A Notis agent's own Cloud Computer command already carries a signed identity, which wins over a declaration.
- A comment thread you wrote in last is yours: when the person replies or answers there, Notis wakes no agent of its own, so you own monitoring the Space. Keep the same \`NOTIS_AGENT_NAME\` and \`NOTIS_AGENT_ID\` on reads as on writes (so Notis stamps \`read_at\`), start with \`notis comments list --space <space-id> --status all\`, and poll the whole Space with \`notis comments list --space <space-id> --since-revision <n>\` (or \`LOCAL_NOTIS_SPACE_COMMENT_THREADS\` \`list\` with \`page: "all"\` and \`since_revision\`), checking at turn boundaries and via a 30–60 s background watcher while waiting for replies; until you read, the person sees that you have not read it yet. The person can hand the thread to a Notis thread with Change.
- Comments are being rolled out: on an account without them the comment tool is not available. Where they are on, comments written through the CLI always need a name, even when you type the command yourself: without one the comment is refused with \`agent_name_required\`, and a declaration without an id with \`agent_id_required\`. Other writes made with your own sign-in and no declaration count as yours. The Notis assistant itself never writes comments: it starts a sub-agent, whose comments carry the sub-agent's name.

## Authentication

${renderCommandBlock(loginSpec)}
${renderCommandBlock(logoutSpec)}

## Coding-agent context

${agentSpecs.map(renderCommandBlock).join('\n')}

## Skills

${skillSpecs.map(renderCommandBlock).join('\n')}

## Spaces

Build, verify and publish Space views, their linked Skills and resources. The product \`notis-spaces\` skill owns the workflow and the consequences of links, moves and the bin.

${spaceSpecs.map(renderCommandBlock).join('\n')}

## Comments

List, filter, read, create, reply to, answer and manage Space comment threads with the same operations as the Portal: Focus (\`--waiting\`), Later (\`--later\`), conversation-linked threads (\`--thread\`), per-Space pagination, attachments, links and routing. The \`notis-work-in-comment\` base skill owns the commenting, question, reply and Space-monitoring workflow. Every comment write through the CLI requires a named agent (\`--agent-name\` / \`NOTIS_AGENT_NAME\` or a managed session).

${commentSpecs.map(renderCommandBlock).join('\n')}

## Views

${viewSpecs.map(renderCommandBlock).join('\n')}

## Reports and saved HTML

Create independently authored interactive reports as Space views with the product \`notis-spaces\` guidance and its reports reference. Build and verify the selected source, deploy within the user's authorization, then render its current view link.

Self-contained pages and reports are Space views too. Standalone HTML pages are retired: \`notis files upload\` refuses an HTML file (\`html_page_retired\`), and pages and reports saved before stay readable in Notis Notes. A raw download URL is never a page link.

## Hand-over

Give the branch you are on to a Notis agent, which continues the work in a git worktree on the Notis cloud computer. The caller chooses who runs it and how from the user's words and passes all three: \`--route\` (notis, codex or claude), \`--intelligence\` (low, medium or high) and \`--speed\` (normal, priority or flex, flex on Notis only). None has a default; \`auto\` leaves the agent or the intelligence to Notis, only when the user asks for that. \`--branch-mode same\` makes the agent commit onto your branch; the default cuts a new branch from it. The hand-over starts a Notis thread, shown in the Manager; follow it with \`notis handover status <request-id>\`. When a start cannot say whether the work began, check \`notis handover status\` before handing it over again.

${handoverSpecs.map(renderCommandBlock).join('\n')}

## Cloud Computer

Run commands on your Cloud Computer and follow long work as background jobs. A job started with \`--detach\` keeps running when the terminal closes; read its output with \`notis cc job logs <job-id> --follow\`.

${ccSpecs.map(renderCommandBlock).join('\n')}

Open SSH from this device to your Cloud Computer. The first \`notis computer ssh\` creates this device's key, registers it and adds a \`notis-computer\` host to \`~/.ssh/config\`; after that \`ssh notis-computer\` and tools that read your SSH config (T3, editors) connect directly. A stopped computer starts on connect, and an open connection keeps it on. Agents list and remove keys with \`LOCAL_NOTIS_GET_CLOUD_COMPUTER\` and \`LOCAL_NOTIS_MANAGE_CLOUD_COMPUTER\`; only the CLI on a device adds its key.

\`notis computer status\` says when your Cloud Computer stopped answering. \`notis computer restart\` restarts it with its files kept; \`notis computer recover\`, only after a restart failed, brings it back from its last save and loses what came after. Both show what they will do and ask first.

${computerSpecs.map(renderCommandBlock).join('\n')}

## AI proxy credentials

Set the client's base URL to your signed-in profile's API origin followed by \`/ai_proxy\` (Anthropic Messages) or \`/ai_proxy/v1\` (OpenAI Responses). Use \`notis --profile <name> ai-proxy token\` as the client's credential command. The command writes one token to its output pipe. Tokens expire after ten minutes. Configure the client to refresh within five minutes.

${specsFor('ai-proxy').map(renderCommandBlock).join('\n')}


## Repository secrets

Keep a repository's secrets encrypted for your team (or for you alone without a team): single variables, such as \`STRIPE_SECRET_KEY\`, or whole env files named by their path in the repository, such as \`server/.env\`. Notis never shows a value again, to you or anyone: \`list\` answers names, kinds, who set each one and when. \`set\` reads the value here (\`--file\` or \`--stdin\`, never an argument) and any team member can replace one. \`exec\` runs a command with the repository's secrets as environment variables, never as a file: everything after \`--\` is the command, and it never prints a value (names of secrets it left out go to stderr). Branch dev servers get them this way. Agents use \`LOCAL_NOTIS_LIST_REPOSITORY_SECRETS\` and \`LOCAL_NOTIS_MANAGE_REPOSITORY_SECRETS\`, which never return a value; people use Settings, Cloud Computer, Repository secrets.

${repositorySecretSpecs.map(renderCommandBlock).join('\n')}

## Generic Tools

${toolSpecs.map(renderCommandBlock).join('\n')}

## Profile Commands

${profileSpecs.map(renderCommandBlock).join('\n')}

## Meta Commands

${renderCommandBlock(doctorSpec)}
${renderCommandBlock(whoamiSpec)}
${renderCommandBlock(describeSpec)}

## Local Development

\`\`\`bash
cd packages/cli
npm install
node ./bin/notis.js --help
npm run docs:generate
npm test
\`\`\`
`;
}

function renderAppsSkillDoc() {
  const spaceSpecs = specsFor('spaces');
  const viewSpecs = specsFor('views');
  const doctorSpec = COMMAND_SPECS.find((spec) => spec.command_path.join(' ') === 'doctor');

  return `# Notis CLI: Space Development Workflow

When running outside the Notis container, use the \`notis\` CLI to build Notis Spaces locally. Space views are
Vite + React source using \`@notis/sdk\`. The product \`notis-spaces\` skill and its release guide own the workflow;
this file lists the commands generated from the CLI's own help.

Create and edit requests authorize delivery to the installed Space after checks; explicit read-only, preview-only
or no-deploy requests stop at local artifacts without remote mutation. Store publication requires separate approval.

## Core workflow

1. \`spaces pull\` the exact existing Space (source, resource list, Skill folders and lock file), or \`spaces init\`
   a new collection view.
2. \`spaces build\` and \`spaces verify\` the selected source with fictional fixtures.
3. \`spaces deploy\`, or \`spaces preview\` then \`spaces promote\`, within the user's authorization. Changed Skill
   folders and resource links commit with the source release.
4. Read back the published revision, then \`views find\` and \`views render\` its live view link.

## Reports and HTML

Every new page or report, self-contained or interactive, is an independent Space view. Standalone HTML pages are retired: \`notis files upload\` refuses an HTML file, and pages and reports saved before stay readable in Notis Notes. See the canonical product guidance for build, revision, native file and view-link rules.

## Commands

${[doctorSpec, ...spaceSpecs, ...viewSpecs].map(renderCommandBlock).join('\n').trimEnd()}
`;
}

function renderDbSkillDoc() {
  const doctorSpec = COMMAND_SPECS.find((spec) => spec.command_path.join(' ') === 'doctor');

  return `# Notis CLI — Database Tool Workflow

Use the generic \`notis tools\` workflow through NPX for native Notis Database operations from the terminal. The dedicated database command group has been removed.

## Setup

Run \`${NPX_NOTIS} login\` to authorize the CLI. Run commands through NPX, for example \`${NPX_NOTIS} tools search "list Notis databases"\`.

For CI, hosted agents, or internal scripts, pass a non-persisted token with \`NOTIS_JWT=<token>\` and use \`--api-base <server-url>\` when targeting a non-default server.

## Canonical database tools

- \`LOCAL_NOTIS_DATABASE_LIST_DATABASES\` — list native databases.
- \`LOCAL_NOTIS_DATABASE_GET_DATABASE\` — inspect one database schema.
- \`LOCAL_NOTIS_DATABASE_QUERY\` — query native database documents.
- \`LOCAL_NOTIS_DATABASE_UPSERT_DATABASE\` — create or update database schema. Creation links the database to at least one Space with \`links.add\` and names its main view in that Space with \`main_view\`.

## Workflow

\`\`\`bash
npx --package @notis_ai/cli@latest -- notis tools search "list Notis databases"
npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_LIST_DATABASES --arguments '{}'
npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_GET_DATABASE --get-schema
npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_GET_DATABASE --arguments '{"database_slug":"tasks"}'
npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --dry-run --arguments '{"database_slug":"tasks","query":{"page_size":10}}'
npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --arguments '{"database_slug":"tasks","query":{"page_size":10}}'
npx --package @notis_ai/cli@latest -- notis tools exec LOCAL_NOTIS_DATABASE_QUERY --arguments '{"protocol":1,"target":{"database_id":"<database id>"},"input":{"mode":"rows","page_size":10}}'
\`\`\`

A read by slug or bare \`database_id\` of a database used in Spaces runs through your main view of it and returns \`resolved_target\` (\`{space_id, binding}\`): reuse it for the next call and for every write, which never takes a bare ID.

## Supporting command

${renderCommandBlock(doctorSpec).trimEnd()}
`;
}

function syncFile(path, content, checkOnly) {
  if (checkOnly) {
    const current = readFileSync(path, 'utf-8');
    if (current !== content) {
      throw new Error(`Generated docs are out of date: ${path}`);
    }
    return;
  }
  writeFileSync(path, content);
}

const checkOnly = process.argv.includes('--check');

syncFile(resolve(cliRoot, 'README.md'), renderReadme(), checkOnly);
syncFile(resolve(repoRoot, 'packages/cli/skills/notis-spaces/cli.md'), renderAppsSkillDoc(), checkOnly);
syncFile(resolve(repoRoot, 'packages/cli/skills/notis-query/cli.md'), renderDbSkillDoc(), checkOnly);
