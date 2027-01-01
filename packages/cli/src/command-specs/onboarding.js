import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CliError, EXIT_CODES } from '../runtime/errors.js';
import { cliCommandWithProfile, getAuthRecovery } from '../runtime/auth-recovery.js';
import {
  credentialIsExpired,
  getProfile,
  loadConfig,
} from '../runtime/profiles.js';
import { ensureFreshOAuthCredential, loginWithOAuth } from '../runtime/oauth.js';
import { followAccountReleaseChannel } from '../runtime/release-channel.js';
import { runToolCommand } from './helpers.js';
import { loginAgentAuthorizationPresentation } from './auth.js';
import { installLocalAgentContext } from './agents.js';
import { extraAgentTarget } from '../runtime/agent-setup.js';
import { localHarnessByCliId } from '../runtime/local-harnesses.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const BUNDLED_BRIEF_PATH = join(HERE, '..', '..', 'skills', 'notis-onboarding', 'BRIEF.md');

/**
 * Ask the account whether it has already been onboarded.
 *
 * The brief itself is served unauthenticated and is identical for everyone, so
 * it can never answer this. Without the check `start` hands a year-old account
 * the new-user script, and a compliant agent re-asks the user their own name
 * and calls COMPLETE_TUTORIAL on someone who converted long ago.
 *
 * A failure here is not fatal: an unreachable tool bridge should not block
 * sign-in. It resolves to null and the caller degrades to serving the brief,
 * which is the previous behaviour.
 */
async function fetchOnboardingState(runtime) {
  try {
    const { payload } = await runToolCommand({
      runtime,
      toolName: 'LOCAL_NOTIS_GET_USER_SETTINGS',
      arguments_: {},
    });
    const data = payload?.data ?? payload?.result ?? payload;
    if (data && typeof data.onboarding_complete === 'boolean') {
      return {
        onboardingComplete: data.onboarding_complete,
        settings: data.settings || {},
        missingSettings: Array.isArray(data.missing_settings) ? data.missing_settings : [],
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The brief is served rather than bundled so it tracks the deployed server. The
 * bundled copy is a fallback for an offline or unreachable API, and the payload
 * says which one the caller got so a stale brief is diagnosable.
 */
async function fetchBrief(apiBase, timeoutMs) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs || 30_000, 30_000));
    try {
      const response = await fetch(`${apiBase.replace(/\/$/, '')}/signup/onboarding-brief`, {
        signal: controller.signal,
      });
      if (response.ok) {
        const payload = await response.json();
        if (payload?.markdown) {
          return { markdown: payload.markdown, source: 'server' };
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // fall through to the bundled copy
  }

  try {
    return { markdown: readFileSync(BUNDLED_BRIEF_PATH, 'utf-8'), source: 'bundled' };
  } catch {
    return { markdown: null, source: null };
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function spaceListing(options) {
  if (options.space === undefined) return null;
  if (typeof options.space !== 'string' || !UUID_PATTERN.test(options.space)) {
    throw new CliError({
      code: 'invalid_arguments',
      message: 'Pass --space <listing-id> with the Store listing ID from the Space link.',
      exitCode: EXIT_CODES.usage,
    });
  }
  return options.space.toLowerCase();
}

/**
 * The Space step for `start --space <listing-id>`: the person arrived from a Space link, so the agent
 * checks it, asks, installs it with the check receipt, then follows its onboarding Skill. The server
 * refuses an agent install without the receipt and the person's yes (store_check_required).
 */
function spaceSteps(listingId, runtime = {}) {
  // The steps name the exact command to run: a bare `notis` is not on PATH when the CLI runs through npx.
  const notis = cliCommandWithProfile(runtime);
  return [
    '## Install the Space this person came for',
    '',
    `1. Check it: \`${notis} spaces store check ${listingId}\` (add \`--locale fr\` for a French speaker).`,
    '2. Tell the person, in plain words, what it brings, each item of `risks` and the `recommendation`. If the result has a `trust_line`, say it word for word.',
    '3. Wait for an explicit yes. A question or "maybe" is not a yes.',
    `4. Install it: \`${notis} spaces store install ${listingId} --request-id space-${listingId} --receipt <receipt_id> --confirmed\`. Its automations arrive paused. Give the person the \`portal_url\` it returns to open their copy.`,
    '5. If the result has `onboarding_skill`, follow its `instructions` now. Never ask again for what you already know, and never call LOCAL_NOTIS_COMPLETE_TUTORIAL from it.',
  ].join('\n');
}

function isAuthenticated(runtime) {
  return Boolean(runtime.jwt)
    && !credentialIsExpired(runtime, getProfile(loadConfig(), runtime.profileName));
}

function renderAgentSetup(results) {
  const configured = (results || []).filter((result) => result?.agent && result?.instructions);
  if (!configured.length) return '';
  const lines = configured.map((result) => {
    const label = localHarnessByCliId(result.agent)?.label
      ?? extraAgentTarget(result.agent)?.label
      ?? result.agent;
    const instructions = result.instructions?.status || 'skipped';
    const memoryStatus = result.memory_hook?.status || 'skipped';
    if (memoryStatus === 'not_supported') {
      return `- ${label}: instructions ${instructions}`;
    }
    const memory = memoryStatus === 'preserved'
      ? 'memory hooks not changed'
      : `memory recall and capture ${memoryStatus}`;
    return `- ${label}: instructions ${instructions}; ${memory}`;
  });
  if (configured.some((result) => (
    result.agent === 'codex'
    && ['installed', 'updated', 'unchanged'].includes(result.memory_hook?.status)
  ))) {
    lines.push('- Codex: open /hooks once and trust the Notis hooks before they can run.');
  }
  return ['## Agent setup', ...lines].join('\n');
}

function agentSetupHints(results) {
  const hints = [];
  if ((results || []).some((result) => (
    result.agent === 'codex'
    && ['installed', 'updated', 'unchanged'].includes(result.memory_hook?.status)
  ))) {
    hints.push({ message: 'In Codex, open /hooks once and trust the Notis hooks.' });
  }
  if ((results || []).some((result) => result.status === 'not_detected')) {
    hints.push({ command: 'notis agents install', reason: 'Configure local agents later if they were not detected now' });
  }
  if ((results || []).some((result) => result.memory_hook?.status === 'preserved')) {
    hints.push({ command: 'notis agents install', reason: 'Explicitly enable Notis memory recall and completed-turn capture' });
  }
  return hints;
}

/**
 * What an authenticated `start` reports.
 *
 * A returning user does not need an onboarding script — they need orientation:
 * which account, which endpoint, and confirmation that nothing is expected of
 * them. Only an account that has genuinely not finished onboarding gets the
 * brief, so `brief: null` is a positive signal to the agent, not a failure.
 */
async function authenticatedResult(ctx) {
  const listingId = spaceListing(ctx.options);
  const state = await fetchOnboardingState(ctx.runtime);
  const onboardingComplete = state?.onboardingComplete === true;
  const base = {
    authenticated: true,
    profile: ctx.runtime.profileName,
    api_base: ctx.runtime.apiBase,
    credential_source: ctx.runtime.credentialKind,
    onboarding_complete: onboardingComplete,
    ...(state ? { known_settings: state.settings, missing_settings: state.missingSettings } : {}),
  };
  try {
    base.agent_setup = installLocalAgentContext(ctx, {
      onlyExisting: true,
      memoryHooks: null,
    });
  } catch {
    // Authentication and onboarding remain usable if a local vendor config is
    // malformed or read-only. `notis agents install` reports the exact path.
    base.agent_setup = [];
  }

  if (listingId) base.space = { listing_id: listingId, steps: spaceSteps(listingId, ctx.runtime) };

  if (onboardingComplete && listingId) {
    // Already onboarded: only the Space's check, install and onboarding-Skill steps.
    return ctx.output.emitSuccess({
      command: 'start',
      data: { ...base, brief: base.space.steps, brief_source: 'space' },
      humanSummary: `Profile "${ctx.runtime.profileName}" is set up. Check and install Space listing ${listingId}.`,
      renderHuman: () => [
        'This account has already completed onboarding. Do not run an onboarding',
        'flow and do not call LOCAL_NOTIS_COMPLETE_TUTORIAL.',
        '',
        base.space.steps,
      ].join('\n'),
      hints: [
        { command: `${cliCommandWithProfile(ctx.runtime)} spaces store check ${listingId}`, reason: 'Check the Space before installing it' },
        ...agentSetupHints(base.agent_setup),
      ],
    });
  }

  if (onboardingComplete) {
    const name = state?.settings?.first_name;
    const setupSummary = renderAgentSetup(base.agent_setup);
    return ctx.output.emitSuccess({
      command: 'start',
      data: { ...base, brief: null, brief_source: null },
      humanSummary:
        `Profile "${ctx.runtime.profileName}" is signed in and this account is already set up.`,
      renderHuman: () =>
        [
          `Signed in${name ? ` as ${name}` : ''} on profile "${ctx.runtime.profileName}".`,
          `API: ${ctx.runtime.apiBase}`,
          '',
          'This account has already completed onboarding. Do not run an onboarding',
          'flow and do not call LOCAL_NOTIS_COMPLETE_TUTORIAL.',
          ...(setupSummary ? ['', setupSummary] : []),
        ].join('\n'),
      hints: [
        { command: 'notis whoami', reason: 'Show the account and its connected toolkits' },
        { command: 'notis tools search "<what you need>"', reason: 'Find a tool and get on with the task' },
        ...agentSetupHints(base.agent_setup),
      ],
    });
  }

  const fetched = await fetchBrief(ctx.runtime.apiBase, ctx.runtime.timeoutMs);
  // A new account from a Space link: the basics first, then this Space step, then the rest of the brief.
  const brief = listingId
    ? { ...fetched, markdown: [fetched.markdown, `${base.space.steps}\n\nDo this step right after the basics (step 1), before connections.`].filter(Boolean).join('\n\n') }
    : fetched;
  const setupSummary = renderAgentSetup(base.agent_setup);
  return ctx.output.emitSuccess({
    command: 'start',
    data: { ...base, brief: brief.markdown, brief_source: brief.source },
    humanSummary: `Notis CLI is authenticated for profile "${ctx.runtime.profileName}". Onboarding is not complete.`,
    renderHuman: () => [
      brief.markdown || 'Notis CLI is authenticated.',
      setupSummary,
    ].filter(Boolean).join('\n\n'),
    hints: agentSetupHints(base.agent_setup),
  });
}

// How long a confirmation waits for the person to finish in the browser: under the two minutes a code agent's shell
// command gets by default, so the agent sees the result instead of a timeout.
const CONFIRM_WAIT_SECONDS = 90;
const WAIT_POLL_MS = 2000;

function waitSeconds(options) {
  if (options.wait === undefined) return 0;
  const seconds = Number(options.wait);
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 600) {
    throw new CliError({
      code: 'invalid_arguments',
      message: 'Pass --wait <seconds> with a whole number from 0 to 600.',
      exitCode: EXIT_CODES.usage,
    });
  }
  return seconds;
}

/** The command an agent runs once the person signed in: it keeps the Space they came for and waits for them. */
export function startConfirmCommand(command, listingId = null) {
  return [command, ...(listingId ? [`--space ${listingId}`] : []), `--wait ${CONFIRM_WAIT_SECONDS}`].join(' ');
}

/** Whether the background listener has stored this profile's sign-in yet. */
function storedSignIn(runtime) {
  const profile = getProfile(loadConfig(), runtime.profileName);
  return Boolean(profile?.oauth_access_token) && !credentialIsExpired({ credentialKind: 'oauth' }, profile);
}

/** Waits up to `seconds` for the person to finish signing in in the browser; true once they have. */
export async function waitForSignIn(runtime, seconds, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (storedSignIn(runtime)) return true;
    await sleep(Math.min(WAIT_POLL_MS, Math.max(0, deadline - Date.now())));
  }
  return storedSignIn(runtime);
}

async function startHandler(ctx) {
  const { runtime, options, output } = ctx;
  const listingId = spaceListing(options);
  const wait = waitSeconds(options);
  if (runtime.credentialKind === 'oauth') {
    try {
      await ensureFreshOAuthCredential(runtime);
    } catch {
      // A failed refresh is equivalent to no usable session here. Interactive
      // starts may still authorize again; brief-only runs surface the normal
      // authentication recovery below.
    }
  }

  // An agent confirms a browser sign-in by re-running start, so a profile
  // that is already signed in still has to land on its account's channel.
  const followChannel = (result) => followAccountReleaseChannel(runtime, result, {
    login: loginWithOAuth,
    options: { browser: true, mode: options.mode },
    output,
  });
  const authorizationResult = (authorization) => {
    const agentAuthorization = { ...authorization.agentAuthorization };
    // Confirming keeps the Space the person came for, and waits for them instead of asking them to say they are done.
    if (agentAuthorization.hand_off === 'browser_callback' && agentAuthorization.confirm_command) {
      agentAuthorization.confirm_command = startConfirmCommand(agentAuthorization.confirm_command, listingId);
    }
    const presentation = loginAgentAuthorizationPresentation(agentAuthorization);
    return output.emitSuccess({
      command: 'start',
      data: {
        authenticated: false,
        profile: runtime.profileName,
        ...agentAuthorization,
      },
      ...presentation,
    });
  };
  // An agent's confirmation with --wait: return as soon as the background listener stores the sign-in.
  const signInOrAuthorization = async (authorization) => {
    if (!authorization?.agentAuthorization || authorization.agentAuthorization.hand_off !== 'browser_callback' || !wait) {
      return authorization;
    }
    if (!(await waitForSignIn(runtime, wait))) return authorization;
    return followChannel(await loginWithOAuth(
      runtime,
      { browser: true, mode: options.mode, reusePersistedCredential: true },
      output,
    ));
  };

  // Safe to re-run: an already-authorized profile skips straight to the brief.
  if (isAuthenticated(runtime)) {
    const followed = await followChannel({ profile: getProfile(loadConfig(), runtime.profileName) });
    if (followed?.agentAuthorization) return authorizationResult(followed);
    return authenticatedResult(ctx);
  }

  if (options.briefOnly) {
    throw new CliError({
      code: 'auth_missing',
      message: `Profile "${runtime.profileName}" is not signed in to Notis yet.`,
      exitCode: EXIT_CODES.auth,
      hints: getAuthRecovery(runtime, { mode: 'missing' }).hints,
    });
  }

  // Browser authorization is the whole signup path: it creates the account when
  // the address is new and authorizes this machine either way. There is nothing
  // for the CLI to collect up front, and nothing to wait on afterwards.
  const authorization = await signInOrAuthorization(await followChannel(await loginWithOAuth(
    runtime,
    { browser: true, mode: options.mode, reusePersistedCredential: true },
    output,
  )));
  if (authorization?.agentAuthorization) {
    return authorizationResult(authorization);
  }

  // A failed authorization leaves whatever stale credential got us here in
  // place, so re-apply the same expiry test rather than reporting a machine as
  // signed in on the strength of a dead token.
  if (!isAuthenticated(runtime)) {
    throw new CliError({
      code: 'auth_missing',
      message: `Authorization did not complete for profile "${runtime.profileName}".`,
      exitCode: EXIT_CODES.auth,
      hints: getAuthRecovery(runtime, { mode: 'missing' }).hints,
    });
  }

  return authenticatedResult(ctx);
}

export const onboardingCommandSpecs = [
  {
    command_path: ['start'],
    summary: 'Create or access a Notis account and authorize this CLI profile.',
    when_to_use:
      'Run this first on a new machine, before anything that needs auth. Safe to re-run. An account that has already completed onboarding gets orientation instead of an onboarding brief.',
    args_schema: {
      arguments: [],
      options: [
        { flags: '--brief-only', description: 'Print the onboarding brief for an already-signed-in profile.' },
        { flags: '--space <listing-id>', description: 'The Store Space the person came for: adds its check, install and onboarding-Skill steps (the only steps for an account already set up).' },
        { flags: '--mode <mode>', description: 'auto (default) hands the browser callback to a background listener when this command cannot wait; browser waits in-process; link (headless) gives the person a link and a code to compare, then `notis login --approved` waits for their approval; code shows a one-time code to copy.' },
        { flags: '--wait <seconds>', description: 'While a browser sign-in is pending, wait up to this many seconds (0 to 600) for the person to finish before answering.' },
      ],
    },
    examples: [
      'notis start',
      'notis start --profile work',
      'notis start --mode browser',
      'notis start --brief-only',
      'notis start --space <listing-id>',
      'notis start --json',
    ],
    output_schema:
      'Returns {authenticated, profile, api_base, onboarding_complete, known_settings, missing_settings, agent_setup, brief, brief_source, space} once signed in — brief is null when onboarding_complete is true, except with --space, where it holds only the Space steps (brief_source "space") — or {authorize_url, expires_in, hand_off, ...} while waiting for browser authorization. hand_off is "browser_callback" when signing in finishes the login by itself (re-run confirm_command to see it land), "approval" when the person compares matching_code with the page and approves (run approval_command to finish), or "code" when the user must be asked for the code the page shows and it redeemed with redeem_command.',
    mutates: true,
    idempotent: true,
    require_auth: false,
    allow_unknown_profile: true,
    related_commands: ['notis login', 'notis profile list', 'notis doctor', 'notis tools link'],
    backend_call: { type: 'oauth', name: 'authorization_code+pkce' },
    handler: startHandler,
  },
];
