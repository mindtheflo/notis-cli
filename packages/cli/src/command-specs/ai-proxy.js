import { httpRequest } from '../runtime/transport.js';
import { isTransientFailure, retriesEnabled } from '../runtime/retry.js';
import { usageError } from '../runtime/errors.js';

export const proxyTokenCommand = {
  command_path: ['ai-proxy', 'token'],
  summary: 'Write a short-lived Central AI Proxy token to a credential helper pipe.',
  when_to_use: 'Configure a local coding client to authenticate to the active profile’s /ai_proxy endpoint.',
  args_schema: { arguments: [], options: [] },
  examples: ['notis ai-proxy token'],
  mutates: false, idempotent: false, require_auth: true,
  backend_call: { type: 'http', method: 'POST', path: '/ai_proxy/cli-token' },
  async handler(ctx) {
    if (process.stdout.isTTY) throw usageError('Run this command through your coding client’s credential helper.');
    const retryDelaysMs = retriesEnabled(ctx.runtime) ? [250, 1000] : [];
    const budgetMs = Number(ctx.runtime?.timeoutMs) > 0 ? Number(ctx.runtime.timeoutMs) : 30_000;
    const deadline = Date.now() + budgetMs;
    let payload;
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
      const remainingMs = Math.max(1, deadline - Date.now());
      try {
        ({ payload } = await httpRequest({
          runtime: ctx.runtime,
          method: 'POST',
          path: '/ai_proxy/cli-token',
          timeoutMs: remainingMs,
        }));
        break;
      } catch (error) {
        const status = Number(error?.httpStatus || 0);
        const unconfigured = error?.details?.error === 'central_ai_proxy_unconfigured';
        const retryable = !unconfigured && (isTransientFailure(error) || status === 429 || (status >= 500 && status <= 599));
        const delayMs = retryDelaysMs[attempt];
        if (!retryable || delayMs === undefined || deadline - Date.now() <= delayMs + 1000) throw error;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    if (typeof payload?.token !== 'string' || !/^p1\.[\w-]+\.[\w-]+$/.test(payload.token)) {
      throw new Error('Notis returned an invalid AI proxy credential.');
    }
    process.stdout.write(payload.token + '\n');
    return 0;
  },
};
