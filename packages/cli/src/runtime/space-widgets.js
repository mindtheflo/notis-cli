/**
 * Space `widgets`: native iOS & iPadOS WidgetKit widgets declared in `defineSpace({ widgets })`.
 *
 * Each widget entry module exports a default pure function `(ctx) => SpaceWidgetRenderOutput`.
 * Every declared widget of the Space is built into one pure-JS bundle, `.notis/output/widgets/index.js`,
 * assigning `globalThis.__notisSpaceWidgets = { [widgetId]: renderFn }`, so Apple's JavaScriptCore
 * inside WidgetKit (and the Portal storyboard preview) can evaluate it with zero DOM or Node runtime.
 * `server/lib/space_widgets.py` repeats every validation check when the Space is published.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { usageError } from './errors.js';

export const WIDGETS_BUNDLE = 'widgets/index.js';
export const MAX_WIDGETS_BUNDLE_BYTES = 524_288;
export const MAX_WIDGETS = 12;
export const WIDGET_FAMILIES = Object.freeze([
  'systemSmall',
  'systemMedium',
  'systemLarge',
  'systemExtraLarge',
  'accessoryCircular',
  'accessoryRectangular',
  'accessoryInline',
]);
const WIDGET_FIELDS = ['name', 'description', 'families', 'refreshIntervalMinutes', 'url', 'uses', 'dataFunction', 'entry'];
const USES_FIELDS = ['viewerReads', 'functions'];
const VIEWER_READ_FAMILIES = ['databases', 'skills', 'usage'];

const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const listed = (value, allowed, { empty = true } = {}) => Array.isArray(value) && (empty || value.length > 0)
  && value.every(item => allowed.includes(item)) && new Set(value).size === value.length;

function textLabel(value, maxLen = 200) {
  if (typeof value === 'string') return value.trim().length > 0 && value.length <= maxLen;
  return plain(value) && typeof value.en === 'string' && value.en.trim().length > 0 && value.en.length <= maxLen
    && Object.keys(value).every(name => ['en', 'fr'].includes(name) && typeof value[name] === 'string'
      && value[name].trim().length > 0 && value[name].length <= maxLen);
}

/** Check `widgets` of one Space definition. */
export function validateSpaceWidgets(definition, { entry } = {}) {
  const { widgets } = definition;
  if (widgets == null) return;
  if (!entry) throw usageError('A container has no built code, so it declares no widgets.');
  const entries = plain(widgets) ? Object.entries(widgets) : null;
  if (!entries || entries.length < 1 || entries.length > MAX_WIDGETS) {
    throw usageError(`Declare widgets as 1 to ${MAX_WIDGETS} named widgets.`);
  }
  const declaredViewerReads = Array.isArray(definition.viewerReads) ? definition.viewerReads : [];
  const declaredFunctions = plain(definition.functions) ? definition.functions : {};
  for (const [id, spec] of entries) {
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(id)) {
      throw usageError('Each widget needs a short id: lowercase letters, digits, - and _.');
    }
    if (!plain(spec) || Object.keys(spec).some(field => !WIDGET_FIELDS.includes(field))) {
      throw usageError(`Widget ${id} takes ${WIDGET_FIELDS.join(', ')} only.`);
    }
    if (!textLabel(spec.name, 80)) {
      throw usageError(`Widget ${id} needs a name (string or { en, fr }, up to 80 characters).`);
    }
    if (!textLabel(spec.description, 240)) {
      throw usageError(`Widget ${id} needs a description (string or { en, fr }, up to 240 characters).`);
    }
    if (!listed(spec.families, WIDGET_FAMILIES, { empty: false })) {
      throw usageError(`Widget ${id} lists at least one iOS widget family from ${WIDGET_FAMILIES.join(', ')}, once each.`);
    }
    if (spec.refreshIntervalMinutes !== undefined) {
      if (!Number.isInteger(spec.refreshIntervalMinutes) || spec.refreshIntervalMinutes < 15 || spec.refreshIntervalMinutes > 1440) {
        throw usageError(`Widget ${id} sets refreshIntervalMinutes as an integer between 15 and 1440.`);
      }
    }
    if (spec.url !== undefined) {
      if (typeof spec.url !== 'string' || !spec.url.startsWith('notis://') || spec.url.length > 300) {
        throw usageError(`Widget ${id} url must be a notis:// deep link (up to 300 characters).`);
      }
    }
    const uses = spec.uses ?? {};
    if (!plain(uses) || Object.keys(uses).some(field => !USES_FIELDS.includes(field))) {
      throw usageError(`Widget ${id} declares uses as viewerReads and functions only.`);
    }
    if (uses.viewerReads !== undefined) {
      if (!listed(uses.viewerReads, VIEWER_READ_FAMILIES, { empty: false })) {
        throw usageError(`Widget ${id} lists uses.viewerReads from ${VIEWER_READ_FAMILIES.join(', ')}, once each.`);
      }
      const undeclared = uses.viewerReads.filter(family => !declaredViewerReads.includes(family));
      if (undeclared.length) {
        throw usageError(`Widget ${id} uses viewerReads not declared on this Space: ${undeclared.join(', ')}.`);
      }
    }
    if (uses.functions !== undefined) {
      if (!Array.isArray(uses.functions) || uses.functions.length === 0 || uses.functions.length > 10
        || new Set(uses.functions).size !== uses.functions.length) {
        throw usageError(`Widget ${id} lists 1 to 10 Space functions in uses.functions, once each.`);
      }
      const unknown = uses.functions.filter(fn => typeof fn !== 'string' || !Object.hasOwn(declaredFunctions, fn));
      if (unknown.length) {
        throw usageError(`Widget ${id} uses functions this Space does not declare: ${unknown.join(', ')}.`);
      }
    }
    if (spec.dataFunction !== undefined) {
      if (typeof spec.dataFunction !== 'string' || !Object.hasOwn(declaredFunctions, spec.dataFunction)) {
        throw usageError(`Widget ${id} dataFunction names a function this Space does not declare.`);
      }
      if (declaredFunctions[spec.dataFunction]?.kind !== 'read') {
        throw usageError(`Widget ${id} dataFunction ${spec.dataFunction} must have kind 'read'.`);
      }
      if (!uses.functions?.includes(spec.dataFunction)) {
        throw usageError(`Widget ${id} lists its dataFunction ${spec.dataFunction} in uses.functions.`);
      }
    }
    if (typeof spec.entry !== 'string' || !/\.[cm]?[jt]s$/.test(spec.entry)) {
      throw usageError(`Widget ${id} needs entry: the source module whose default export renders the widget, such as './widgets/${id}.ts'.`);
    }
  }
}

/** The manifest's `widgets`: each declaration without its source `entry` path. */
export function manifestWidgets(widgets) {
  return Object.fromEntries(
    Object.entries(widgets || {}).map(([id, { entry: _entry, ...declared }]) => [id, declared]),
  );
}

/** Manifest key for widgets; absent when undeclared so existing manifests stay byte-identical. */
export function widgetManifestFields(definition) {
  const declared = plain(definition.widgets) && Object.keys(definition.widgets).length > 0;
  return declared ? { widgets: manifestWidgets(definition.widgets) } : {};
}

/** { widget id: workspace-relative entry path } for a loaded selection. */
export function widgetEntryPaths(definition, resolveDefinitionPath) {
  return Object.fromEntries(
    Object.entries(definition.widgets || {}).map(([id, spec]) => [id, resolveDefinitionPath(spec.entry)]),
  );
}

/**
 * Build every iOS widget of the selected Space into `.notis/output/widgets/index.js`.
 * Produces a standalone ES2020 IIFE assigning `globalThis.__notisSpaceWidgets = { [id]: renderFn }`
 * runnable directly in Apple's JavaScriptCore inside WidgetKit.
 */
export async function buildSpaceWidgets(projectDir, entries) {
  const outputDir = join(projectDir, '.notis/output/widgets');
  rmSync(outputDir, { recursive: true, force: true });
  const ids = Object.keys(entries || {}).sort();
  if (!ids.length) return null;
  const entryPath = join(projectDir, '.notis/_widgets.ts');
  mkdirSync(dirname(entryPath), { recursive: true });
  const reference = path => JSON.stringify('./' + relative(dirname(entryPath), join(projectDir, path)).replaceAll('\\', '/'));
  const missing = ids.filter(id => !/\bexport\s+default\b|\bas\s+default\b/.test(readFileSync(join(projectDir, entries[id]), 'utf8')));
  if (missing.length) {
    throw usageError(`This Space's widgets did not build:\n${missing.map(id => `  - ${entries[id]}: export the renderer of ${id} as the module's default export.`).join('\n')}`);
  }
  writeFileSync(entryPath, [
    ...ids.map((id, index) => `import * as widgetModule${index} from ${reference(entries[id])};`),
    'const pick = (id: string, mod: { default?: unknown }) => {',
    "  if (typeof mod.default !== 'function') throw new Error(`Widget ${id} needs a default export function.`);",
    '  return mod.default;',
    '};',
    'const registry = {',
    ...ids.map((id, index) => `  ${JSON.stringify(id)}: pick(${JSON.stringify(id)}, widgetModule${index}),`),
    '};',
    '(globalThis as Record<string, unknown>).__notisSpaceWidgets = registry;',
    'export default registry;',
  ].join('\n') + '\n');
  const { build } = await import('esbuild');
  const outfile = join(projectDir, '.notis/output', WIDGETS_BUNDLE);
  let result;
  try {
    result = await build({
      absWorkingDir: projectDir,
      entryPoints: [entryPath],
      outfile,
      bundle: true,
      format: 'iife',
      platform: 'neutral',
      target: 'es2020',
      mainFields: ['module', 'main'],
      minify: true,
      sourcemap: false,
      legalComments: 'none',
      logLevel: 'silent',
      metafile: true,
      treeShaking: true,
      charset: 'utf8',
      plugins: [{
        name: 'notis-widgets',
        setup(builder) {
          builder.onResolve({ filter: /^(node:|cloudflare:|react($|\/)|react-dom($|\/))/ }, args => ({
            errors: [{
              text: `A Space widget cannot import ${args.path}: widgets run in JavaScriptCore with no DOM, React, or Node runtime.`,
            }],
          }));
          builder.onResolve({ filter: /^@notis\/sdk(\/|$)/ }, args => {
            if (args.path === '@notis/sdk/widgets') return undefined;
            return {
              errors: [{
                text: `A Space widget imports builders and types from @notis/sdk/widgets only (found ${args.path}).`,
              }],
            };
          });
        },
      }],
    });
  } catch (error) {
    const lines = (error?.errors || []).map(item => `  - ${item.location?.file ? `${item.location.file}: ` : ''}${item.text}`);
    throw usageError(`This Space's widgets did not build:\n${lines.join('\n') || `  - ${error?.message || error}`}`);
  }
  const size = Object.values(result.metafile.outputs)[0]?.bytes ?? 0;
  if (size > MAX_WIDGETS_BUNDLE_BYTES) {
    throw usageError('The built widgets of this Space are over 512 KB. Keep widget renderers lightweight for iOS WidgetKit.');
  }
  return { path: WIDGETS_BUNDLE, bytes: size };
}
