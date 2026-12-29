import assert from 'node:assert/strict';
import test from 'node:test';
import { buildScrubber, runScrubbedCommand, vaultCommandSpecs } from '../src/command-specs/vault.js';

test('vaultCommandSpecs registers all 14 required notis vault subcommands', () => {
  const paths = vaultCommandSpecs.map(spec => spec.command_path.join(' ')).sort();
  assert.deepEqual(paths, [
    'vault activity',
    'vault bundles list',
    'vault bundles revoke',
    'vault check-env',
    'vault delete',
    'vault env',
    'vault link',
    'vault list',
    'vault protect',
    'vault request',
    'vault run',
    'vault set',
    'vault sync-env',
    'vault unlink',
  ]);
});

test('vault set and vault protect configure --hosts as repeatable (collect: true)', () => {
  for (const name of ['vault set', 'vault protect']) {
    const spec = vaultCommandSpecs.find(s => s.command_path.join(' ') === name);
    const hostsOpt = spec.args_schema.options.find(o => o.flags.startsWith('--hosts'));
    assert.equal(hostsOpt.collect, true, `${name} --hosts should have collect: true`);
  }
});

test('vault run and vault env configure --key as repeatable (collect: true)', () => {
  for (const name of ['vault run', 'vault env']) {
    const spec = vaultCommandSpecs.find(s => s.command_path.join(' ') === name);
    const keyOpt = spec.args_schema.options.find(o => o.flags.startsWith('--key'));
    assert.equal(keyOpt.collect, true, `${name} --key should have collect: true`);
  }
});

test('buildScrubber replaces raw, base64, url-encoded and json-escaped secret values', () => {
  // Built at runtime: a literal credential shape here would stop the public notis-cli mirror.
  const secret = ['sk', 'live', 'CliScrub+Secret/Value=9988'].join('_');
  const scrub = buildScrubber({ STRIPE_SECRET_KEY: secret, SHORT: '1234567' });
  const b64 = Buffer.from(secret, 'utf8').toString('base64');
  const b64Url = Buffer.from(secret, 'utf8').toString('base64url');
  const urlEnc = encodeURIComponent(secret);

  const output = scrub(`raw=${secret} b64=${b64} url64=${b64Url} enc=${urlEnc} short=1234567`);
  assert.doesNotMatch(output, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(output.includes(b64), false);
  assert.equal(output.includes(b64Url), false);
  assert.equal(output.includes(urlEnc), false);
  assert.equal(output.includes('short=1234567'), true);
  assert.equal(output.split('STRIPE_SECRET_KEY hidden').length - 1, 4);
});

test('runScrubbedCommand scrubs a secret split across stdout chunks and flushes before resolving', async () => {
  const secret = ['sk', 'live', 'split', 'chunk', 'secret', '4242'].join('_');
  const captured = [];
  const script = [
    'const s = process.env.MY_KEY;',
    'process.stdout.write("head:" + s.slice(0, 12));',
    'setTimeout(() => { process.stdout.write(s.slice(12) + ":tail\\n"); }, 25);',
  ].join('');
  const code = await runScrubbedCommand(
    [process.execPath, '-e', script],
    { ...process.env, MY_KEY: secret },
    { MY_KEY: secret },
    { stdout: { write: chunk => { captured.push(String(chunk)); return true; } } },
  );
  assert.equal(code, 0);
  const combined = captured.join('');
  assert.equal(combined.includes(secret), false);
  assert.match(combined, /head:MY_KEY hidden:tail/);
});

test('vault set, link, and unlink expose --repository option for unified repository keys', () => {
  for (const name of ['vault set', 'vault link', 'vault unlink']) {
    const spec = vaultCommandSpecs.find(s => s.command_path.join(' ') === name);
    const repoOpt = spec.args_schema.options.find(o => o.flags.startsWith('--repository'));
    assert.ok(repoOpt, `${name} should accept --repository <name>`);
  }
  const linkSpec = vaultCommandSpecs.find(s => s.command_path.join(' ') === 'vault link');
  const unlinkSpec = vaultCommandSpecs.find(s => s.command_path.join(' ') === 'vault unlink');
  assert.equal(linkSpec.args_schema.arguments[1].token, '[space_id]');
  assert.equal(unlinkSpec.args_schema.arguments[1].token, '[space_id]');
});
