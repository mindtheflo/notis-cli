import { loginWithOAuth, logoutOAuth } from '../runtime/oauth.js';
import { followAccountReleaseChannel } from '../runtime/release-channel.js';
import { invalidateSkillSyncSettingsCache } from '../runtime/skill-sync-service.js';
import { installLocalAgentContext } from './agents.js';

async function loginHandler(ctx) {
  const result = await followAccountReleaseChannel(
    ctx.runtime,
    await loginWithOAuth(ctx.runtime, ctx.options, ctx.output),
    { login: loginWithOAuth, options: ctx.options, output: ctx.output },
  );
  if (result.agentAuthorization) {
    const presentation = loginAgentAuthorizationPresentation(result.agentAuthorization);
    return ctx.output.emitSuccess({
      command: 'login',
      data: result.agentAuthorization,
      ...presentation,
    });
  }
  invalidateSkillSyncSettingsCache({ profileName: ctx.runtime.profileName });
  let agentSetup = [];
  const setupWarnings = [];
  try {
    // Login may add static CLI guidance, but automatic capture is a separate
    // explicit choice made through `notis agents install`.
    agentSetup = installLocalAgentContext(ctx, {
      onlyExisting: true,
      memoryHooks: null,
    });
  } catch (error) {
    setupWarnings.push(`Notis CLI login succeeded, but local agent context setup failed: ${error.message}`);
  }
  return ctx.output.emitSuccess({
    command: 'login',
    data: {
      authenticated: true,
      credential_source: 'oauth',
      profile: ctx.runtime.profileName,
      api_base: result.profile.api_base || ctx.runtime.apiBase,
      user_id: result.profile.oauth_user_id,
      scopes: result.profile.oauth_scopes,
      access_expires_at: result.profile.oauth_access_expires_at,
      refresh_expires_at: result.profile.oauth_refresh_expires_at,
      agent_setup: agentSetup,
    },
    humanSummary: `Notis CLI is authorized for profile "${ctx.runtime.profileName}".`,
    warnings: setupWarnings,
    hints: [
      { command: 'notis profile list', reason: 'See every account this machine can switch between' },
      { command: 'notis agents install', reason: 'Install or refresh Notis context for local agents' },
    ],
  });
}

export function loginAgentAuthorizationPresentation(authorization) {
  const browserHandOff = authorization?.hand_off === 'browser_callback';
  if (authorization?.hand_off === 'approval') {
    return {
      humanSummary: 'Give the person both authorize_url and matching_code. Ask them to approve only if the codes match. Never ask them to send the code back. Then run approval_command.',
      hints: [{ command: authorization.approval_command, reason: 'Wait for the approval and finish signing in' }],
      renderHuman: () => [
        `Authorize Notis CLI: ${authorization.authorize_url}`,
        `Matching code: ${authorization.matching_code}`,
        'Give the person both the link and the code. Ask them to approve only if the codes match. Never ask them to send the code back.',
      ].join('\n'),
    };
  }
  const nextCommand = browserHandOff
    ? authorization?.confirm_command
    : authorization?.redeem_command;
  return {
    humanSummary: browserHandOff && authorization?.browser_opened
      ? 'A Notis sign-in page opened in the user\'s browser. Tell them to sign in there (there is no code to copy), then run confirm_command. Give them the authorization URL only if they do not see the page.'
      : browserHandOff
        ? 'Give the user the authorization URL. Signing in there completes it — there is no code to ask them for.'
        : 'Give the user the authorization URL, then ask them for the code it shows.',
    hints: nextCommand
      ? [{
        command: nextCommand,
        reason: browserHandOff
          ? 'Confirm the account once they have finished in the browser'
          : 'Redeem the code shown in the browser',
      }]
      : [],
    renderHuman: () => `Authorize Notis CLI: ${authorization.authorize_url}`,
  };
}

async function logoutHandler(ctx) {
  const result = await logoutOAuth(ctx.runtime, {
    allProfiles: Boolean(ctx.options.allProfiles),
  });
  invalidateSkillSyncSettingsCache(
    ctx.options.allProfiles ? {} : { profileName: ctx.runtime.profileName },
  );
  return ctx.output.emitSuccess({
    command: 'logout',
    data: {
      oauth_connected: false,
      cleared_profiles: result.profiles,
    },
    humanSummary: logoutHumanSummary(result, {
      allProfiles: Boolean(ctx.options.allProfiles),
      profileName: ctx.runtime.profileName,
    }),
  });
}

export function logoutHumanSummary(result, { allProfiles, profileName }) {
  if (allProfiles) {
    return result.profiles.length > 0
      ? 'OAuth state was cleared from all connected or pending CLI profiles.'
      : 'No OAuth credentials were connected in any CLI profile.';
  }
  return result.profiles.includes(profileName)
    ? `OAuth state was cleared for profile "${profileName}", including any pending authorization.`
    : `No OAuth credential was connected for profile "${profileName}".`;
}

export const authCommandSpecs = [
  {
    command_path: ['login'],
    summary: 'Authorize a CLI profile in a browser with scoped OAuth access.',
    when_to_use:
      'Run this once per account you want the CLI to reach. Pass --profile to add a second account without signing the first one out.',
    args_schema: {
      arguments: [],
      options: [
        { flags: '--no-browser', description: 'Print the authorization URL without opening a browser.' },
        { flags: '--print-url', description: 'Print the authorization URL even when opening a browser.' },
        { flags: '--mode <mode>', description: 'auto (default) hands the browser callback to a background listener when this command cannot wait; browser waits in-process; link (headless) gives the person a link and a code to compare, then `--approved` waits for their approval; code shows a one-time code to copy.' },
        { flags: '--paste-code', description: 'Alias for --mode code.' },
        { flags: '--timeout-seconds <n>', description: 'Authorization lifetime in seconds (default 300 while waiting in a terminal; 1800 for detached or code hand-offs).' },
        { flags: '--scope <scope>', description: 'OAuth permission to request (repeatable). Default: every permission Notis offers the CLI.', collect: true },
        { flags: '--code <code>', description: 'Redeem the code shown in the browser after a non-interactive login.' },
        { flags: '--approved', description: 'Finish a link or code sign-in once the person approved it in their browser: waits for the approval, no code needed.' },
        { flags: '--wait <seconds>', description: 'With --approved: how long to wait for the approval (0 to 1800, default 600).' },
      ],
    },
    examples: [
      'notis login',
      'notis login --profile work',
      'notis login --profile nightly --api-base https://api-nightly.notis.ai',
      'notis login --no-browser --print-url',
      'notis login --mode browser',
      'notis login --mode code',
      'notis login --code 4f3c2b1a',
      'notis login --api-base https://api-nightly.notis.ai --mode link --json',
      'notis login --approved',
    ],
    output_schema:
      'Returns credential_source, profile, api_base, user_id, scopes, and credential expiries; non-blocking agent, machine-output, or non-interactive modes return authorize_url, expires_in, and hand_off ("browser_callback" needs no code, "approval" includes matching_code to compare with the page, then approval_command waits for approval; "code" must be redeemed with redeem_command).',
    mutates: true,
    idempotent: true,
    require_auth: false,
    allow_unknown_profile: true,
    related_commands: ['notis profile list', 'notis profile use', 'notis logout', 'notis doctor'],
    backend_call: { type: 'oauth', name: 'authorization_code+pkce' },
    handler: loginHandler,
  },
  {
    command_path: ['logout'],
    summary: 'Sign this computer out of one CLI profile: revoke and remove its OAuth credential.',
    when_to_use:
      'Use this to disconnect a single account on this computer. Its sign-ins on other computers stay, and other profiles keep their credentials unless you pass --all-profiles.',
    args_schema: {
      arguments: [],
      options: [
        { flags: '--all-profiles', description: 'Clear OAuth credentials and pending authorizations from every CLI profile.' },
      ],
    },
    examples: ['notis logout', 'notis logout --profile work', 'notis logout --all-profiles'],
    output_schema: 'Returns oauth_connected=false and the profiles whose OAuth credentials or pending authorizations were cleared.',
    mutates: true,
    idempotent: true,
    require_auth: false,
    allow_unknown_profile: true,
    related_commands: ['notis login', 'notis profile list'],
    backend_call: { type: 'oauth', name: 'revocation' },
    handler: logoutHandler,
  },
];
