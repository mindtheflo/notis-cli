// Each command maps to one Keeper action. No provider URLs, keys or arbitrary body options.
import { randomUUID } from 'node:crypto';
import { httpRequest } from '../runtime/transport.js';
import { CliError, EXIT_CODES, usageError } from '../runtime/errors.js';

const PATH = '/infra_ops';
const ENV = { flags: '--env <nightly|stable>', description: 'Keeper environment (default nightly).' };
const FIELDS = {
  service_id: ['--service-id <id>', 'Allowed Render service ID.', 'srv-example'],
  commit_id: ['--commit-id <sha>', 'Full 40-hex commit SHA. Required and checked against policy on Stable.', 'a'.repeat(40)],
  job_id: ['--job-id <id>', 'Render job ID.', 'job-example'],
  command: ['--command <command>', 'Exact approved maintenance command.', '"python -m health"'],
  query: ['--query <sql>', 'Metadata SELECT or count(*) up to 25 rows. Stable reads masked users, threads or interactions.', '"select count(*) from public.users"'],
  zone_id: ['--zone-id <id>', 'Allowed Cloudflare zone ID.', 'example'],
  worker: ['--worker <name>', 'Only this allowed worker.', 'worker-example'],
  bucket: ['--bucket <name>', 'Only this allowed R2 bucket.', 'bucket-example'],
  sandbox_id: ['--sandbox-id <id>', 'Boat sandbox ID.', 'bx_example'],
  confirm_sandbox_id: ['--confirm-sandbox-id <id>', 'Repeat the exact sandbox ID to delete on Stable.', 'bx_example'],
};
const WRITES = new Set(['trigger_deploy', 'restart_service', 'create_job', 'stop_sandbox', 'delete_sandbox']);
// These 5xx responses can only come from configuration, journal setup or a preliminary read.
const PRE_DISPATCH_ERRORS = new Set([
  'auth_unavailable', 'temporarily_unavailable', 'infra_keeper_unavailable', 'infra_ops_unavailable', 'infra_journal_unavailable',
  'infra_provider_unconfigured', 'infra_provider_error', 'invalid_provider_response',
]);

function mutationError(error, key) {
  error.details = { ...error.details, idempotency_key: key };
  const { code } = error.details;
  if (['infra_provider_rejected', 'idempotency_conflict'].includes(code)) {
    error.code = code;
    error.retryable = false;
  } else if (['provider_outcome_unknown', 'provider_receipt_missing', 'idempotency_pending'].includes(code)
      || error.code === 'network_timeout' || error.code === 'network_error' || error.httpStatus === 408
      || (error.httpStatus >= 500 && !PRE_DISPATCH_ERRORS.has(code))) {
    error.code = ['provider_receipt_missing', 'idempotency_pending'].includes(code) ? code : 'provider_outcome_unknown';
    error.retryable = false;
    error.message = `Provider outcome unknown for --idempotency-key ${key}.`;
    error.hints = [{ message: `Check the provider before retrying; if safe to reconcile, retry with --idempotency-key ${key}` }];
  }
  if (!error.message.includes(key)) error.message += ' (--idempotency-key ' + key + ')';
  return error;
}

const FAILED_STATES = new Set(['failed', 'failure', 'error', 'canceled', 'cancelled', 'deactivated',
  'build_failed', 'update_failed', 'pre_deploy_failed']);

function matchesReceipt(payload, body) {
  if (payload?.status !== 'success' || payload.environment !== body.environment
      || payload.provider !== body.provider || payload.action !== body.action
      || payload.idempotency_key !== body.idempotency_key
      || !Array.isArray(payload.items) || payload.items.length !== 1) return false;
  const [item] = payload.items;
  if (!item || item.ok === false || item.success === false || item.error
      || [item.status, item.state].some(value => FAILED_STATES.has(String(value).toLowerCase()))) return false;
  if (body.provider === 'boat') return item?.sandbox_id === body.sandbox_id;
  if (['service_id', 'serviceId'].some(key => item?.[key] !== undefined && item[key] !== body.service_id)) return false;
  if (body.action === 'restart_service') return item?.service_id === body.service_id;
  if (body.action === 'trigger_deploy' && body.commit_id
      && ['commit_id', 'commitId'].some(key => item[key] !== undefined && item[key] !== body.commit_id)) return false;
  const prefix = body.action === 'create_job' ? 'job-' : 'dep-';
  return typeof item.id === 'string' && item.id.startsWith(prefix) && Boolean(item.id.slice(prefix.length).trim());
}

function spec(command, action, summary, required = [], optional = []) {
  const [provider, ...subcommands] = command.split(' ');
  const fields = [...required, ...optional];
  const mutates = WRITES.has(action);
  const example = required.map(key => `${FIELDS[key][0].split(' ')[0]} ${FIELDS[key][2]}`).join(' ');
  return {
    command_path: [provider, ...subcommands],
    summary,
    when_to_use: `Notis operators only. ${summary}`,
    args_schema: {
      options: [ENV, ...fields.map(key => ({ flags: FIELDS[key][0], description: FIELDS[key][1] }))],
    },
    examples: [`notis ${command} ${example}`.trim()],
    mutates, idempotent: !mutates, require_auth: true,
    backend_call: { type: 'http', path: PATH },
    async handler(ctx) {
      const environment = ctx.options.env ?? 'nightly';
      if (!['nightly', 'stable'].includes(environment)) throw usageError('--env must be nightly or stable.');
      const body = { environment, provider, action };
      for (const key of fields) {
        const option = key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
        const value = ctx.options[option];
        if (value === undefined && optional.includes(key)) continue;
        if (typeof value !== 'string' || !value.trim()) throw usageError(`${FIELDS[key][0]} is required.`);
        body[key] = value;
      }
      if (action === 'trigger_deploy' && (environment === 'stable' || body.commit_id)
          && !/^[0-9a-f]{40}$/.test(body.commit_id ?? '')) {
        throw usageError('Pass the approved full 40-hex --commit-id.');
      }
      if (action === 'delete_sandbox' && environment === 'stable' && body.confirm_sandbox_id !== body.sandbox_id) {
        throw usageError('Repeat --sandbox-id exactly in --confirm-sandbox-id to delete on Stable.');
      }
      const meta = { mutating: mutates };
      if (mutates) {
        const key = ctx.globalOptions?.idempotencyKey ?? randomUUID();
        if (!/^[A-Za-z0-9._:~-]{8,160}$/.test(key)) {
          throw usageError('--idempotency-key must contain 8–160 URL-safe characters.');
        }
        body.idempotency_key = key;
        meta.idempotency_key = key;
      }
      // Allow the 30 s bridge to report an uncertain write before our own deadline.
      const timeoutMs = mutates && !ctx.globalOptions?.timeoutMs && !process.env.NOTIS_TIMEOUT_MS
        ? Math.max(45_000, ctx.runtime.timeoutMs) : ctx.runtime.timeoutMs;
      const { payload, requestId } = await httpRequest({ runtime: ctx.runtime, method: 'POST', path: PATH, body, timeoutMs })
        .catch(error => { throw mutates ? mutationError(error, body.idempotency_key) : error; });
      if (mutates && !matchesReceipt(payload, body)) {
        throw mutationError(new CliError({
          code: 'provider_outcome_unknown', message: 'Invalid write receipt.', exitCode: EXIT_CODES.backend,
          details: { code: 'provider_outcome_unknown' },
        }), body.idempotency_key);
      }
      return ctx.output.emitSuccess({
        command, data: payload, requestId, meta,
        humanSummary: JSON.stringify(payload, null, 2),
      });
    },
  };
}

export const infraCommandSpecs = [
  spec('render services', 'list_services', 'List allowed Render services.'),
  spec('render deploys', 'list_deploys', 'List recent deploys.', ['service_id']),
  spec('render deploy', 'trigger_deploy', 'Trigger a Render deploy.', ['service_id'], ['commit_id']),
  spec('render restart', 'restart_service', 'Restart a service.', ['service_id']),
  spec('render logs', 'list_logs', 'List recent log metadata without message text.', ['service_id']),
  spec('render job create', 'create_job', 'Start an approved maintenance job.', ['service_id', 'command']),
  spec('render job get', 'get_job', 'Check a job.', ['service_id', 'job_id']),
  spec('supabase sql', 'execute_sql', 'Run a bounded support SELECT (requires notis:write).', ['query']),
  spec('supabase tables', 'list_tables', 'List public tables or Stable support views.'),
  spec('supabase branches', 'list_branches', 'List branches on the pinned project.'),
  spec('cloudflare buckets', 'list_r2_buckets', 'List allowed R2 buckets.', [], ['bucket']),
  spec('cloudflare workers', 'list_workers', 'List allowed workers.', [], ['worker']),
  spec('cloudflare dns', 'list_dns_records', 'List DNS record metadata for an allowed zone.', ['zone_id']),
  spec('boat sandboxes', 'list_sandboxes', 'List scoped Boat sandboxes.'),
  spec('boat get', 'get_sandbox', 'Inspect a sandbox: state, health, last snapshot and setup.', ['sandbox_id']),
  spec('boat snapshots', 'list_saved_snapshots', 'List saved snapshots.'),
  spec('boat stop', 'stop_sandbox', 'Stop a sandbox.', ['sandbox_id']),
  spec('boat delete', 'delete_sandbox', 'Permanently delete a sandbox.', ['sandbox_id'], ['confirm_sandbox_id']),
];
