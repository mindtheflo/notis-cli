import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { CliError, EXIT_CODES, usageError } from '../runtime/errors.js';
import { httpRequest } from '../runtime/transport.js';

const path = '/github_keeper';
const PROMOTION_RECORD_DOMAIN = 'promotion-record-v1';
const SHA40 = /^[0-9a-f]{40}$/;
const SHA64 = /^[0-9a-f]{64}$/;
const keeper = {
  require_auth: true, mutates: true, idempotent: false,
  backend_call: { type: 'http', method: 'POST', path },
};

const repositoryPattern = /^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/;

async function githubRequest(input, repo) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  const fields = new Map();
  for await (const line of lines) {
    if (!line) break;
    const i = line.indexOf('=');
    const key = line.slice(0, i);
    if (i < 1 || (fields.has(key) && !key.endsWith('[]'))) return false;
    fields.set(key, line.slice(i + 1));
  }
  if (fields.get('protocol') !== 'https' || fields.get('host') !== 'github.com') return false;
  if (!fields.has('path')) return { repo };
  const requested = fields.get('path').replace(/^\//, '').replace(/\.git$/, '');
  if (!repositoryPattern.test(requested) || (repo !== undefined && requested !== repo)) return false;
  return { repo: requested };
}

const codingToken = {
  ...keeper,
  command_path: ['github', 'coding-token'],
  credential_stdout: true,
  output_schema: 'Raw token or Git HTTPS credential lines on stdout. Errors go to stderr.',
  summary: 'Print a short-lived repository token from the Nightly GitHub App.',
  when_to_use: 'Operators only. Pipe the token to a client or use the Git HTTPS credential helper.',
  args_schema: {
    arguments: [{ token: '[operation]', description: 'Git supplies get, store or erase when invoking the helper.' }],
    options: [
      { flags: '--repo <owner/repo>', description: 'Request the repository configured on the Keeper.' },
      { flags: '--git-credential', description: 'Write Git credential lines for https://github.com.' },
    ],
  },
  examples: ['notis github coding-token --repo mindtheflo/notis --git-credential'],
  async handler(ctx) {
    const { gitCredential } = ctx.options;
    let { repo } = ctx.options;
    const operation = ctx.args?.operation;
    if (operation !== undefined) {
      if (!gitCredential) throw usageError('Git operations require --git-credential.');
      // Git also invokes helpers after authentication. Never store or echo its input.
      if (operation === 'store' || operation === 'erase' || operation === 'capability') return 0;
      if (operation !== 'get') throw usageError('Unknown Git credential operation.');
      const request = await githubRequest(ctx.stdin ?? process.stdin, repo);
      if (!request) return 0;
      repo = request.repo;
    }
    const body = { action: 'coding_token' };
    if (repo !== undefined) {
      if (!repositoryPattern.test(repo)) throw usageError('Pass --repo owner/repo.');
      body.repository = repo;
    }
    const { payload } = await httpRequest({ runtime: ctx.runtime, path, body });
    const token = payload?.token;
    if (typeof token !== 'string' || !/^[!-~]+$/.test(token) || (repo && payload.repository !== repo)) {
      throw new Error('Invalid GitHub credential response.');
    }
    process.stdout.write(gitCredential
      ? `protocol=https\nhost=github.com\nusername=x-access-token\npassword=${token}\n`
      : token + '\n');
    return 0;
  },
};

function validDecision(payload, publishedHead = null) {
  const conclusions = { pass: 'success', blocked: 'failure', 'needs-owner': 'action_required' };
  if (typeof payload?.status !== 'string' || !Object.hasOwn(conclusions, payload.status)
      || conclusions[payload.status] !== payload.conclusion || !Array.isArray(payload.reasons)
      || (payload.status === 'blocked' && !payload.reasons.length)
      || !payload.reasons.every(reason => typeof reason === 'string' && reason.length > 0)) return false;
  const check = payload.check_run;
  if (!publishedHead) return check === null;
  return Number.isSafeInteger(check?.id) && check.id > 0 && check.head_sha === publishedHead
    && check.name === 'Notis Stable Release Gate' && check.conclusion === payload.conclusion;
}

function confirmedRefusal(details) {
  return details?.code === 'release_check_not_published' && details.decision?.status === 'blocked'
    && validDecision(details.decision);
}

const releaseCheck = {
  ...keeper,
  command_path: ['github', 'release-check'],
  output_schema: 'Stable decision with status, reasons, conclusion and check_run. Only --publish posts a check.',
  summary: 'Check a release pull request with the Stable GitHub App.',
  when_to_use: 'Operators only. Inspect the decision before publishing a GitHub check.',
  args_schema: {
    options: [
      { flags: '--pr <number>', description: 'Release pull request number.' },
      { flags: '--head <sha>', description: 'Full pull request head SHA.' },
      { flags: '--base <sha>', description: 'Expected Stable SHA, matching the promotion record.' },
      { flags: '--record-file <path>', description: 'JSON promotion record.' },
      { flags: '--publish [boolean]', description: 'Post the check on GitHub (default false).' },
    ],
  },
  examples: [`notis github release-check --pr 42 --head ${'a'.repeat(40)} --record-file promotion.json`],
  async handler(ctx) {
    const { pr, head, base, recordFile, publish = false } = ctx.options;
    if (!/^[1-9]\d*$/.test(pr) || !Number.isSafeInteger(Number(pr))) throw usageError('Pass a positive --pr number.');
    for (const [name, sha] of [['head', head], ['base', base]]) {
      if (name === 'base' && sha === undefined) continue;
      if (!/^[0-9a-f]{40}$/.test(sha)) throw usageError(`Pass a full lowercase 40-hex --${name} SHA.`);
    }
    if (![true, false, 'true', 'false'].includes(publish)) throw usageError('Use --publish or --publish=false.');
    let record = {};
    if (recordFile !== undefined) {
      try {
        record = JSON.parse(await readFile(recordFile, 'utf8'), (_, value) => {
          if (typeof value === 'number' && !Number.isFinite(value)) throw new RangeError();
          return value;
        });
      } catch {
        throw usageError('Cannot read --record-file as JSON.');
      }
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw usageError('--record-file must contain a JSON object.');
      }
      if (base && Object.hasOwn(record, 'stable_sha') && record.stable_sha !== base) {
        throw usageError('--base differs from stable_sha in the promotion record.');
      }
    }
    const body = {
      action: 'release_check', pr_number: Number(pr), head_sha: head, expected_base_sha: base,
      record, publish: publish === true || publish === 'true',
    };
    const timeoutMs = ctx.globalOptions?.timeoutMs || process.env.NOTIS_TIMEOUT_MS
      ? ctx.runtime.timeoutMs : 190_000;
    let response;
    try {
      response = await httpRequest({ runtime: ctx.runtime, path, body, timeoutMs });
    } catch (error) {
      const beforeDispatch = error.httpStatus === 503
        && ['mirror_initializing', 'stable_keeper_unavailable', 'auth_unavailable'].includes(error.details?.code);
      const uncertain = ['network_timeout', 'network_error'].includes(error.code)
        || (error.httpStatus === 409 && !confirmedRefusal(error.details))
        || error.httpStatus === 408 || (error.httpStatus >= 500 && !beforeDispatch);
      if (!body.publish || !uncertain) throw error;
      throw new CliError({
        code: 'release_publication_unknown', exitCode: error.exitCode, details: error.details,
        message: 'Publication outcome unknown. Check the PR before retrying.', cause: error,
      });
    }
    const { payload, requestId } = response;
    if (!validDecision(payload, body.publish ? head : null)) {
      throw new CliError({
        code: body.publish ? 'release_publication_unknown' : 'invalid_release_decision',
        exitCode: EXIT_CODES.backend,
        message: body.publish ? 'Invalid check receipt. Check the PR before retrying.' : 'Invalid shadow check decision.',
      });
    }
    return ctx.output.emitSuccess({
      command: 'github release-check', data: payload, requestId, meta: { mutating: body.publish },
      humanSummary: JSON.stringify(payload, null, 2),
    });
  },
};

function validPromotionReceipt(payload, record) {
  return typeof payload?.record_sha256 === 'string' && SHA64.test(payload.record_sha256)
    && payload.nightly_sha === record.nightly_sha
    && payload.stable_sha === record.stable_sha
    && typeof payload.recorded_at === 'string' && payload.recorded_at.length > 0;
}

const recordPromotion = {
  ...keeper,
  command_path: ['github', 'record-promotion'],
  output_schema: 'Recorded promotion digest with record_sha256, nightly_sha, stable_sha, and recorded_at.',
  summary: 'Deliver a coordinator-signed promotion record to the Stable Key Keeper.',
  when_to_use: 'Release coordinators only. Signs promotion.json with KEY_KEEPER_PROMOTION_COORDINATOR_SECRET and stores it on key-keeper-stable before publishing the Stable Release Gate check.',
  args_schema: {
    options: [
      { flags: '--record-file <path>', description: 'JSON promotion record (schema notis-promotion/v1).' },
      { flags: '--secret-file <path>', description: 'File containing KEY_KEEPER_PROMOTION_COORDINATOR_SECRET (defaults to env var).' },
    ],
  },
  examples: ['notis github record-promotion --record-file promotion.json'],
  async handler(ctx) {
    const { recordFile, secretFile } = ctx.options;
    if (!recordFile) throw usageError('Pass --record-file <path>.');
    let record;
    try {
      record = JSON.parse(await readFile(recordFile, 'utf8'), (_, value) => {
        if (typeof value === 'number' && !Number.isFinite(value)) throw new RangeError();
        return value;
      });
    } catch {
      throw usageError('Cannot read --record-file as JSON.');
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)
        || record.schema !== 'notis-promotion/v1'
        || typeof record.nightly_sha !== 'string' || !SHA40.test(record.nightly_sha)
        || typeof record.stable_sha !== 'string' || !SHA40.test(record.stable_sha)) {
      throw usageError('--record-file must contain a valid notis-promotion/v1 JSON object with nightly_sha and stable_sha.');
    }
    let rawSecret;
    if (secretFile !== undefined) {
      try {
        rawSecret = await readFile(secretFile, 'utf8');
      } catch {
        throw usageError('Cannot read --secret-file.');
      }
      // Support either a raw secret file or a KEY_KEEPER_PROMOTION_COORDINATOR_SECRET=... dotenv line.
      const envLine = rawSecret.split(/\r?\n/).find((line) => line.trim().startsWith('KEY_KEEPER_PROMOTION_COORDINATOR_SECRET='));
      if (envLine) rawSecret = envLine.split('=').slice(1).join('=');
    } else {
      rawSecret = process.env.KEY_KEEPER_PROMOTION_COORDINATOR_SECRET || '';
    }
    const secret = String(rawSecret || '').trim().replace(/^["']|["']$/g, '');
    if (secret.length < 32) {
      throw usageError('KEY_KEEPER_PROMOTION_COORDINATOR_SECRET (at least 32 characters) is required via environment or --secret-file.');
    }
    const recordJson = JSON.stringify(record);
    const coordinatorTimestamp = Math.floor(Date.now() / 1000);
    const coordinatorNonce = randomBytes(24).toString('hex');
    const recordDigest = createHash('sha256').update(recordJson, 'utf8').digest('hex');
    const signingMessage = `${PROMOTION_RECORD_DOMAIN}\n${coordinatorTimestamp}\n${coordinatorNonce}\n${recordDigest}`;
    const coordinatorSignature = createHmac('sha256', secret).update(signingMessage, 'utf8').digest('hex');
    const body = {
      action: 'promotion_record',
      record_json: recordJson,
      coordinator_timestamp: coordinatorTimestamp,
      coordinator_nonce: coordinatorNonce,
      coordinator_signature: coordinatorSignature,
    };
    const { payload, requestId } = await httpRequest({ runtime: ctx.runtime, path, body });
    if (!validPromotionReceipt(payload, record)) {
      throw new CliError({
        code: 'invalid_promotion_receipt',
        exitCode: EXIT_CODES.backend,
        message: 'Invalid promotion record receipt from Stable Key Keeper.',
      });
    }
    return ctx.output.emitSuccess({
      command: 'github record-promotion', data: payload, requestId, meta: { mutating: true },
      humanSummary: JSON.stringify(payload, null, 2),
    });
  },
};

export const githubKeeperCommandSpecs = [codingToken, releaseCheck, recordPromotion];
