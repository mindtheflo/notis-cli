/**
 * What a view declares (V4): path, typed params, shows, memory, chrome and a Markdown override.
 * Mirrors server/lib/space_view_manifest.py, which re-checks every release; property-level checks
 * need the linked schemas and run on the server during `spaces verify` and deploy (a record param's
 * page rule is also checked here against a database created in the same release).
 * Every presentation requires path, description and memory, including sources that omit
 * specVersion. Containers remain non-executable; explicit specVersion 2 is unchanged.
 */
import { usageError } from './errors.js';
import { editorsOnlyFlag, manifestDeclarations } from './space-audience.js';
import portalRouteRoots from '../../config/portal-route-roots.json' with { type: 'json' };
const RESERVED_PATHS = new Set(portalRouteRoots);

export const VIEW_SPEC_VERSION = 2;
export const VIEW_DEFINITION_FIELDS = Object.freeze(['specVersion', 'path', 'params', 'shows', 'memory', 'chrome', 'markdown', 'questions']);
export const VIEW_PARAM_TYPES = Object.freeze(['record', 'enum', 'text', 'number', 'date', 'period', 'boolean']);
const RELATIVE_DATES = ['today', 'tomorrow'];
const PERIODS = [...RELATIVE_DATES, 'this_week', 'last_week', 'this_month', 'last_month'];
// `view_as` is the Portal's View as the public (server/lib/space_view_manifest.py RESERVED_PARAMS).
const RESERVED_PARAMS = new Set(['record', 'assistantThread', 'view_as']);
const PAGE_ONLY = ['params', 'shows', 'memory', 'chrome', 'markdown', 'questions'];
const NAME = /^[a-z][A-Za-z0-9_]{0,63}$/;
// Credentials never ride in links, so no view param may look like one (the Portal drops these names).
const CREDENTIAL_PARAM = /^(?:jwt|code|state|key)$|token|secret|password|credential|session|auth|api_?key/i;
const WORD = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_TAIL = /(?:^|-)(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const PLACEHOLDER = /^\{([a-z][A-Za-z0-9_]{0,63})(?:\.([^{}.\s][^{}]{0,199}))?\}$/;
const RECORD_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SERVICE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const FIELD_KEYS = ['property', 'property_id', 'column'];
const OPS = new Set(['equals', 'not_equals', 'in', 'contains', 'not_contains', 'starts_with', 'ends_with', 'is_empty', 'is_not_empty',
  'greater_than', 'less_than', 'greater_than_or_equal_to', 'less_than_or_equal_to', 'does_not_contain', 'before', 'after',
  'on_or_before', 'on_or_after']);
// A record param's page rule (`page: { where }`) reads only these fields, with fixed values.
const PAGE_COLUMN_OPS = { record_key: ['equals', 'not_equals', 'in'], id: ['equals', 'not_equals', 'in'],
  content_type: ['equals', 'not_equals', 'is_empty', 'is_not_empty'], file_type: ['equals', 'not_equals', 'is_empty', 'is_not_empty'],
  title: ['equals', 'not_equals', 'is_empty', 'is_not_empty'] };
const PAGE_PROPERTY_OPS = { select: ['equals', 'not_equals', 'in', 'is_empty', 'is_not_empty'], checkbox: ['equals', 'not_equals'] };
// `in` lists up to 500 record ids, or up to 100 options of a select or status property (in_list_limit in
// server/lib/native_data_query.py).
const IN_LIMITS = { column: [500, 'record ids'], property: [100, 'options'] };
// A filter nests at most 12 levels and holds at most 200 conditions (normalize_native_filter).
const MAX_FILTER_DEPTH = 12;
const MAX_FILTER_CONDITIONS = 200;

function inLimit(field) {
  return IN_LIMITS[plain(field) && 'column' in field ? 'column' : 'property'];
}

// What an `in` adds to the filter: a property `in` listing more than one value reads as an `or` of them, so it adds
// that many conditions and one level; a column `in` adds nothing (in_expansion in server/lib/native_data_query.py).
function inExpansion(field, value) {
  return plain(field) && !('column' in field) && Array.isArray(value) && value.length > 1 ? value.length : 0;
}
const EMPTY_OPS = new Set(['is_empty', 'is_not_empty']);
const KIND_ALIASES = { phone: 'phone_number', string: 'text' };
const CRON_BOUNDS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const DEBOUNCE = [60, 86400];

const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value, limit) => typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= limit && !CONTROL.test(value);
const isoDate = value => typeof value === 'string' && DATE.test(value) && !value.startsWith('0000-') && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
// A text filter value the database can store (no NUL, no lone surrogate), as native queries accept it.
const filterText = value => typeof value === 'string' && value.length <= 16384 && !value.includes('\u0000') && value.isWellFormed();
// Python's casefold, closely enough for property names ("ß" matches "ss").
const fold = value => String(value).toUpperCase().toLowerCase();

export function validateViewPath(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 100) {
    throw usageError('Declare path as the words of this view\'s links, such as "notes" or "seo/keywords".');
  }
  const segments = value.split('/');
  if (segments.length > 4 || segments.some(segment => !WORD.test(segment) || ID_TAIL.test(segment))) {
    throw usageError('A path is up to four lowercase words (a-z, 0-9, dashes) separated by "/", without ids.');
  }
  if (RESERVED_PATHS.has(segments[0])) throw usageError(`The path "${segments[0]}" belongs to the Portal. Choose another first word.`);
  return value;
}

function validCron(value) {
  const fields = typeof value === 'string' ? value.split(' ') : [];
  if (fields.length !== 5) return false;
  return fields.every((field, index) => {
    const [low, high] = CRON_BOUNDS[index];
    const inRange = number => /^\d+$/.test(number) && Number(number) >= low && Number(number) <= high;
    if (index === 0) return inRange(field);
    return field.split(',').every(part => {
      const [base, step, extra] = part.split('/');
      if (extra !== undefined || (step !== undefined && !(/^\d+$/.test(step) && Number(step) >= 1 && Number(step) <= high))) return false;
      if (base === '*') return true;
      const [start, end, more] = base.split('-');
      if (more !== undefined || !inRange(start) || (end !== undefined && (!inRange(end) || Number(start) > Number(end)))) return false;
      return true;
    });
  });
}

function validateMemory(memory) {
  if (!plain(memory) || Object.keys(memory).sort().join(',') !== 'attachments,markdown,screenshot,snapshots') {
    throw usageError('Declare memory as { markdown, attachments, screenshot, snapshots }; see the memory guide.');
  }
  if (['markdown', 'attachments', 'screenshot'].some(name => typeof memory[name] !== 'boolean')) {
    throw usageError('memory.markdown, memory.attachments and memory.screenshot are true or false.');
  }
  if (!Array.isArray(memory.snapshots) || memory.snapshots.length > 3) {
    throw usageError('memory.snapshots lists on_render, { scheduled } and { on_change }, each at most once ([] for none).');
  }
  const seen = new Set();
  for (const strategy of memory.snapshots) {
    let kind;
    if (strategy === 'on_render') kind = 'on_render';
    else if (plain(strategy) && Object.keys(strategy).join(',') === 'scheduled') {
      kind = 'scheduled';
      if (!validCron(strategy.scheduled)) throw usageError('A scheduled snapshot uses a five-field UTC cron with a fixed minute, such as "0 7 * * 1".');
    } else if (plain(strategy) && Object.keys(strategy).join(',') === 'on_change') {
      kind = 'on_change';
      const debounce = strategy.on_change?.debounceSeconds;
      if (!plain(strategy.on_change) || Object.keys(strategy.on_change).join(',') !== 'debounceSeconds' || !Number.isInteger(debounce)
        || debounce < DEBOUNCE[0] || debounce > DEBOUNCE[1]) {
        throw usageError(`An on_change snapshot waits debounceSeconds (${DEBOUNCE[0]} to ${DEBOUNCE[1]}) after the last change.`);
      }
    } else throw usageError('memory.snapshots lists on_render, { scheduled: "<cron>" } or { on_change: { debounceSeconds } }.');
    if (seen.has(kind)) throw usageError('Declare each memory snapshot strategy at most once.');
    seen.add(kind);
  }
}

/** One typed param value, as the SDK and the server accept it. */
export function viewParamValue(declaration, value) {
  switch (declaration.type) {
    case 'text': return typeof value === 'string' && value.length <= 500 && !CONTROL.test(value);
    case 'enum': return typeof value === 'string' && (declaration.values || []).includes(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'date': return RELATIVE_DATES.includes(value) || isoDate(value);
    case 'period': {
      if (PERIODS.includes(value)) return true;
      const parts = typeof value === 'string' ? value.split('/') : [];
      return parts.length === 2 && parts.every(isoDate) && parts[0] <= parts[1];
    }
    case 'record': return typeof value === 'string' && RECORD_KEY.test(value);
    default: return false;
  }
}

function validateParam(name, declaration, resources) {
  if (!NAME.test(name) || RESERVED_PARAMS.has(name) || CREDENTIAL_PARAM.test(name)) throw usageError(`Param names are camelCase words; "${name}" is not available.`);
  const allowed = new Set(['type', 'description', 'required', 'default', 'values', 'database', 'main', 'slugProperty', 'page', 'timezone', 'editorsOnly']);
  if (!plain(declaration) || Object.keys(declaration).some(field => !allowed.has(field)) || !VIEW_PARAM_TYPES.includes(declaration.type)) {
    throw usageError(`Declare param "${name}" as { type, description, ... } with type ${VIEW_PARAM_TYPES.join(', ')}.`);
  }
  if (!text(declaration.description, 500)) throw usageError(`Describe param "${name}": what it selects, for agents and people.`);
  if ('timezone' in declaration) {
    try {
      if (!['date', 'period'].includes(declaration.type) || typeof declaration.timezone !== 'string' || !declaration.timezone) throw new Error();
      new Intl.DateTimeFormat('en', { timeZone: declaration.timezone });
    } catch { throw usageError(`Param "${name}": timezone is an IANA timezone for a date or period.`); }
  }
  if ('required' in declaration && typeof declaration.required !== 'boolean') throw usageError(`Param "${name}": required is true or false.`);
  // The public never sets an editor-only param, so it must open the view without it (its default, if any, applies).
  const editorOnly = editorsOnlyFlag(declaration.editorsOnly, `Param "${name}"`);
  if (editorOnly && declaration.required === true) {
    throw usageError(`Param "${name}": an editor-only param cannot be required, or the public could never open this view. Give it a default instead.`);
  }
  // A record param chooses the record a page or a record Site shows: hidden from the public, its filters would
  // read as unset and widen to every record (server/lib/space_audience.py refuses it too).
  if (editorOnly && declaration.type === 'record') {
    throw usageError(`Param "${name}": a record param chooses the record this view shows, so it cannot be editors-only. Mark the lists or columns it reveals instead.`);
  }
  if (declaration.type === 'enum') {
    const values = declaration.values;
    if (!Array.isArray(values) || values.length < 1 || values.length > 100 || new Set(values).size !== values.length
      || values.some(value => !text(value, 100))) throw usageError(`Param "${name}": an enum lists its distinct values.`);
  } else if ('values' in declaration) throw usageError(`Param "${name}": only enum params list values.`);
  if (declaration.type === 'record') {
    if (resources[declaration.database]?.kind !== 'database') {
      throw usageError(`Param "${name}": a record param names a database this Space declares in resources.`);
    }
    if ('main' in declaration && typeof declaration.main !== 'boolean') throw usageError(`Param "${name}": main is true or false.`);
    if ('slugProperty' in declaration && !text(declaration.slugProperty, 200)) throw usageError(`Param "${name}": slugProperty names a property of its database.`);
    if ('default' in declaration) throw usageError(`Param "${name}": a record param has no default record.`);
    if ('page' in declaration) {
      if (declaration.required === true) throw usageError(`Param "${name}": a page param is optional, so Back opens its view without it.`);
      validatePage(name, declaration.page, resources[declaration.database]);
    }
  } else if (['database', 'main', 'slugProperty', 'page'].some(field => field in declaration)) {
    throw usageError(`Param "${name}": database, main, slugProperty and page belong to record params.`);
  }
  if ('default' in declaration) {
    if (declaration.required === true) throw usageError(`Param "${name}": a required param has no default.`);
    if (!viewParamValue(declaration, declaration.default)) throw usageError(`Param "${name}": its default must be a valid ${declaration.type} value.`);
  }
}

function checkPlaceholder(value, params, collection, where) {
  const match = typeof value === 'string' ? PLACEHOLDER.exec(value) : null;
  if (!match) return;
  const [, name, property] = match;
  if (name === 'record') {
    const records = Object.values(params).filter(declaration => declaration.type === 'record');
    if (records.length === 1 || (!records.length && collection)) return;
    throw usageError('Use {record} only in a view with exactly one record param (or a collection); otherwise name the param, such as {project}.');
  }
  if (!Object.hasOwn(params, name)) throw usageError(`${where}: "{${name}}" names no declared param.`);
  if (params[name].type === 'period') {
    if (!['start', 'end'].includes(property)) throw usageError(`${where}: compare {${name}.start} or {${name}.end} with a date.`);
    return;
  }
  if (property !== undefined && params[name].type !== 'record') throw usageError(`${where}: only record params have properties, such as {${name}}.`);
}

function walkFilter(node, visit, where, depth = 0, budget = { left: MAX_FILTER_CONDITIONS }) {
  budget.left -= 1;
  if (depth > MAX_FILTER_DEPTH || budget.left < 0) throw usageError(`${where}: the filter is too complex; use fewer conditions.`);
  if (depth === 0 && plain(node) && !Object.keys(node).length) return;
  if (!plain(node)) throw usageError(`${where}: a filter is an object.`);
  for (const group of ['and', 'or']) {
    if (!Object.hasOwn(node, group)) continue;
    const children = node[group];
    if (Object.keys(node).length !== 1 || !Array.isArray(children) || !children.length) throw usageError(`${where}: filter groups need at least one condition.`);
    children.forEach(child => walkFilter(child, visit, where, depth + 1, budget));
    return;
  }
  const field = node.field;
  if (Object.keys(node).some(key => !['field', 'op', 'value', 'when'].includes(key)) || !('field' in node) || !('op' in node)
    || !plain(field) || Object.keys(field).length !== 1 || !FIELD_KEYS.includes(Object.keys(field)[0])
    || typeof Object.values(field)[0] !== 'string' || !OPS.has(node.op)) {
    throw usageError(`${where}: each condition is { field: { property }, op, value } in the native filter language.`);
  }
  // A list over its length limit is left to visit(), which names the limit instead of calling the filter too complex.
  const fits = !Array.isArray(node.value) || node.value.length <= inLimit(field)[0];
  const extra = node.op === 'in' && fits ? inExpansion(field, node.value) : 0;
  budget.left -= extra;
  if (extra && (depth + 1 > MAX_FILTER_DEPTH || budget.left < 0)) {
    throw usageError(`${where}: the filter is too complex; use fewer conditions.`);
  }
  visit(node);
}

/**
 * The kind of a property of a database this release creates, resolved as the server does (property ID, else
 * current then previous name, never ambiguous); undefined when the CLI has no schema (a linked database).
 */
function createdPropertyKind(resource, field, where) {
  const schema = resource?.create?.schema;
  if (!plain(schema) || !plain(schema.properties) || !Array.isArray(schema.property_order) || schema.schema_version == null) return undefined;
  const properties = Object.entries(schema.properties).filter(([, prop]) => plain(prop));
  let keys;
  if ('property_id' in field) keys = properties.filter(([key]) => key === field.property_id).map(([key]) => key);
  else {
    const name = fold(field.property);
    keys = properties.filter(([key, prop]) => fold(prop.name ?? key) === name).map(([key]) => key);
    if (!keys.length) {
      keys = properties.filter(([, prop]) => Array.isArray(prop.previous_names) && prop.previous_names.some(old => fold(old) === name)).map(([key]) => key);
    }
  }
  if (keys.length !== 1) throw usageError(`${where}: "${Object.values(field)[0]}" is not a property of that database.`);
  const prop = schema.properties[keys[0]];
  const declared = String(prop.kind ?? prop.type ?? 'rich_text');
  const kind = Object.hasOwn(KIND_ALIASES, declared) ? KIND_ALIASES[declared] : declared;
  return kind === 'status' ? 'select' : kind;
}

/**
 * A record param's page rule: `{ where }` over the subset a page reads (record_key, id, content_type, file_type and
 * title columns; select, status and checkbox properties), with fixed values. The server re-checks properties against
 * the bound schema at verify and deploy and never sends the rule to the browser.
 */
function validatePage(name, page, resource) {
  const where = `params.${name}.page`;
  if (!plain(page) || Object.keys(page).join(',') !== 'where' || !plain(page.where) || !Object.keys(page.where).length) {
    throw usageError(`Param "${name}": declare page as { where } with at least one condition over its records.`);
  }
  walkFilter(page.where, condition => {
    const [[key, reference]] = Object.entries(condition.field);
    const kind = key === 'column' ? 'column' : createdPropertyKind(resource, condition.field, where);
    const ops = kind === 'column' ? (Object.hasOwn(PAGE_COLUMN_OPS, reference) ? PAGE_COLUMN_OPS[reference] : null)
      : kind === undefined ? PAGE_PROPERTY_OPS.select : Object.hasOwn(PAGE_PROPERTY_OPS, kind) ? PAGE_PROPERTY_OPS[kind] : null;
    if (!ops) {
      throw usageError(kind === 'column'
        ? `${where}: a page rule reads the columns ${Object.keys(PAGE_COLUMN_OPS).join(', ')}, and select, status or checkbox properties.`
        : `${where}: "${reference}" is not a select, status or checkbox property, so a page rule cannot read it.`);
    }
    if (!ops.includes(condition.op)) throw usageError(`${where}: ${condition.op} does not apply to "${reference}" in a page rule.`);
    if (EMPTY_OPS.has(condition.op)) {
      if ('value' in condition) throw usageError(`${where}: ${condition.op} takes no value.`);
      return;
    }
    if (!('value' in condition)) throw usageError(`${where}: ${condition.op} needs a value.`);
    const [cap, items] = inLimit(condition.field);
    if (condition.op === 'in' && (!Array.isArray(condition.value) || condition.value.length < 1 || condition.value.length > cap)) {
      throw usageError(`${where}: in takes a list of 1 to ${cap} ${items}.`);
    }
    for (const value of condition.op === 'in' ? condition.value : [condition.value]) {
      // Fixed values only: neither {param} nor {{param}} is ever bound in a page rule (the server refuses both).
      if (typeof value === 'string' && (PLACEHOLDER.test(value)
        || (value.startsWith('{{') && value.endsWith('}}') && PLACEHOLDER.test(value.slice(1, -1))))) {
        throw usageError(`${where}: a page rule compares with fixed values, not {param} placeholders.`);
      }
      const [valid, expected] = kind === 'checkbox' ? [typeof value === 'boolean', 'true or false']
        : kind === undefined ? [typeof value === 'boolean' || filterText(value), 'an option name, or true or false for a checkbox']
          : [filterText(value), kind === 'select' ? 'an option name or ID' : 'a text value'];
      if (!valid) throw usageError(`${where}: compare "${reference}" with ${expected}.`);
    }
  }, where);
}

/**
 * Optional sidebar collection filter (`collection.where`): a non-empty native filter over the collection's
 * database with fixed values only (no `{param}` placeholders and no `when` gates). The server re-checks
 * every field, operator and value against the bound schema at verify and publish.
 */
export function validateCollectionWhere(filter) {
  const where = 'collection.where';
  if (!plain(filter) || !Object.keys(filter).length) {
    throw usageError(`${where}: declare a non-empty native filter, or omit where.`);
  }
  walkFilter(filter, condition => {
    if ('when' in condition) {
      throw usageError(`${where}: sidebar collection filters do not use when or view params.`);
    }
    if (EMPTY_OPS.has(condition.op)) {
      if ('value' in condition) throw usageError(`${where}: ${condition.op} takes no value.`);
      return;
    }
    if (!('value' in condition) || condition.value === undefined) throw usageError(`${where}: ${condition.op} needs a value.`);
    if (condition.op === 'in') {
      const [cap, items] = inLimit(condition.field);
      if (!Array.isArray(condition.value) || condition.value.length < 1 || condition.value.length > cap) {
        throw usageError(`${where}: in takes a list of 1 to ${cap} ${items}.`);
      }
    }
    for (const value of condition.op === 'in' ? condition.value : [condition.value]) {
      if (value === undefined) throw usageError(`${where}: ${condition.op} needs defined values.`);
      if (!(filterText(value) || typeof value === 'boolean' || Number.isFinite(value))) {
        throw usageError(`${where}: use fixed values of type text, number or boolean.`);
      }
      if (typeof value === 'string' && (PLACEHOLDER.test(value)
        || (value.startsWith('{{') && value.endsWith('}}') && PLACEHOLDER.test(value.slice(1, -1))))) {
        throw usageError(`${where}: compare with fixed values, not {param} placeholders.`);
      }
    }
  }, where);
}

const SIDEBAR_GROUP_KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PHOSPHOR_ICON = /^phosphor:[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_SIDEBAR_GROUPS = 50;
const MAX_SIDEBAR_GROUP_VALUES = 100;
const MAX_SIDEBAR_GROUP_PARAMS = 10;

/**
 * Canonical manifest shape for `manifest.collection_sidebar`, kept outside `manifest.collection`
 * so record Site pins never change when sidebar presentation preferences change.
 */
export function collectionSidebarManifest(collection) {
  if (!plain(collection)) return undefined;
  const hasGroupBy = collection.groupBy !== undefined;
  const hasOpenChildSpace = collection.openChildSpace !== undefined;
  if (!hasGroupBy && !hasOpenChildSpace) return undefined;
  const out = {};
  if (hasGroupBy) {
    const raw = typeof collection.groupBy === 'string' ? { property: collection.groupBy } : collection.groupBy;
    const groupBy = { property: raw.property };
    if (raw.param !== undefined) groupBy.param = raw.param;
    if (raw.ungroupedLabel !== undefined) groupBy.ungrouped_label = raw.ungroupedLabel;
    if (raw.groups !== undefined) {
      groupBy.groups = raw.groups.map(group => ({
        key: group.key,
        ...(group.label !== undefined ? { label: group.label } : {}),
        ...(group.icon !== undefined ? { icon: group.icon } : {}),
        ...(group.values !== undefined ? { values: [...group.values] } : {}),
        ...(group.params !== undefined ? { params: { ...group.params } } : {}),
      }));
    }
    out.group_by = groupBy;
  }
  if (hasOpenChildSpace) out.open_child_space = collection.openChildSpace;
  return out;
}

/**
 * Validates `collection.groupBy` and `collection.openChildSpace` against the view's declared params
 * (and against a created database schema when present). Mirrors server/lib/space_view_manifest.py.
 */
export function validateCollectionSidebar(collection, { params = {}, resource = null } = {}) {
  if (!plain(collection)) return;
  if (collection.openChildSpace !== undefined && typeof collection.openChildSpace !== 'boolean') {
    throw usageError('collection.openChildSpace must be true or false.');
  }
  if (collection.groupBy === undefined) return;
  const where = 'collection.groupBy';
  let groupBy;
  if (typeof collection.groupBy === 'string') {
    if (!text(collection.groupBy, 200)) throw usageError(`${where}: name a select or status property of the collection database.`);
    groupBy = { property: collection.groupBy };
  } else {
    if (!plain(collection.groupBy)) {
      throw usageError(`${where}: pass a property name or { property, groups?, param?, ungroupedLabel? }.`);
    }
    const extra = Object.keys(collection.groupBy).filter(field => !['property', 'groups', 'param', 'ungroupedLabel'].includes(field));
    if (extra.length) {
      throw usageError(`${where}: unsupported fields ${extra.join(', ')}. Use property, groups, param and ungroupedLabel.`);
    }
    if (!text(collection.groupBy.property, 200)) {
      throw usageError(`${where}.property: name a select or status property of the collection database.`);
    }
    groupBy = collection.groupBy;
  }
  if (resource?.create?.schema) {
    const schema = resource.create.schema;
    const isId = plain(schema?.properties) && Object.hasOwn(schema.properties, groupBy.property);
    const kind = createdPropertyKind(resource, isId ? { property_id: groupBy.property } : { property: groupBy.property }, where);
    if (kind !== undefined && kind !== 'select') {
      throw usageError(`${where}: "${groupBy.property}" must be a select or status property.`);
    }
  }
  if (groupBy.ungroupedLabel !== undefined && !text(groupBy.ungroupedLabel, 100)) {
    throw usageError(`${where}.ungroupedLabel: use 1 to 100 characters.`);
  }
  const requiredWithoutDefault = Object.entries(params)
    .filter(([, decl]) => plain(decl) && decl.required === true && !('default' in decl))
    .map(([name]) => name);
  if (groupBy.param !== undefined) {
    if (typeof groupBy.param !== 'string' || !Object.hasOwn(params, groupBy.param)) {
      throw usageError(`${where}.param: "${groupBy.param}" must name a param declared in this view's params.`);
    }
    if (!['enum', 'text'].includes(params[groupBy.param]?.type)) {
      throw usageError(`${where}.param: "${groupBy.param}" must be an enum or text param.`);
    }
  }
  if (groupBy.groups === undefined) {
    if (groupBy.param !== undefined) {
      const missing = requiredWithoutDefault.filter(name => name !== groupBy.param).sort();
      if (missing.length) {
        throw usageError(`${where}.param: folder links must also supply required view param(s) without a default: ${missing.join(', ')}.`);
      }
    }
    return;
  }
  if (!Array.isArray(groupBy.groups) || !groupBy.groups.length || groupBy.groups.length > MAX_SIDEBAR_GROUPS) {
    throw usageError(`${where}.groups: list 1 to ${MAX_SIDEBAR_GROUPS} sidebar folder groups.`);
  }
  const seenKeys = new Set();
  for (const group of groupBy.groups) {
    if (!plain(group)) throw usageError(`${where}.groups: each group is { key, label?, icon?, values?, params? }.`);
    const extra = Object.keys(group).filter(field => !['key', 'label', 'icon', 'values', 'params'].includes(field));
    if (extra.length) {
      throw usageError(`${where}.groups: unsupported fields ${extra.join(', ')}. Use key, label, icon, values and params.`);
    }
    if (typeof group.key !== 'string' || !SIDEBAR_GROUP_KEY.test(group.key) || group.key === '__ungrouped__') {
      throw usageError(`${where}.groups: each group needs a lowercase key matching [a-z0-9][a-z0-9_-]{0,63}.`);
    }
    if (seenKeys.has(group.key)) throw usageError(`${where}.groups: duplicate group key "${group.key}".`);
    seenKeys.add(group.key);
    const label = `${where}.groups.${group.key}`;
    if (group.label !== undefined && !text(group.label, 100)) {
      throw usageError(`${label}.label: use 1 to 100 characters.`);
    }
    if (group.icon !== undefined && (typeof group.icon !== 'string' || !PHOSPHOR_ICON.test(group.icon))) {
      throw usageError(`${label}.icon: use a Phosphor icon such as "phosphor:folder".`);
    }
    if (group.values !== undefined) {
      if (!Array.isArray(group.values) || !group.values.length || group.values.length > MAX_SIDEBAR_GROUP_VALUES
        || group.values.some(value => !text(value, 200))
        || new Set(group.values.map(fold)).size !== group.values.length) {
        throw usageError(`${label}.values: list 1 to ${MAX_SIDEBAR_GROUP_VALUES} distinct option names or IDs.`);
      }
    }
    if (group.params !== undefined) {
      if (!plain(group.params) || !Object.keys(group.params).length || Object.keys(group.params).length > MAX_SIDEBAR_GROUP_PARAMS) {
        throw usageError(`${label}.params: map 1 to ${MAX_SIDEBAR_GROUP_PARAMS} declared view params to scalar values.`);
      }
      for (const [paramName, paramValue] of Object.entries(group.params)) {
        if (!Object.hasOwn(params, paramName)) {
          throw usageError(`${label}.params: "${paramName}" is not a declared param of this view.`);
        }
        if (!(typeof paramValue === 'string' || typeof paramValue === 'boolean' || (typeof paramValue === 'number' && Number.isFinite(paramValue)))
          || !viewParamValue(params[paramName], paramValue)) {
          throw usageError(`${label}.params.${paramName}: invalid value for param "${paramName}".`);
        }
      }
      const missing = requiredWithoutDefault.filter(name => !Object.hasOwn(group.params, name)).sort();
      if (missing.length) {
        throw usageError(`${label}.params: missing required view param(s) without a default: ${missing.join(', ')}.`);
      }
    } else if (groupBy.param !== undefined) {
      if (!viewParamValue(params[groupBy.param], group.key)) {
        throw usageError(`${label}: group key "${group.key}" is not a valid value for param "${groupBy.param}".`);
      }
      const missing = requiredWithoutDefault.filter(name => name !== groupBy.param).sort();
      if (missing.length) {
        throw usageError(`${label}: folder link is missing required view param(s) without a default: ${missing.join(', ')}.`);
      }
    }
  }
}

function validateShows(name, declaration, params, resources, collection) {
  const where = `shows.${name}`;
  if (!NAME.test(name)) throw usageError(`Shows names are camelCase words; "${name}" is not available.`);
  editorsOnlyFlag(declaration?.editorsOnly, where);
  if (plain(declaration) && 'editorsOnly' in declaration) {
    const { editorsOnly, ...rest } = declaration;
    declaration = rest;
  }
  if (plain(declaration) && 'about' in declaration) {
    const services = declaration.services ?? [];
    if (Object.keys(declaration).some(field => !['about', 'services'].includes(field)) || !text(declaration.about, 500)
      || !Array.isArray(services) || services.length > 20 || services.some(service => typeof service !== 'string' || !SERVICE.test(service))) {
      throw usageError(`${where}: describe what it shows as { about, services? }.`);
    }
    return;
  }
  if (!plain(declaration) || Object.keys(declaration).some(field => !['database', 'where', 'open'].includes(field)) || !('where' in declaration)) {
    throw usageError(`${where}: declare { database, where, open? } for Notis data or { about, services? } otherwise.`);
  }
  if (resources[declaration.database]?.kind !== 'database') {
    throw usageError(`${where}: "${declaration.database}" is not a database this Space declares and links.`);
  }
  if (declaration.open !== undefined && (params[declaration.open]?.type !== 'record' || params[declaration.open].database !== declaration.database)) {
    throw usageError(`${where}: open names a record param over the same database.`);
  }
  walkFilter(declaration.where, condition => {
    if ('when' in condition && (typeof condition.when !== 'string' || params[condition.when]?.type !== 'boolean')) {
      throw usageError(`${where}: when names a declared boolean param.`);
    }
    if (!('value' in condition)) return;
    if (condition.op === 'in') {
      // A property `in` (select or status) always lists 1 to 100 values; a column `in` given as a list lists 1 to
      // 500 (a scalar there stays as before). Each value is fixed or one placeholder.
      const [cap, items] = inLimit(condition.field);
      const listed = condition.value;
      if ((Array.isArray(listed) || !('column' in condition.field)) && (!Array.isArray(listed) || listed.length < 1 || listed.length > cap)) {
        throw usageError(`${where}: in takes a list of 1 to ${cap} ${items}.`);
      }
    }
    const values = condition.op === 'in' && Array.isArray(condition.value) ? condition.value : [condition.value];
    values.forEach(value => checkPlaceholder(value, params, collection, where));
  }, where);
}

/**
 * Validates V4 declarations independently of the optional version marker, then returns
 * their manifest form without inventing a version or page fields for containers.
 */
export function viewManifestFields(definition, { entry, resources }) {
  const container = !entry;
  const version = definition.specVersion;
  if (version !== undefined && version !== VIEW_SPEC_VERSION) throw usageError(`specVersion is ${VIEW_SPEC_VERSION} for sources that declare the view manifest.`);
  if (container && PAGE_ONLY.some(field => definition[field] !== undefined)) {
    throw usageError('A container has no page: params, shows, memory, chrome and markdown belong to its views.');
  }
  if (!container || version === VIEW_SPEC_VERSION) {
    const missing = ['path', 'description'].filter(field => !definition[field]);
    if (!container && definition.memory === undefined) missing.push('memory');
    if (missing.length) throw usageError(`This view needs ${missing.join(', ')} (specVersion 2).`);
    if (!text(definition.description, 300)) throw usageError('Describe this view in one line (up to 300 characters).');
  }
  if (definition.path !== undefined) validateViewPath(definition.path);
  if (definition.questions !== undefined && (!Array.isArray(definition.questions) || !definition.questions.length
    || definition.questions.length > 30 || definition.questions.some(value => !text(value, 300))
    || new Set(definition.questions).size !== definition.questions.length)) {
    throw usageError('List up to 30 distinct questions this view answers (300 characters each).');
  }
  const params = definition.params ?? {};
  if (definition.params !== undefined) {
    if (!plain(params) || Object.keys(params).length > 50) throw usageError('Declare params as { name: { type, description, ... } }.');
    const mains = new Map();
    let page = null;
    for (const [name, declaration] of Object.entries(params)) {
      validateParam(name, declaration, resources);
      if ('page' in declaration) {
        if (page) throw usageError(`Params "${page}" and "${name}" both declare page; at most one param of a view opens records as pages.`);
        page = name;
      }
      if (declaration.type !== 'record' || declaration.main !== true) continue;
      if (mains.has(declaration.database)) {
        throw usageError(`Params "${mains.get(declaration.database)}" and "${name}" both claim main for database "${declaration.database}"; a database has one main view.`);
      }
      mains.set(declaration.database, name);
    }
  }
  if (definition.shows !== undefined) {
    if (!plain(definition.shows) || Object.keys(definition.shows).length > 50) {
      throw usageError('Declare shows as { name: { database, where, open? } } or { name: { about, services? } }.');
    }
    for (const [name, declaration] of Object.entries(definition.shows)) validateShows(name, declaration, params, resources, definition.collection);
  }
  if (definition.memory !== undefined) validateMemory(definition.memory);
  if (definition.chrome !== undefined && !['portal', 'hidden'].includes(definition.chrome)) throw usageError("chrome is 'portal' (default) or 'hidden'.");
  if (definition.markdown !== undefined && (typeof definition.markdown !== 'string' || !definition.markdown)) {
    throw usageError('markdown names a source module whose default export renders this view as Markdown.');
  }
  return {
    ...(version !== undefined ? { spec_version: version } : {}),
    ...(definition.path !== undefined ? { path: definition.path } : {}),
    ...(definition.questions !== undefined ? { questions: definition.questions } : {}),
    // Editor-only markers leave the copied items; the manifest's editors_only key carries them (space-audience.js).
    ...(definition.params !== undefined ? { params: manifestDeclarations(params) } : {}),
    ...(definition.shows !== undefined ? { shows: manifestDeclarations(definition.shows) } : {}),
    ...(definition.memory !== undefined ? { memory: definition.memory } : {}),
    ...(definition.chrome !== undefined ? { chrome: definition.chrome } : {}),
    ...(definition.markdown !== undefined ? { markdown: { export_name: 'SpaceMarkdown' } } : {}),
  };
}
