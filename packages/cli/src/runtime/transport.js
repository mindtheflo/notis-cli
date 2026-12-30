import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { dirname } from 'node:path';
import { gzipSync } from 'node:zlib';
import { CliError, EXIT_CODES } from './errors.js';
import { agentIdentityHeaders } from './agent-identity.js';
import { deadlineDispatcher, isTransportTimeout, networkCauseCode } from './http-agent.js';
import {
  credentialIsExpired,
  getJwtExpiration,
  getJwtSubject,
  getProfile,
  isJwtExpired,
  loadConfig,
  oauthAccessNeedsRefresh,
  oauthGrantIsDead,
  resolveConfigFile,
  resolveWorktreeRuntime,
} from './profiles.js';
import { AGENT_RENEW_REQUEST, renewAgentCredentialIfDue } from './agent-credential.js';
import { createExpiredAuthError, createInvalidAuthHints } from './auth-recovery.js';
import { refreshOAuthCredential } from './oauth.js';
import { findUpsell, renderUpsell } from './upsell.js';
import { releaseChannelMismatchError } from './release-channel.js';
import {
  callCarriesToolRequestId,
  canReplayRequest,
  findToolOutcomeUnknown,
  isTransientFailure,
  retriesEnabled,
  waitForNextAttempt,
  withAttempts,
} from './retry.js';

function escapeMultipartHeaderValue(value) {
  return String(value ?? '')
    .replace(/"/g, '%22')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

function multipartTextPart(boundary, name, value) {
  return [
    `--${boundary}`,
    `Content-Disposition: form-data; name="${escapeMultipartHeaderValue(name)}"`,
    '',
    value,
    '',
  ].join('\r\n');
}

function multipartFileHeader(boundary, binding) {
  const filename = escapeMultipartHeaderValue(binding.basename || binding.field_name);
  return [
    `--${boundary}`,
    `Content-Disposition: form-data; name="${escapeMultipartHeaderValue(binding.field_name)}"; filename="${filename}"`,
    `Content-Type: ${binding.contentType || 'application/octet-stream'}`,
    '',
    '',
  ].join('\r\n');
}

async function* multipartFileBody(boundary, payload, bindingMetadata, fileBindings) {
  yield Buffer.from(multipartTextPart(boundary, 'payload', JSON.stringify(payload)));
  yield Buffer.from(multipartTextPart(boundary, 'file_bindings', JSON.stringify(bindingMetadata)));
  for (const binding of fileBindings) {
    yield Buffer.from(multipartFileHeader(boundary, binding));
    for await (const chunk of createReadStream(binding.localPath)) {
      yield chunk;
    }
    yield Buffer.from('\r\n');
  }
  yield Buffer.from(`--${boundary}--\r\n`);
}

function createMultipartFileUpload(payload, bindingMetadata, fileBindings) {
  const boundary = `----notis-cli-${randomUUID().replace(/-/g, '')}`;
  const textParts = [
    multipartTextPart(boundary, 'payload', JSON.stringify(payload)),
    multipartTextPart(boundary, 'file_bindings', JSON.stringify(bindingMetadata)),
  ];
  const fileHeaderParts = fileBindings.map((binding) => multipartFileHeader(boundary, binding));
  const closingPart = `--${boundary}--\r\n`;
  const contentLength = [
    ...textParts,
    ...fileHeaderParts,
    ...fileBindings.map(() => '\r\n'),
    closingPart,
  ].reduce((total, part) => total + Buffer.byteLength(part), 0)
    + fileBindings.reduce((total, binding) => total + binding.size, 0);

  return {
    body: multipartFileBody(boundary, payload, bindingMetadata, fileBindings),
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': String(contentLength),
    },
    duplex: 'half',
  };
}

// The Spaces client protocol this CLI speaks. The server refuses every other
// version with a 410 `client_update_required` answer, so an older CLI is told
// to update instead of half-working.
export const SPACES_PROTOCOL = 2;
export const CLI_UPDATE_COMMAND = 'npx --package @notis_ai/cli@latest -- notis';
export const GZIP_MIN_BYTES = 4 * 1024;
// Dynamic-router endpoints verified to pass through server/main.py parse_request_data(),
// which decodes Content-Encoding: gzip JSON bodies before dispatching to the handler.
const GZIP_CAPABLE_ENDPOINT_PATTERN = /^\/(?:cli_tools|portal_skills|portal_spaces|portal_comments|portal_threads|portal_documents|portal_view_render|vault|repository_secrets|cloud_computer_ssh)(?:\/|\?|$)/;

export function shouldCompressRequestBody(path, { multipart = false, body } = {}) {
  return !multipart && Boolean(body) && typeof path === 'string' && GZIP_CAPABLE_ENDPOINT_PATTERN.test(path);
}

export function normalizeBackendError(status, payload, runtime) {
  const backendError = payload?.error;
  if (backendError === 'client_update_required') {
    return new CliError({
      code: 'cli_update_required',
      message: `This Notis CLI is too old for Spaces. Run the latest one with: ${CLI_UPDATE_COMMAND}`,
      exitCode: EXIT_CODES.usage,
      details: payload || {},
      hints: [{ command: CLI_UPDATE_COMMAND, reason: 'Run your command again with the latest Notis CLI' }],
    });
  }
  // Space errors answer {error: <stable code>, message: <readable text>}: show
  // the text (it can name the Space involved); the code stays in details.
  const codedMessage = typeof backendError === 'string' && /^[a-z][a-z0-9_]*$/.test(backendError)
    && typeof payload?.message === 'string' && payload.message ? payload.message : null;
  const message =
    backendError?.message ||
    codedMessage ||
    backendError ||
    payload?.message ||
    payload?.error ||
    `Request failed with status ${status}`;

  if (status === 401) {
    return new CliError({
      code: 'auth_invalid',
      message,
      exitCode: EXIT_CODES.auth,
      hints: [
        ...createInvalidAuthHints(runtime),
      ],
      details: payload || {},
    });
  }

  if (status === 409 && (backendError === 'store_check_required' || payload?.error_code === 'store_check_required')) {
    // The Store refused an install or update without a check receipt the person confirmed: the agent sees that code
    // and its reason (missing, expired, used, other_version, not_confirmed, unknown), with the check as the next step.
    const reason = typeof payload?.reason === 'string' && payload.reason ? payload.reason : null;
    return new CliError({
      code: 'store_check_required',
      message: reason ? `${message} (store_check_required: ${reason})` : `${message} (store_check_required)`,
      exitCode: EXIT_CODES.conflict,
      retryable: false,
      details: { ...(payload || {}), ...(reason ? { reason } : {}) },
      hints: [
        { command: 'notis spaces store check <listing-id>', reason: 'Check the Space, tell the person the risks and wait for their yes' },
        { command: 'notis spaces store install <listing-id> --request-id <id> --receipt <receipt_id> --confirmed',
          reason: 'Install with the check receipt once they said yes (update: notis spaces store update <install-id> ...)' },
        ...(payload?.hints || []),
      ],
    });
  }

  if (status === 409) {
    return new CliError({
      code: 'conflict',
      message,
      exitCode: EXIT_CODES.conflict,
      retryable: false,
      hints: payload?.hints || [],
      details: payload || {},
    });
  }

  if (status === 403 && backendError === 'release_channel_mismatch') {
    // The account belongs to the other release channel's API. Nothing here
    // can be retried; signing the profile in on its own channel fixes it.
    return releaseChannelMismatchError(payload, runtime);
  }

  if (status === 403) {
    const upsellBody = findUpsell(payload);
    if (upsellBody) {
      // Same code as every 403 so callers that treat a refusal as "not
      // available" keep working; the message and hints are the shared upsell.
      const rendered = renderUpsell(upsellBody, { apiBase: runtime?.apiBase });
      return new CliError({
        code: 'forbidden',
        message: rendered.text,
        exitCode: EXIT_CODES.auth,
        details: { ...(payload || {}), upsell: rendered.upsell },
        hints: rendered.hints,
      });
    }
    return new CliError({
      code: 'forbidden',
      message,
      exitCode: EXIT_CODES.auth,
      details: payload || {},
      hints: [
        { command: 'notis tools toolkits', reason: 'Check which toolkits are available' },
        { command: 'notis whoami', reason: 'Verify your active profile and permissions' },
        ...(payload?.hints || []),
      ],
    });
  }

  if (status === 402) {
    // Distinct from auth on purpose: an agent that sees an auth exit code will
    // loop trying to re-authenticate, when the actual fix is to add credit.
    return new CliError({
      code: 'payment_required',
      message,
      exitCode: EXIT_CODES.payment,
      details: payload || {},
      hints: payload?.hints || [],
    });
  }

  if (status >= 400 && status < 500) {
    return new CliError({
      code: 'usage_error',
      message,
      exitCode: EXIT_CODES.usage,
      details: payload || {},
      hints: payload?.hints || [],
    });
  }

  return new CliError({
    code: 'backend_error',
    message,
    exitCode: EXIT_CODES.backend,
    retryable: status >= 500,
    details: payload || {},
    hints: payload?.hints || [],
  });
}

/**
 * Pick up a dev credential that `./dev.sh` re-minted mid-process.
 *
 * Restarting the local runtime rewrites the worktree lease in place, so a
 * long-running command can recover from a single 401 instead of failing and
 * making the caller rerun it. The refreshed token still has to belong to the
 * worktree's approved test user.
 */
function reloadDevJwt(runtime, loadedProfile = null) {
  if (runtime.credentialKind !== 'worktree') {
    return false;
  }
  let nextJwt = null;
  const expectedUserId = runtime.worktreeRuntime?.expected_user_id;
  const runtimePath = runtime.worktreeRuntime?.runtime_path;
  if (runtimePath) {
    const refreshedRuntime = resolveWorktreeRuntime(dirname(runtimePath));
    if (
      refreshedRuntime
      && !refreshedRuntime.unavailable
      && refreshedRuntime.runtime_path === runtimePath
      && refreshedRuntime.profile === runtime.profileName
      && refreshedRuntime.api_base === runtime.apiBase
    ) {
      if (
        expectedUserId
        && refreshedRuntime.expected_user_id !== expectedUserId
      ) {
        throw new CliError({
          code: 'dev_runtime_identity_mismatch',
          message: 'The restarted worktree runtime belongs to a different test user',
          exitCode: EXIT_CODES.auth,
          hints: [
            { message: 'Restart this CLI command under the worktree\'s current dev identity.' },
            { message: `Expected user: ${expectedUserId}` },
          ],
        });
      }
      runtime.worktreeRuntime = refreshedRuntime;
      nextJwt = refreshedRuntime.dev_access_token;
    }
  }
  let profile = loadedProfile;
  if (!nextJwt && !profile) {
    try {
      profile = getProfile(loadConfig(), runtime.profileName);
    } catch {
      return false;
    }
  }
  nextJwt = nextJwt || (
    typeof profile?.dev_access_token === 'string' && profile.dev_access_token
      ? profile.dev_access_token
      : null
  );
  if (!nextJwt || nextJwt === runtime.jwt) {
    return false;
  }
  if (expectedUserId && getJwtSubject(nextJwt) !== expectedUserId) {
    throw new CliError({
      code: 'dev_runtime_identity_mismatch',
      message: 'The refreshed dev credential does not belong to this worktree test user',
      exitCode: EXIT_CODES.auth,
      hints: [
        { message: 'Restart ./dev.sh to restore the approved worktree identity.' },
        { message: `Expected user: ${expectedUserId}` },
      ],
    });
  }
  runtime.jwt = nextJwt;
  return true;
}

/**
 * A live worktree lease is authoritative over any stale dev metadata left in
 * the shared profile store. Prefer its explicit expiry, then the active JWT's
 * expiry, and deliberately fail closed when neither can be verified.
 */
export function getActiveWorktreeCredentialProfile(runtime, loadedProfile = {}) {
  if (runtime.credentialKind !== 'worktree') {
    return loadedProfile;
  }
  return {
    ...loadedProfile,
    dev_access_expires_at:
      runtime.worktreeRuntime?.dev_access_expires_at
      ?? getJwtExpiration(runtime.jwt)
      ?? loadedProfile.dev_access_expires_at,
  };
}

export async function prepareRequestCredential(runtime, requireAuth, timeoutMs) {
  // Refresh before spending the credential rather than after a rejection: the
  // rotating refresh token is shared with every other `notis` process reading
  // the same profile, so a lapsed access token is renewed once, under the
  // config write lock, instead of racing on a 401 retry.
  let currentProfile;
  if (runtime.credentialKind === 'oauth') {
    const storedGrant = getProfile(loadConfig(), runtime.profileName);
    const outgoingToken = runtime.oauthAccessToken || runtime.jwt;
    if (requireAuth && (
      oauthGrantIsDead(storedGrant)
      || oauthAccessNeedsRefresh({
        oauth_access_expires_at: runtime.oauthAccessExpiresAt,
        oauth_access_token: outgoingToken,
      })
    )) {
      await refreshOAuthCredential(runtime);
    }
    currentProfile = getProfile(loadConfig(), runtime.profileName);
  } else {
    currentProfile = getProfile(loadConfig(), runtime.profileName);
    reloadDevJwt(runtime, currentProfile);
    currentProfile = getActiveWorktreeCredentialProfile(runtime, currentProfile);
  }
  // A Cloud Computer command's credential naming its agent is renewed once before it lapses; a failed renewal
  // keeps the current token (agent-credential.js).
  if (requireAuth && runtime.credentialKind === 'env' && runtime.agentEnvJwt) {
    await renewAgentCredentialIfDue(runtime, {
      configFile: resolveConfigFile(),
      renew: async () => (await httpRequest({
        runtime,
        path: AGENT_RENEW_REQUEST.path,
        body: AGENT_RENEW_REQUEST.body,
        timeoutMs: Math.min(timeoutMs || AGENT_RENEW_REQUEST.timeoutMs, AGENT_RENEW_REQUEST.timeoutMs),
      })).payload,
    });
  }
  const activeOAuthProfile = runtime.credentialKind === 'oauth'
    ? {
      ...currentProfile,
      oauth_access_token: runtime.oauthAccessToken || runtime.jwt,
      oauth_access_expires_at: runtime.oauthAccessExpiresAt ?? currentProfile.oauth_access_expires_at,
    }
    : currentProfile;
  if (requireAuth && (
    credentialIsExpired(runtime, currentProfile)
    || (runtime.credentialKind === 'oauth' && credentialIsExpired(runtime, activeOAuthProfile))
  )) {
    throw createExpiredAuthError(runtime);
  }
}

export async function httpRequest({
  runtime,
  method = 'POST',
  path,
  body,
  multipart = false,
  requireAuth = true,
  spacesProtocol,
  // This attempt's own limit; defaults to the whole --timeout-ms budget.
  timeoutMs = runtime.timeoutMs,
}) {
  await prepareRequestCredential(runtime, requireAuth, timeoutMs);

  // The agent making the call, when it declares itself (agent-identity.js); a bad declaration goes as written for the backend to judge.
  const agentHeaders = agentIdentityHeaders(runtime);
  let controller = new AbortController();
  let timeout = setTimeout(() => controller.abort(), timeoutMs);
  const requestId = `req_${randomUUID().replace(/-/g, '')}`;
  const resetTimeout = () => {
    clearTimeout(timeout);
    controller = new AbortController();
    timeout = setTimeout(() => controller.abort(), timeoutMs);
  };

  const headers = {
    'X-Notis-CLI-Version': runtime.cliVersion,
    'X-Notis-Request-Id': requestId,
    ...agentHeaders,
  };
  if (spacesProtocol) headers['X-Notis-Spaces-Protocol'] = String(SPACES_PROTOCOL);
  if (!multipart) {
    headers['Content-Type'] = 'application/json';
  }

  if (requireAuth && runtime.jwt) {
    headers.Authorization = `Bearer ${runtime.jwt}`;
  }

  const gzipEligible = shouldCompressRequestBody(path, { multipart, body });
  const resolveBody = (allowGzip = true) => {
    if (!multipart) {
      if (!body) return { body: undefined, headers: {}, gzipped: false };
      const serialized = JSON.stringify(body);
      const byteLength = Buffer.byteLength(serialized, 'utf8');
      if (allowGzip && gzipEligible && byteLength >= GZIP_MIN_BYTES) {
        const compressed = gzipSync(serialized, { level: 6 });
        if (compressed.length < byteLength) {
          return {
            body: compressed,
            headers: { 'Content-Encoding': 'gzip' },
            gzipped: true,
          };
        }
      }
      return {
        body: serialized,
        headers: {},
        gzipped: false,
      };
    }
    if (typeof body === 'function') {
      return { ...body(), gzipped: false };
    }
    return {
      body,
      headers: {},
      gzipped: false,
    };
  };

  // The AbortController above is this request's one deadline (http-agent.js).
  const dispatcher = await deadlineDispatcher();
  const isOlderServerGzipRejection = (res, data, wasGzipped) => {
    if (!wasGzipped) return false;
    if (res.status === 415) return true;
    if (res.status !== 400) return false;
    if (body?.manifest && typeof body.manifest === 'object') {
      if (data?.error === 'invalid_space_release'
        && typeof body.manifest.schema === 'string'
        && /single-Space manifest|notis-space\/v1/i.test(String(data?.message || ''))) {
        return true;
      }
      // Older servers on source-publish/source-stage check require_space_icon(body.get('manifest'))
      // before validate_space_manifest, answering 400 `space_icon_required` when gzipped bytes drop to `{}`.
      if (data?.error === 'space_icon_required'
        && typeof body.manifest.icon === 'string'
        && body.manifest.icon.trim().length > 0) {
        return true;
      }
    }
    // Older servers on /cli_tools drop undecoded gzip bodies to `{}` and answer 400 `tool_name_required`.
    if (data?.error?.code === 'tool_name_required'
      && typeof body?.tool_name === 'string'
      && body.tool_name.trim().length > 0) {
      return true;
    }
    return false;
  };
  const sendOnce = async (useGzip) => {
    const reqBody = resolveBody(useGzip);
    const res = await fetch(`${runtime.apiBase}${path}`, {
      method,
      headers: { ...headers, ...reqBody.headers },
      body: reqBody.body,
      signal: controller.signal,
      ...(dispatcher ? { dispatcher } : {}),
      ...(reqBody.duplex ? { duplex: reqBody.duplex } : {}),
    });
    let data = null;
    let readErr = null;
    try {
      data = await res.json();
    } catch (error) {
      readErr = error;
      data = null;
    }
    return { requestBody: reqBody, response: res, payload: data, payloadReadError: readErr };
  };

  try {
    let allowGzip = true;
    let { requestBody, response, payload, payloadReadError } = await sendOnce(allowGzip);

    // Transparent fallback if talking to an older server build that does not decode gzip JSON bodies.
    if (isOlderServerGzipRejection(response, payload, requestBody.gzipped)) {
      allowGzip = false;
      resetTimeout();
      ({ requestBody, response, payload, payloadReadError } = await sendOnce(false));
    }

    if (response.status === 401) {
      const refreshed = runtime.credentialKind === 'oauth'
        ? await refreshOAuthCredential(runtime)
        : reloadDevJwt(runtime) && !isJwtExpired(runtime.jwt);
      if (refreshed) {
        if (requireAuth && runtime.jwt) {
          headers.Authorization = `Bearer ${runtime.jwt}`;
        }
        resetTimeout();
        ({ requestBody, response, payload, payloadReadError } = await sendOnce(allowGzip));
        if (isOlderServerGzipRejection(response, payload, requestBody.gzipped)) {
          allowGzip = false;
          resetTimeout();
          ({ requestBody, response, payload, payloadReadError } = await sendOnce(false));
        }
      }
    }

    clearTimeout(timeout);

    if (!response.ok) {
      if (
        response.status === 401
        && credentialIsExpired(
          runtime,
          getActiveWorktreeCredentialProfile(
            runtime,
            getProfile(loadConfig(), runtime.profileName),
          ),
        )
      ) {
        throw createExpiredAuthError(runtime);
      }
      const backendError = normalizeBackendError(response.status, payload, runtime);
      // Kept off the serialized error; the retry policy reads the HTTP status.
      backendError.httpStatus = response.status;
      throw backendError;
    }

    // A successful status is not a successful tool call until its response
    // body has been read. Mutations may already have committed before a socket
    // reset truncates the JSON; surface that as an ambiguous network failure
    // so callers never persist an undefined result or attempt a second write.
    if (response.status !== 204 && payloadReadError) {
      throw payloadReadError;
    }

    return {
      requestId,
      payload: payload || {},
    };
  } catch (error) {
    clearTimeout(timeout);

    if (error instanceof CliError) {
      throw error;
    }

    // This attempt's own limit, which a command may set longer or a retry shorter than --timeout-ms.
    if (error?.name === 'AbortError' || isTransportTimeout(error)) {
      // Our own deadline names its limit; a transport that stopped first (a checkout without undici) names its code.
      const limit = error?.name === 'AbortError'
        ? `within ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`}` : `before the transport gave up (${networkCauseCode(error)})`;
      throw new CliError({
        code: 'network_timeout',
        message: `${path} got no answer from ${runtime.apiBase} ${limit} (request ${requestId}).`,
        exitCode: EXIT_CODES.network,
        retryable: true,
        details: { path, request_id: requestId, timeout_ms: timeoutMs },
        hints: [
          { command: 'notis doctor', reason: 'Check API reachability' },
          // A retry's attempt gets only what is left of the budget: never suggest less than the limit already set.
          { command: `--timeout-ms ${Math.max(timeoutMs, runtime.timeoutMs || 0) * 2}`, reason: 'Retry with a longer timeout' },
        ],
      });
    }

    // fetch says only "fetch failed": the network code under it (ECONNRESET, ENOTFOUND, ...) is what a user can act on.
    const causeCode = networkCauseCode(error);
    const message = error instanceof Error ? error.message : String(error);
    throw new CliError({
      code: 'network_error',
      message: `${path} failed before ${runtime.apiBase} answered: ${message}${causeCode && !message.includes(causeCode) ? ` (${causeCode})` : ''} (request ${requestId}).`,
      exitCode: EXIT_CODES.network,
      retryable: true,
      details: { path, request_id: requestId, ...(causeCode ? { cause_code: causeCode } : {}) },
      cause: error,
    });
  }
}

export async function callTool({
  runtime,
  toolName,
  arguments_: argumentsPayload = {},
  idempotencyKey,
  fileBindings = [],
}) {
  const firstKey = idempotencyKey || (runtime.mutating ? randomUUID() : null);
  const buildPayload = (key) => ({
    tool_name: toolName,
    arguments: argumentsPayload,
    idempotency_key: key,
    cli_context: {
      output_mode: runtime.outputMode,
      profile: runtime.profileName,
      cwd: process.cwd(),
      agent_mode: runtime.agentMode,
      cli_version: runtime.cliVersion,
      ...(process.env.NOTIS_SANDBOX_ID?.trim()
        ? { sandbox_id: process.env.NOTIS_SANDBOX_ID.trim() }
        : {}),
      ...(runtime.debugEntitlementOverride
        ? { debug_entitlement_override: runtime.debugEntitlementOverride }
        : {}),
    },
  });

  const hasFiles = Array.isArray(fileBindings) && fileBindings.length > 0;
  const bindingMetadata = hasFiles
    ? fileBindings.map((binding) => {
      const {
        contentType,
        localPath,
        ...metadata
      } = binding;
      return metadata;
    })
    : [];

  const send = (key, timeoutMs) => (hasFiles
    ? httpRequest({
      runtime,
      path: '/cli_tools',
      // A function, so every attempt streams the files again from the start.
      body: () => createMultipartFileUpload(buildPayload(key), bindingMetadata, fileBindings),
      multipart: true,
      timeoutMs,
    })
    : httpRequest({
      runtime,
      path: '/cli_tools',
      body: buildPayload(key),
      timeoutMs,
    }));

  if (!retriesEnabled(runtime)) {
    let result;
    try {
      result = await send(firstKey, runtime.timeoutMs);
    } catch (error) {
      throw isTransientFailure(error) ? withAttempts(error, 1) : error;
    }
    return { ...result, idempotencyKey: firstKey, attempts: 1 };
  }

  // --timeout-ms bounds the whole call, every attempt included.
  const budgetMs = runtime.timeoutMs;
  const deadline = Date.now() + budgetMs;
  let key = firstKey;
  for (let attempt = 1; ; attempt += 1) {
    let result;
    try {
      result = await send(key, Math.max(1, deadline - Date.now()));
    } catch (error) {
      const transient = isTransientFailure(error);
      if (
        transient
        && canReplayRequest({ mutating: runtime.mutating, idempotencyKey: key })
        && await waitForNextAttempt({ attempt, deadline, budgetMs })
      ) {
        continue;
      }
      throw transient ? withAttempts(error, attempt) : error;
    }

    // The stored answer under this key is the unknown outcome itself, so only
    // a fresh key reaches the tool again; its request_id receipt dedupes it.
    if (
      runtime.mutating
      && key
      && findToolOutcomeUnknown(result.payload)
      && callCarriesToolRequestId(argumentsPayload)
      && await waitForNextAttempt({ attempt, deadline, budgetMs })
    ) {
      key = randomUUID();
      continue;
    }
    return { ...result, idempotencyKey: key, attempts: attempt };
  }
}
