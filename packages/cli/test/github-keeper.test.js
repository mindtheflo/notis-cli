import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { githubKeeperCommandSpecs } from '../src/command-specs/github-keeper.js';

const bin = resolve(import.meta.dirname, '../bin/notis.js');
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const token = 'ghs_test_only';
const lines = `protocol=https\nhost=github.com\nusername=x-access-token\npassword=${token}\n`;

async function fixture(t, { signedIn = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'notis-keeper-'));
  const requests = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/github_keeper');
    assert.equal(req.headers.authorization, 'Bearer fixture');
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    requests.push(data);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(data.action === 'coding_token'
      ? { token, repository: 'mindtheflo/notis', permissions: {}, expires_at: 'later' }
      : { status: 'blocked', conclusion: 'failure', reasons: ['promotion'], check_run: data.publish
        ? { id: 8, head_sha: head, name: 'Notis Stable Release Gate', conclusion: 'failure' } : null }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  const env = {
    PATH: process.env.PATH, HOME: home, NODE_ENV: 'test', NOTIS_TEST_DISABLE_WORKTREE_ROUTING: '1',
    NOTIS_TEST_CLOUD_COMPUTER: '0', NOTIS_API_BASE: `http://127.0.0.1:${server.address().port}`,
    NOTIS_JWT: signedIn ? 'fixture' : undefined, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  };
  function run(file, args, stdin = '') {
    return new Promise((resolve, reject) => {
      const child = execFile(file, args, { env, cwd: home, timeout: 15000 }, (err, stdout, stderr) => {
        if (err) return reject(Object.assign(err, { stdout, stderr }));
        resolve(stdout);
      });
      // git config exits without reading its input; the exit code still decides the result.
      child.stdin.on('error', err => { if (err.code !== 'EPIPE') reject(err); });
      child.stdin.end(stdin);
    });
  }
  return { home, requests, run, cli: (...args) => run(process.execPath, [bin, 'github', ...args]) };
}

test('signed-out help lists GitHub commands without contacting the Keeper', async t => {
  const { run, cli, requests } = await fixture(t, { signedIn: false });
  assert.match(await run(process.execPath, [bin, '--help']), /github/);
  const help = await cli('--help');
  assert.match(help, /coding-token/);
  assert.match(help, /release-check/);
  assert.match(help, /record-promotion/);
  for (const command of ['coding-token', 'release-check', 'record-promotion']) {
    const { spec } = JSON.parse(await run(process.execPath, [bin, 'describe', 'github', command, '--json'])).data;
    assert.equal(spec.mutates, true);
    assert.equal(spec.idempotent, false);
    assert.ok(spec.output_schema);
  }
  for (const operation of ['get', 'store', 'erase', 'capability']) {
    await assert.rejects(cli('coding-token', '--git-credential', operation), err => {
      assert.equal(err.stdout, '');
      assert.match(err.stderr, /login|sign in|authenticate/i);
      return true;
    });
  }
  assert.deepEqual(requests, []);
});

test('token and credential output contain only the requested bytes', async t => {
  const { cli, requests } = await fixture(t);
  assert.equal(await cli('coding-token'), token + '\n');
  assert.equal(await cli('coding-token', '--repo', 'mindtheflo/notis', '--git-credential'), lines);
  assert.deepEqual(requests, [{ action: 'coding_token' }, { action: 'coding_token', repository: 'mindtheflo/notis' }]);
});

test('Git can fill GitHub HTTPS credentials and never sends store, erase or unrelated hosts to Keeper', async t => {
  const { run, requests } = await fixture(t);
  const input = 'protocol=https\nhost=github.com\n\n';
  const git = (op, body) => run('git', ['-c', `credential.helper=!"${process.execPath}" "${bin}" github coding-token --git-credential`,
    'credential', op], body);
  assert.equal((await git('fill', input)).trimEnd(), lines.trimEnd());
  await git('approve', lines + '\n');
  await git('reject', lines + '\n');
  // The fixture credential is not a real JWT. Local callbacks never validate it remotely.
  assert.equal(await run(process.execPath, [bin, 'github', 'coding-token', '--git-credential', 'capability']), '');
  await assert.rejects(git('fill', input.replace('github.com', 'other.example')));
  await assert.rejects(git('fill', input.replace('https', 'http')));
  assert.deepEqual(requests, [{ action: 'coding_token' }]);
});

test('resetting GitHub helpers isolates both fill and store from inherited helpers', async t => {
  const { home, run } = await fixture(t);
  const marker = join(home, 'other-helper');
  await run('git', ['config', '--global', 'credential.helper', `!touch "${marker}"; :`]);
  const git = (op, input) => run('git', ['-c', 'credential.https://github.com.helper=', '-c',
    `credential.https://github.com.helper=!"${process.execPath}" "${bin}" github coding-token --git-credential`,
    'credential', op], input);
  assert.equal((await git('fill', 'protocol=https\nhost=github.com\n\n')).trimEnd(), lines.trimEnd());
  await git('approve', lines + '\n');
  assert.equal(existsSync(marker), false);
});

test('shadow checks default to false, explicit publication sends the pinned promotion record', async t => {
  const { cli, home, requests } = await fixture(t);
  const args = ['release-check', '--pr', '42', '--head', head, '--json'];
  const shadow = { action: 'release_check', pr_number: 42, head_sha: head, record: {}, publish: false };
  const rehearsal = JSON.parse(await cli(...args));
  assert.equal(rehearsal.data.check_run, null);
  assert.equal(rehearsal.meta.mutating, false);
  await cli(...args, '--publish=false');
  const record = { stable_sha: base, evidence: ['test'] };
  const path = join(home, 'record.json');
  writeFileSync(path, '{"nested":[1e999]}');
  await assert.rejects(cli(...args, '--record-file', path, '--publish'), err => err.stdout.includes('--record-file'));
  writeFileSync(path, JSON.stringify(record));
  const posted = JSON.parse(await cli(...args, '--record-file', path, '--base', base, '--publish'));
  assert.equal(posted.data.check_run.id, 8);
  assert.equal(posted.meta.mutating, true);
  assert.deepEqual(requests, [shadow, shadow, { ...shadow, expected_base_sha: base, record, publish: true }]);
});

test('bad input is refused locally and malformed credentials never reach stdout', async t => {
  const [coding, release] = githubKeeperCommandSpecs;
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ token: 'bad\nhost=other.example' }));
  const ctx = { runtime: { apiBase: 'https://example.test', credentialKind: 'env', jwt: 'fixture', timeoutMs: 3000 } };
  for (const options of [{ pr: '0' }, { pr: '1.2' }, { pr: '042' }, { pr: '9007199254740992' },
    { head: 'short' }, { base: 'short' }, { publish: 'yes' },
    { recordFile: '/missing/promotion.json' }]) {
    await assert.rejects(release.handler({ ...ctx, options: { pr: '42', head, ...options } }), /--/);
  }
  await assert.rejects(coding.handler({ ...ctx, options: { repo: 'other' } }), /--repo/);
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(coding.handler({ ...ctx, options: { gitCredential: true } }), /Invalid GitHub credential/);
});

test('credential errors never fill stdout, even with machine output selected', async t => {
  const { cli, requests } = await fixture(t);
  for (const flags of [[], ['--git-credential']]) {
    await assert.rejects(cli('coding-token', '--json', '--repo', 'invalid', ...flags), err => {
      assert.equal(err.stdout, '');
      assert.match(err.stderr, /--repo/);
      return true;
    });
  }
  assert.deepEqual(requests, []);
});

test('Git paths scope the request and a conflicting path or receipt never gets a token', async t => {
  const { run, requests } = await fixture(t);
  const input = path => `protocol=https\nhost=github.com\npath=${path}\n\n`;
  const helper = [bin, 'github', 'coding-token', '--git-credential', 'get'];
  const output = await run('git', ['-c', 'credential.useHttpPath=true', '-c',
    `credential.helper=!"${process.execPath}" "${bin}" github coding-token --git-credential`,
    'credential', 'fill'], input('mindtheflo/notis.git'));
  assert.ok(output.includes(`password=${token}\n`));
  assert.equal(await run(process.execPath, helper, input('/mindtheflo/notis')), lines);
  for (const path of ['other/project.git', '../notis', 'mindtheflo/notis/extra', '']) {
    assert.equal(await run(process.execPath, [...helper, '--repo', 'mindtheflo/notis'], input(path)), '');
  }
  await assert.rejects(run(process.execPath, helper, input('other/project.git')), err => err.stdout === '');
  assert.deepEqual(requests.map(r => r.repository), ['mindtheflo/notis', 'mindtheflo/notis', 'other/project']);
});

test('lost publication receipts require inspection, unlike shadow timeouts and warmup', async t => {
  const [, release] = githubKeeperCommandSpecs;
  const runtime = { apiBase: 'https://example.test', credentialKind: 'env', jwt: 'fixture', timeoutMs: 3000 };
  const check = publish => release.handler({ runtime, options: { pr: '42', head, publish } });
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new DOMException('timeout', 'AbortError'); });
  const uncertain = err => {
    assert.equal(err.code, 'release_publication_unknown');
    assert.equal(err.retryable, false);
    assert.deepEqual(err.hints, []);
    assert.match(err.message, /Check the PR before retrying/);
    return true;
  };
  await assert.rejects(check(false), { code: 'network_timeout', retryable: true });
  await assert.rejects(check(true), uncertain);
  for (const status of [408, 409, 502, 200]) {
    fetch.mock.mockImplementation(async () => Response.json({}, { status }));
    await assert.rejects(check(true), uncertain);
  }
  for (const code of ['mirror_initializing', 'stable_keeper_unavailable', 'auth_unavailable']) {
    fetch.mock.mockImplementation(async () => Response.json({ code }, { status: 503 }));
    await assert.rejects(check(true), err => err.details.code === code && err.retryable);
  }
  const decision = { status: 'blocked', conclusion: 'failure', reasons: ['stale-head'], check_run: null };
  const refusal = { code: 'release_check_not_published', decision };
  fetch.mock.mockImplementation(async () => Response.json(refusal, { status: 409 }));
  await assert.rejects(check(true), { code: 'conflict', retryable: false });
  delete decision.check_run;
  await assert.rejects(check(true), uncertain);
  fetch.mock.mockImplementation(async () => Response.json({ ...decision,
    check_run: { id: 8, head_sha: base, name: 'Notis Stable Release Gate', conclusion: 'failure' } }));
  await assert.rejects(check(true), uncertain);
  assert.equal(fetch.mock.callCount(), 12);
  for (const body of ['', 'not JSON']) {
    fetch.mock.mockImplementation(async () => new Response(body));
    await assert.rejects(check(false), { code: 'network_error', retryable: true });
    await assert.rejects(check(true), uncertain);
  }
  for (const payload of [{}, decision, { ...decision, check_run: { id: 8 } },
    { ...decision, check_run: null, conclusion: 'success' }]) {
    fetch.mock.mockImplementation(async () => Response.json(payload));
    await assert.rejects(check(false), { code: 'invalid_release_decision', retryable: false });
  }
});

test('record-promotion signs promotion record with coordinator secret and validates receipt', async t => {
  const { createHash, createHmac } = await import('node:crypto');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const [, , recordPromotion] = githubKeeperCommandSpecs;
  const dir = mkdtempSync(join(tmpdir(), 'notis-promo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const record = { schema: 'notis-promotion/v1', nightly_sha: head, stable_sha: base, cut_utc: '2026-12-31T10:00:00Z' };
  const recordFile = join(dir, 'promotion.json');
  const secretFile = join(dir, 'coordinator.env');
  const secret = 'coordinator-secret-' + 'q'.repeat(32);
  writeFileSync(recordFile, JSON.stringify(record, null, 2));
  writeFileSync(secretFile, `KEY_KEEPER_PROMOTION_COORDINATOR_SECRET=${secret}\n`);

  const sent = [];
  const runtime = { apiBase: 'https://example.test', credentialKind: 'env', jwt: 'fixture', timeoutMs: 3000 };
  const emitted = [];
  const output = { emitSuccess: item => { emitted.push(item); return 0; } };
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    const digest = createHash('sha256').update(body.record_json, 'utf8').digest('hex');
    return Response.json({
      record_sha256: digest,
      nightly_sha: head,
      stable_sha: base,
      recorded_at: '2026-12-31T19:00:00Z',
    });
  });

  await recordPromotion.handler({ runtime, output, options: { recordFile, secretFile } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].action, 'promotion_record');
  const expectedDigest = createHash('sha256').update(sent[0].record_json, 'utf8').digest('hex');
  const expectedSig = createHmac('sha256', secret)
    .update(`promotion-record-v1\n${sent[0].coordinator_timestamp}\n${sent[0].coordinator_nonce}\n${expectedDigest}`, 'utf8')
    .digest('hex');
  assert.equal(sent[0].coordinator_signature, expectedSig);
  assert.equal(emitted[0].command, 'github record-promotion');

  // Missing or short secret is refused locally without calling fetch.
  const prevEnv = process.env.KEY_KEEPER_PROMOTION_COORDINATOR_SECRET;
  delete process.env.KEY_KEEPER_PROMOTION_COORDINATOR_SECRET;
  t.after(() => {
    if (prevEnv !== undefined) process.env.KEY_KEEPER_PROMOTION_COORDINATOR_SECRET = prevEnv;
  });
  await assert.rejects(
    recordPromotion.handler({ runtime, output, options: { recordFile } }),
    /KEY_KEEPER_PROMOTION_COORDINATOR_SECRET/,
  );
  assert.equal(fetch.mock.callCount(), 1);
});
