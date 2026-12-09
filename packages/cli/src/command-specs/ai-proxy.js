import { httpRequest } from '../runtime/transport.js';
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
    const { payload } = await httpRequest({ runtime: ctx.runtime, method: 'POST', path: '/ai_proxy/cli-token' });
    if (typeof payload?.token !== 'string' || !/^p1\.[\w-]+\.[\w-]+$/.test(payload.token)) {
      throw new Error('Notis returned an invalid AI proxy credential.');
    }
    process.stdout.write(payload.token + '\n');
    return 0;
  },
};
