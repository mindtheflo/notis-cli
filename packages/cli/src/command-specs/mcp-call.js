/**
 * `notis mcp-call` — CLI fallback for the per-session `notis-thread-mcp` control plane.
 *
 * Mirrors T3 Code's `acp-mcp-call`: reads `NOTIS_THREAD_MCP_URL` and
 * `NOTIS_THREAD_MCP_TOKEN` injected into the coding session environment and
 * invokes `POST ${NOTIS_THREAD_MCP_URL}/call` with `{ tool, arguments }`.
 */

import { CliError, EXIT_CODES, usageError } from '../runtime/errors.js';

async function mcpCallHandler(ctx) {
  const tool = String(ctx.args.tool || '').trim();
  if (!tool) {
    throw usageError('Tool name is required (e.g. orchestrator_capabilities, delegate_task, task_status, task_cancel, ask_user, request_secret, space_comment_threads).');
  }
  const url = String(ctx.options.url || process.env.NOTIS_THREAD_MCP_URL || '').trim().replace(/\/+$/, '');
  const token = String(ctx.options.token || process.env.NOTIS_THREAD_MCP_TOKEN || '').trim();
  if (!url || !token) {
    throw new CliError({
      code: 'thread_mcp_unavailable',
      message:
        'NOTIS_THREAD_MCP_URL and NOTIS_THREAD_MCP_TOKEN are not set in this environment. `notis mcp-call` is only available inside an active Notis thread session.',
      exitCode: EXIT_CODES.auth,
    });
  }
  let parsedArgs = {};
  if (ctx.options.arguments !== undefined && ctx.options.arguments !== null && String(ctx.options.arguments).trim() !== '') {
    try {
      parsedArgs = JSON.parse(String(ctx.options.arguments));
    } catch (error) {
      throw usageError(`--arguments must be valid JSON: ${error.message}`);
    }
    if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
      throw usageError('--arguments must be a JSON object.');
    }
  }
  const endpoint = url.endsWith('/call') ? url : `${url}/call`;
  const timeoutMs = Number(ctx.runtime.timeoutMs || 60_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ tool, arguments: parsedArgs }),
      signal: controller.signal,
    });
  } catch (error) {
    throw new CliError({
      code: 'network_error',
      message: `Thread MCP call failed: ${error.message}`,
      exitCode: EXIT_CODES.network,
      retryable: true,
      cause: error,
    });
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!response.ok || data?.ok === false) {
    throw new CliError({
      code: data?.code || 'thread_mcp_error',
      message: data?.error || `Thread MCP returned HTTP ${response.status}`,
      details: { status: response.status, ...(data?.details && typeof data.details === 'object' ? data.details : {}) },
      exitCode: response.status === 401 || response.status === 403 ? EXIT_CODES.auth : EXIT_CODES.backend,
    });
  }
  return ctx.output.emitSuccess({
    command: 'mcp-call',
    data,
    humanSummary: `Called ${tool}`,
    renderHuman: () => JSON.stringify(data, null, 2),
  });
}

export const mcpCallCommandSpecs = [
  {
    command_path: ['mcp-call'],
    summary: 'Invoke a per-session Notis thread control plane tool (CLI fallback for notis-thread-mcp).',
    when_to_use: 'Use inside a Notis coding session when MCP HTTP transport is unavailable and you need orchestrator_capabilities, delegate_task, task_status, task_cancel, ask_user, request_secret, or space_comment_threads.',
    args_schema: {
      arguments: [{ token: '<tool>', key: 'tool', description: 'Thread MCP tool name.' }],
      options: [
        { flags: '--arguments <json>', description: 'JSON object of arguments for the tool.' },
        { flags: '--url <url>', description: 'Override NOTIS_THREAD_MCP_URL.' },
        { flags: '--token <token>', description: 'Override NOTIS_THREAD_MCP_TOKEN.' },
      ],
    },
    examples: [
      'notis mcp-call orchestrator_capabilities',
      'notis mcp-call delegate_task --arguments \'{"provider":"codex","task":"Write benchmarks"}\'',
      'notis mcp-call task_status --arguments \'{"task_id":"dt_abc123"}\'',
    ],
    output_schema: 'Returns the JSON payload from the Notis thread control plane.',
    mutates: true,
    idempotent: false,
    require_auth: false,
    related_commands: ['notis tools exec'],
    backend_call: { type: 'thread_mcp', method: 'POST', path: '/mcp/thread/call' },
    handler: mcpCallHandler,
  },
];
