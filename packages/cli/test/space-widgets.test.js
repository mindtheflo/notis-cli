import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import {
  buildSpaceWidgets,
  validateSpaceWidgets,
  widgetManifestFields,
  WIDGETS_BUNDLE,
} from '../src/runtime/space-widgets.js';

test('validateSpaceWidgets accepts valid declarations and omits entry from manifest', () => {
  const definition = {
    viewerReads: ['usage'],
    functions: {
      loadSummary: { kind: 'read' },
    },
    widgets: {
      usage_glance: {
        name: { en: 'Usage Glance', fr: 'Aperçu' },
        description: 'Live limits on your Home Screen',
        families: ['systemSmall', 'systemMedium', 'accessoryRectangular'],
        refreshIntervalMinutes: 30,
        url: 'notis://settings?tab=usage',
        uses: { viewerReads: ['usage'], functions: ['loadSummary'] },
        dataFunction: 'loadSummary',
        entry: './widgets/usage.ts',
      },
    },
  };
  validateSpaceWidgets(definition, { entry: 'src/index.tsx' });
  const manifest = widgetManifestFields(definition);
  assert.ok(manifest.widgets.usage_glance);
  assert.equal('entry' in manifest.widgets.usage_glance, false);
  assert.deepEqual(manifest.widgets.usage_glance.families, ['systemSmall', 'systemMedium', 'accessoryRectangular']);
});

test('validateSpaceWidgets rejects invalid declarations', () => {
  assert.throws(
    () => validateSpaceWidgets({ widgets: { a: { name: 'A', description: 'B', families: ['systemSmall'], entry: './w.ts' } } }, { entry: null }),
    /container/,
  );
  assert.throws(
    () => validateSpaceWidgets({
      viewerReads: [],
      widgets: { a: { name: 'A', description: 'B', families: ['systemSmall'], uses: { viewerReads: ['usage'] }, entry: './w.ts' } },
    }, { entry: 'src/index.tsx' }),
    /viewerReads not declared/,
  );
  assert.throws(
    () => validateSpaceWidgets({
      functions: { writeIt: { kind: 'write' } },
      widgets: { a: { name: 'A', description: 'B', families: ['systemSmall'], uses: { functions: ['writeIt'] }, dataFunction: 'writeIt', entry: './w.ts' } },
    }, { entry: 'src/index.tsx' }),
    /must have kind 'read'/,
  );
  assert.throws(
    () => validateSpaceWidgets({
      widgets: { a: { name: 'A', description: 'B', families: ['systemSmall'], url: 'https://example.com', entry: './w.ts' } },
    }, { entry: 'src/index.tsx' }),
    /notis:\/\//,
  );
});

test('buildSpaceWidgets compiles an ES2020 IIFE bundle executable in a bare JS sandbox', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notis-space-widgets-'));
  try {
    mkdirSync(join(dir, 'widgets'), { recursive: true });
    writeFileSync(
      join(dir, 'widgets/counter.ts'),
      `export default function render(ctx: { family: string; state?: { count?: number } }) {
        const n = (ctx.state && typeof ctx.state.count === 'number') ? ctx.state.count : 0;
        return {
          root: {
            type: 'vstack',
            children: [
              { type: 'text', text: 'Count: ' + n + ' (' + ctx.family + ')' },
            ],
          },
          url: 'notis://manage',
        };
      }\n`,
    );

    const built = await buildSpaceWidgets(dir, { counter: 'widgets/counter.ts' });
    assert.equal(built.path, WIDGETS_BUNDLE);
    assert.ok(built.bytes > 0);

    const code = readFileSync(join(dir, '.notis/output', WIDGETS_BUNDLE), 'utf8');
    const sandbox = { globalThis: {} };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(code, sandbox);
    assert.equal(typeof sandbox.__notisSpaceWidgets?.counter, 'function');
    const out = sandbox.__notisSpaceWidgets.counter({ family: 'systemSmall', state: { count: 42 } });
    assert.equal(out.root.type, 'vstack');
    assert.equal(out.root.children[0].text, 'Count: 42 (systemSmall)');
    assert.equal(out.url, 'notis://manage');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildSpaceWidgets refuses React or Node imports inside widget renderers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notis-space-widgets-bad-'));
  try {
    mkdirSync(join(dir, 'widgets'), { recursive: true });
    writeFileSync(
      join(dir, 'widgets/bad.ts'),
      `import fs from 'node:fs';
      export default function render() { return { root: { type: 'text', text: String(Boolean(fs)) } }; }\n`,
    );
    await assert.rejects(
      () => buildSpaceWidgets(dir, { bad: 'widgets/bad.ts' }),
      /cannot import node:fs/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
