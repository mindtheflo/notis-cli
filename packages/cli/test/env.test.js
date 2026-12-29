import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { envCommandSpecs, parseEnvImportFile, serializeEnvExport } from '../src/command-specs/env.js';
import { createProgram } from '../src/cli.js';
import { OutputManager } from '../src/runtime/output.js';

function findSpec(sub) {
  const spec = envCommandSpecs.find(s => s.command_path[0] === 'env' && s.command_path[1] === sub);
  assert.ok(spec, `missing notis env ${sub}`);
  return spec;
}

const FIXTURE_RUNTIME = {
  apiBase: 'https://api-nightly.notis.ai',
  jwt: 'fixture-jwt',
  credentialKind: 'env',
  profileName: 'fixture',
  timeoutMs: 5000,
  outputMode: 'json',
  quiet: false,
  color: false,
};

test('notis env registers all 12 core subcommands on the CLI program', () => {
  const program = createProgram();
  const envCmd = program.commands.find(c => c.name() === 'env');
  assert.ok(envCmd, 'missing top-level `notis env` command group');
  const subNames = new Set(envCmd.commands.map(c => c.name()));
  for (const sub of ['list', 'diff', 'set', 'generate', 'rotate', 'copy', 'rename', 'unset', 'undo', 'check', 'export', 'import']) {
    findSpec(sub);
    assert.ok(subNames.has(sub), `program missing subcommand notis env ${sub}`);
  }
});

test('notis env export --out and redirected JSON output both round-trip losslessly into import', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'notis-env-cli-'));
  const outPath = path.join(dir, 'stable.env');
  const jsonPath = path.join(dir, 'redirected.json');

  const exportItems = [
    { name: 'PUBLIC_URL', value: 'https://api.notis.ai?a=1&b=2' },
    { name: 'MULTILINE_NOTE', value: 'line1\n  "quoted" = line2  ' },
    { name: 'APP_SECRET', reference: 'keeper://revision/11111111-1111-4111-8111-111111111111' },
  ];

  const seenBodies = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const req = JSON.parse(String(init?.body || '{}'));
    seenBodies.push(req);
    if (req.action === 'export') {
      return new Response(JSON.stringify({ status: 'success', items: exportItems }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-request-id': 'req-export-1' },
      });
    }
    return new Response(JSON.stringify({
      status: 'success',
      items: [
        { name: 'PUBLIC_URL', value: 'https://api.notis.ai?a=1&b=2' },
        { name: 'MULTILINE_NOTE', value: 'line1\n  "quoted" = line2  ' },
        { name: 'APP_SECRET', fingerprint: 'abcdef0123456789abcdef0123456789' },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req-import-1' } });
  });

  try {
    // 1. Export to explicit file (--out) and re-import
    const chunks = [];
    t.mock.method(process.stdout, 'write', chunk => { chunks.push(String(chunk)); return true; });
    const output = new OutputManager(FIXTURE_RUNTIME);

    await findSpec('export').handler({
      runtime: FIXTURE_RUNTIME,
      args: {},
      options: { resource: 'evg-stable', env: 'stable', out: outPath },
      output,
    });
    const outEnvelope = JSON.parse(chunks.join(''));
    assert.ok(typeof outEnvelope.request_id === 'string' && outEnvelope.request_id.startsWith('req_'));
    const canonical = readFileSync(outPath, 'utf8');
    assert.deepEqual(parseEnvImportFile(canonical), exportItems);

    // 2. Redirected stdout (JSON envelope from real OutputManager) also parses cleanly in import
    chunks.length = 0;
    await findSpec('export').handler({
      runtime: FIXTURE_RUNTIME,
      args: {},
      options: { resource: 'evg-stable', env: 'stable' },
      output,
    });
    const redirectedJson = chunks.join('');
    writeFileSync(jsonPath, redirectedJson);

    await findSpec('import').handler({
      runtime: FIXTURE_RUNTIME,
      args: {},
      options: { resource: 'evg-stable-clone', env: 'stable', file: jsonPath },
      output,
    });
    const importReq = seenBodies.find(b => b.action === 'import');
    assert.deepEqual(importReq.entries, exportItems);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('notis env check throws nonzero CliError when required settings are missing', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    ok: false,
    present: ['APP_SECRET'],
    missing: ['PUBLIC_URL'],
  }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req-check-1' } }));

  await assert.rejects(
    () => findSpec('check').handler({
      runtime: FIXTURE_RUNTIME,
      args: {},
      options: { resource: 'evg-stable', env: 'stable', names: 'APP_SECRET,PUBLIC_URL' },
      output: new OutputManager(FIXTURE_RUNTIME),
    }),
    err => err.code === 'env_settings_missing' && err.exitCode === 1 && typeof err.details?.request_id === 'string' && err.details.request_id.startsWith('req_'),
  );
});

test('notis env validates malformed --bytes, empty --file on rotate, and malformed import lines', async () => {
  // Malformed --bytes like 16.9 rejected
  await assert.rejects(
    () => findSpec('generate').handler({
      runtime: FIXTURE_RUNTIME,
      args: {},
      options: { resource: 'evg-nightly', env: 'nightly', name: 'APP_SECRET', bytes: '16.9' },
      output: new OutputManager(FIXTURE_RUNTIME),
    }),
    err => /integer between 16 and 64/.test(err.message),
  );

  // Empty --file="" on rotate rejected instead of silently generating a random key
  await assert.rejects(
    () => findSpec('rotate').handler({
      runtime: FIXTURE_RUNTIME,
      args: {},
      options: { resource: 'evg-nightly', env: 'nightly', name: 'APP_SECRET', file: '' },
      output: new OutputManager(FIXTURE_RUNTIME),
    }),
    err => /non-empty file path/.test(err.message),
  );

  // Malformed env line rejected with line number
  assert.throws(() => parseEnvImportFile('GOOD=1\nNOT_A_PAIR\n'), /line 2/);
  assert.throws(() => parseEnvImportFile('BAD="unterminated\n'), /line 1/);

  // Reversible serialization preserves spaces, quotes, newlines, and `=`
  const sample = [{ name: 'FOO', value: '  a="b"\nc  ' }];
  assert.deepEqual(parseEnvImportFile(serializeEnvExport(sample)), sample);
});
