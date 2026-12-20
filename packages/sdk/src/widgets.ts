/**
 * Space iOS widgets: declarative native WidgetKit widgets a Space declares in `defineSpace({ widgets })`
 * and runs inside Apple's JavaScriptCore on iPhone & iPad (and previews in Notis Portal).
 *
 * A widget entry module exports a default pure function `(ctx: SpaceWidgetContext) => SpaceWidgetRenderOutput`.
 * It has no DOM, no network, and no Node builtins: it receives live `data` fetched by Notis according to its
 * `uses` declaration plus persisted interactive `state`, and returns a declarative SwiftUI node tree rendered
 * natively by WidgetKit across all 7 iOS widget families.
 */
import type { SpaceViewerReadFamily } from './space';

export const SPACE_WIDGET_FAMILIES = [
  'systemSmall',
  'systemMedium',
  'systemLarge',
  'systemExtraLarge',
  'accessoryCircular',
  'accessoryRectangular',
  'accessoryInline',
] as const;

export type SpaceWidgetFamily = (typeof SPACE_WIDGET_FAMILIES)[number];

export type SpaceWidgetText = string | { en: string; fr?: string };

export interface SpaceWidgetUses {
  /** Viewer-read families this widget receives in `ctx.data` (must be declared on the Space's `viewerReads`). */
  viewerReads?: SpaceViewerReadFamily[];
  /** Space functions this widget may invoke from interactive buttons or as `dataFunction`. */
  functions?: string[];
}

export interface SpaceWidgetDeclaration {
  /** Display name in the iOS Widget Gallery and widget picker. */
  name: SpaceWidgetText;
  /** Short description in the iOS Widget Gallery. */
  description: SpaceWidgetText;
  /** Supported iOS & iPadOS WidgetKit families. */
  families: SpaceWidgetFamily[];
  /** Timeline refresh cadence in minutes (15..1440; default 15). */
  refreshIntervalMinutes?: number;
  /** Default deep link opened when tapping the widget (`notis://...`). */
  url?: string;
  /** Capabilities this widget reads or invokes. */
  uses?: SpaceWidgetUses;
  /** Optional `read` Space function returning `ctx.data.functionData`. */
  dataFunction?: string;
  /** Source-relative TS/JS entry module whose default export renders the widget tree. */
  entry: string;
}

export type SpaceWidgetAlignment = 'leading' | 'center' | 'trailing' | 'top' | 'bottom';
export type SpaceWidgetColorToken =
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'muted'
  | 'accent'
  | 'ok'
  | 'soon'
  | 'out'
  | 'inverse'
  | `#${string}`;

export type SpaceWidgetBackgroundToken =
  | 'surface'
  | 'clear'
  | 'card'
  | 'emphasized'
  | `#${string}`;

export type SpaceWidgetFontStyle =
  | 'largeTitle'
  | 'title'
  | 'title2'
  | 'title3'
  | 'headline'
  | 'subheadline'
  | 'body'
  | 'callout'
  | 'footnote'
  | 'caption'
  | 'caption2';

export type SpaceWidgetFontWeight = 'regular' | 'medium' | 'semibold' | 'bold';

export type SpaceWidgetAction =
  | { kind: 'setState'; patch: Record<string, string | number | boolean | null> }
  | { kind: 'toggleState'; key: string; values: string[] }
  | { kind: 'refresh' }
  | { kind: 'function'; name: string; input?: Record<string, unknown> }
  | { kind: 'openURL'; url: string };

export interface SpaceWidgetNodeBase {
  padding?: number;
  paddingHorizontal?: number;
  paddingVertical?: number;
  width?: number;
  height?: number;
  maxWidth?: number | 'infinity';
  maxHeight?: number | 'infinity';
  cornerRadius?: number;
  background?: SpaceWidgetBackgroundToken;
  borderColor?: SpaceWidgetColorToken;
  borderWidth?: number;
  opacity?: number;
  accessibilityLabel?: string;
}

export interface SpaceWidgetStackNode extends SpaceWidgetNodeBase {
  type: 'vstack' | 'hstack' | 'zstack';
  alignment?: SpaceWidgetAlignment;
  spacing?: number;
  children: SpaceWidgetNode[];
}

export interface SpaceWidgetGridNode extends SpaceWidgetNodeBase {
  type: 'grid';
  horizontalSpacing?: number;
  verticalSpacing?: number;
  children: SpaceWidgetGridRowNode[];
}

export interface SpaceWidgetGridRowNode extends SpaceWidgetNodeBase {
  type: 'gridRow';
  children: SpaceWidgetNode[];
}

export interface SpaceWidgetCardNode extends SpaceWidgetNodeBase {
  type: 'card';
  emphasized?: boolean;
  spacing?: number;
  alignment?: SpaceWidgetAlignment;
  children: SpaceWidgetNode[];
}

export interface SpaceWidgetTextNode extends SpaceWidgetNodeBase {
  type: 'text';
  text: string;
  font?: SpaceWidgetFontStyle;
  fontSize?: number;
  weight?: SpaceWidgetFontWeight;
  color?: SpaceWidgetColorToken;
  monospaced?: boolean;
  monospacedDigit?: boolean;
  lineLimit?: number;
  minScale?: number;
  multilineAlignment?: 'leading' | 'center' | 'trailing';
  tracking?: number;
}

export interface SpaceWidgetIconNode extends SpaceWidgetNodeBase {
  type: 'icon';
  systemName: string;
  fontSize?: number;
  weight?: SpaceWidgetFontWeight;
  color?: SpaceWidgetColorToken;
}

export interface SpaceWidgetBarNode extends SpaceWidgetNodeBase {
  type: 'bar';
  /** Percentage remaining/filled 0..100, or null when no reading is available. */
  value: number | null;
  orientation?: 'horizontal' | 'vertical';
  thickness?: number;
  length?: number;
  fillColor?: SpaceWidgetColorToken;
  trackColor?: SpaceWidgetColorToken;
  stale?: boolean;
}

export interface SpaceWidgetRingNode extends SpaceWidgetNodeBase {
  type: 'ring';
  /** Percentage remaining/filled 0..100, or null when no reading is available. */
  value: number | null;
  diameter?: number;
  lineWidth?: number;
  fillColor?: SpaceWidgetColorToken;
  trackColor?: SpaceWidgetColorToken;
  label?: string;
  sublabel?: string;
  stale?: boolean;
}

export interface SpaceWidgetBadgeNode extends SpaceWidgetNodeBase {
  type: 'badge';
  text: string;
  color?: SpaceWidgetColorToken;
  background?: SpaceWidgetBackgroundToken;
  fontSize?: number;
}

export interface SpaceWidgetSpacerNode extends SpaceWidgetNodeBase {
  type: 'spacer';
  minLength?: number;
}

export interface SpaceWidgetDividerNode extends SpaceWidgetNodeBase {
  type: 'divider';
  color?: SpaceWidgetColorToken;
}

export interface SpaceWidgetTimerNode extends SpaceWidgetNodeBase {
  type: 'timer';
  /** ISO-8601 target timestamp for native SwiftUI live relative/offset countdown. */
  targetDate: string;
  style?: 'relative' | 'offset' | 'timer';
  font?: SpaceWidgetFontStyle;
  fontSize?: number;
  weight?: SpaceWidgetFontWeight;
  color?: SpaceWidgetColorToken;
}

export interface SpaceWidgetButtonNode extends SpaceWidgetNodeBase {
  type: 'button';
  action: SpaceWidgetAction;
  children: SpaceWidgetNode[];
}

export interface SpaceWidgetLinkNode extends SpaceWidgetNodeBase {
  type: 'link';
  url: string;
  children: SpaceWidgetNode[];
}

export type SpaceWidgetNode =
  | SpaceWidgetStackNode
  | SpaceWidgetGridNode
  | SpaceWidgetGridRowNode
  | SpaceWidgetCardNode
  | SpaceWidgetTextNode
  | SpaceWidgetIconNode
  | SpaceWidgetBarNode
  | SpaceWidgetRingNode
  | SpaceWidgetBadgeNode
  | SpaceWidgetSpacerNode
  | SpaceWidgetDividerNode
  | SpaceWidgetTimerNode
  | SpaceWidgetButtonNode
  | SpaceWidgetLinkNode;

export interface SpaceWidgetRenderOutput {
  root: SpaceWidgetNode;
  background?: SpaceWidgetBackgroundToken;
  url?: string;
  refreshAfterMinutes?: number;
}

export type SpaceWidgetRenderingMode = 'fullColor' | 'accented' | 'vibrant';

export interface SpaceWidgetContext<TData = Record<string, unknown>, TState = Record<string, unknown>> {
  family: SpaceWidgetFamily;
  data: TData;
  state: TState;
  locale: 'en' | 'fr';
  colorScheme: 'light' | 'dark';
  /** WidgetKit rendering mode: 'fullColor' (Light/Dark), 'accented' (Tinted Home Screen), or 'vibrant' (Lock Screen). */
  renderingMode?: SpaceWidgetRenderingMode;
  /** Current epoch milliseconds. */
  now: number;
  /** True when the user is signed in and authorized data is loaded. */
  signedIn: boolean;
}

export type SpaceWidgetHandler<TData = Record<string, unknown>, TState = Record<string, unknown>> = (
  ctx: SpaceWidgetContext<TData, TState>,
) => SpaceWidgetRenderOutput;

// Zero-dependency ergonomic builders usable inside JavaScriptCore widget bundles and browsers.
export const vstack = (
  props: Omit<SpaceWidgetStackNode, 'type' | 'children'>,
  children: SpaceWidgetNode[],
): SpaceWidgetStackNode => ({ type: 'vstack', ...props, children });

export const hstack = (
  props: Omit<SpaceWidgetStackNode, 'type' | 'children'>,
  children: SpaceWidgetNode[],
): SpaceWidgetStackNode => ({ type: 'hstack', ...props, children });

export const zstack = (
  props: Omit<SpaceWidgetStackNode, 'type' | 'children'>,
  children: SpaceWidgetNode[],
): SpaceWidgetStackNode => ({ type: 'zstack', ...props, children });

export const grid = (
  props: Omit<SpaceWidgetGridNode, 'type' | 'children'>,
  children: SpaceWidgetGridRowNode[],
): SpaceWidgetGridNode => ({ type: 'grid', ...props, children });

export const gridRow = (
  children: SpaceWidgetNode[],
  props: Omit<SpaceWidgetGridRowNode, 'type' | 'children'> = {},
): SpaceWidgetGridRowNode => ({ type: 'gridRow', ...props, children });

export const card = (
  props: Omit<SpaceWidgetCardNode, 'type' | 'children'>,
  children: SpaceWidgetNode[],
): SpaceWidgetCardNode => ({ type: 'card', ...props, children });

export const text = (
  content: string,
  props: Omit<SpaceWidgetTextNode, 'type' | 'text'> = {},
): SpaceWidgetTextNode => ({ type: 'text', text: content, ...props });

export const icon = (
  systemName: string,
  props: Omit<SpaceWidgetIconNode, 'type' | 'systemName'> = {},
): SpaceWidgetIconNode => ({ type: 'icon', systemName, ...props });

export const bar = (
  value: number | null,
  props: Omit<SpaceWidgetBarNode, 'type' | 'value'> = {},
): SpaceWidgetBarNode => ({ type: 'bar', value, ...props });

export const ring = (
  value: number | null,
  props: Omit<SpaceWidgetRingNode, 'type' | 'value'> = {},
): SpaceWidgetRingNode => ({ type: 'ring', value, ...props });

export const badge = (
  content: string,
  props: Omit<SpaceWidgetBadgeNode, 'type' | 'text'> = {},
): SpaceWidgetBadgeNode => ({ type: 'badge', text: content, ...props });

export const spacer = (minLength?: number): SpaceWidgetSpacerNode =>
  minLength === undefined ? { type: 'spacer' } : { type: 'spacer', minLength };

export const divider = (color?: SpaceWidgetColorToken): SpaceWidgetDividerNode =>
  color === undefined ? { type: 'divider' } : { type: 'divider', color };

export const timer = (
  targetDate: string,
  props: Omit<SpaceWidgetTimerNode, 'type' | 'targetDate'> = {},
): SpaceWidgetTimerNode => ({ type: 'timer', targetDate, ...props });

export const button = (
  action: SpaceWidgetAction,
  children: SpaceWidgetNode[],
  props: Omit<SpaceWidgetButtonNode, 'type' | 'action' | 'children'> = {},
): SpaceWidgetButtonNode => ({ type: 'button', action, ...props, children });

export const link = (
  url: string,
  children: SpaceWidgetNode[],
  props: Omit<SpaceWidgetLinkNode, 'type' | 'url' | 'children'> = {},
): SpaceWidgetLinkNode => ({ type: 'link', url, ...props, children });
