'use client';

/**
 * Shared portable SpacePlayer (Embed Spaces, Slice 1).
 *
 * Mounts any compiled Space bundle (generated thread embed, live existing Space,
 * or future MCP Apps host) inside an isolated Shadow DOM with `@notis/sdk/ui`
 * toolkit styles, theme sync, native auto-height, and React ErrorBoundary.
 *
 * When no explicit `runtime` is supplied, mounts with `createSandboxedEmbedRuntime`:
 * zero databases, zero connectors, zero actions — enforcing the shell-less
 * thread-embed sandbox until promoted to a Space.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ErrorInfo, type ReactNode } from 'react';
import { importRewrittenBundleSource, resolveBundleRouteExport, rewriteBundleImports } from './bundleModule';
import { SdkPresentation } from './presentation';
import type { NotisRuntime } from './runtime';
import { SpaceActionError } from './space';
import { adoptToolkitStyles, toolkitCascadeFor } from './ui/styles';

export type SpacePlayerTheme = {
  mode: 'light' | 'dark';
  style: CSSProperties;
};

export type SpacePlayerBundleLoader = (
  bundleJs: string,
) => Promise<Record<string, React.ComponentType>>;

export interface SandboxedEmbedRuntimeOptions {
  id: string;
  title?: string;
  locale?: 'en' | 'fr';
}

const SANDBOX_REFUSAL_MESSAGE =
  'This thread embed runs without database or connector access. Save it as a Space to add persistence or connectors.';

/**
 * Zero-capability NotisRuntime for unpromoted generative thread embeds.
 * No databases, no actions, no functions, no connectors, no cloud computer.
 */
export function createSandboxedEmbedRuntime(options: SandboxedEmbedRuntimeOptions): NotisRuntime {
  const id = options.id || 'thread-embed';
  const title = options.title || 'Embedded view';
  const refuse = (requestId: string): Promise<never> =>
    Promise.reject(new SpaceActionError(SANDBOX_REFUSAL_MESSAGE, requestId, undefined, 'refused', undefined, 'embed_sandbox_read_only'));

  return {
    space: {
      id,
      revision: 0,
      cacheScope: `embed:${id}`,
      audience: 'public',
      actions: {},
      bindings: {},
    },
    app: { id, name: title },
    route: { slug: 'embed', path: '/', name: title, default: true },
    databases: [],
    context: {
      locale: options.locale ?? 'en',
      selection: null,
      params: {},
    },
    callAction: (_actionId) => refuse('embed-action'),
    callFunction: (_name) => refuse('embed-function'),
    listTools: async () => [],
    callTool: (_name) => refuse('embed-tool'),
    request: (_path) => refuse('embed-request'),
  };
}

const LIVE_ROOT_PROPERTY = /^--notis-(?:viewport-|keyboard-|notice-|phone-|bulk-actions-|safe-area-bottom$|chat-launcher-phone-bottom$)/;

function readDocumentTheme(ownerDocument?: Document | null): SpacePlayerTheme {
  if (!ownerDocument?.documentElement) {
    return { mode: 'light', style: {} };
  }
  const root = ownerDocument.documentElement;
  const view = ownerDocument.defaultView;
  const isDark = root.classList.contains('dark') || root.getAttribute('data-notis-theme') === 'dark';
  const style: CSSProperties & Record<`--${string}`, string> = {
    colorScheme: isDark ? 'dark' : 'light',
  };
  if (view?.getComputedStyle) {
    const computed = view.getComputedStyle(root);
    for (let index = 0; index < computed.length; index += 1) {
      const name = computed.item(index);
      if (!name.startsWith('--') || LIVE_ROOT_PROPERTY.test(name)) continue;
      const value = computed.getPropertyValue(name).trim();
      if (value) style[name as `--${string}`] = value;
    }
  }
  return { mode: isDark ? 'dark' : 'light', style };
}

function getStyleSheetCtor(root: ShadowRoot): (typeof CSSStyleSheet) | null {
  try {
    const Ctor = root.ownerDocument?.defaultView?.CSSStyleSheet ?? (typeof CSSStyleSheet === 'function' ? CSSStyleSheet : null);
    if (typeof Ctor !== 'function') return null;
    const probe = new Ctor();
    if (typeof probe.replaceSync !== 'function') return null;
    if (!Array.isArray((root as ShadowRoot & { adoptedStyleSheets?: unknown }).adoptedStyleSheets)) return null;
    return Ctor;
  } catch {
    return null;
  }
}

const defaultBundleLoader: SpacePlayerBundleLoader = async (bundleJs: string) =>
  importRewrittenBundleSource(rewriteBundleImports(bundleJs));

export interface SpacePlayerProps {
  /** Stable identifier for the embed (used for runtime identity & ErrorBoundary resetKey). */
  embedId: string;
  /** Human-readable title for accessibility and fallback metadata. */
  title?: string;
  /** Compiled ESM JS bundle from the Option A server compiler (or a Space release). */
  bundleJs?: string | null;
  /** Compiled CSS stylesheet (e.g., Tailwind v4 output from Option A compiler). */
  bundleCss?: string | null;
  /** Optional direct React component (bypasses dynamic module loading). */
  component?: React.ComponentType | null;
  /** Export name candidates when resolving the component from a loaded module. */
  exportCandidates?: string[];
  /** Optional explicit runtime. Omit for the zero-capability thread-embed sandbox. */
  runtime?: NotisRuntime | null;
  /** Optional explicit theme snapshot. Omit to sync automatically with documentElement. */
  theme?: SpacePlayerTheme;
  /** Optional locale when creating the default sandboxed runtime. */
  locale?: 'en' | 'fr';
  /** Optional direct toolkit CSS fallback when the host has not called registerToolkitStyles(). */
  toolkitCss?: string | null;
  /** Whether keyboard shortcuts inside this player are active. Defaults to true. */
  active?: boolean;
  /** Optional max height for constrained surfaces (undefined = native auto-height). */
  maxHeight?: number | string;
  className?: string;
  style?: CSSProperties;
  /** Custom bundle loader (primarily for tests or custom host environments). */
  loadBundle?: SpacePlayerBundleLoader;
  /** Rendered while an async bundle is loading. */
  loadingFallback?: ReactNode;
  /** Rendered when module loading or component rendering fails. */
  errorFallback?: (error: Error) => ReactNode;
  onError?: (error: Error, info?: ErrorInfo) => void;
  onCommit?: (hasContent: boolean) => void;
  onResize?: (size: { width: number; height: number }) => void;
}

const DEFAULT_EXPORT_CANDIDATES = ['default', 'View', 'Page', 'App'];

function DefaultErrorFallback({ error }: { error: Error }) {
  return (
    <div
      role="alert"
      data-notis-embed-error=""
      style={{
        padding: '12px 14px',
        borderRadius: '10px',
        border: '1px solid hsl(var(--border, 0 0% 88%))',
        fontSize: '13px',
        lineHeight: 1.45,
        color: 'hsl(var(--muted-foreground, 0 0% 45%))',
      }}
    >
      <strong style={{ color: 'hsl(var(--foreground, 0 0% 10%))', fontWeight: 600 }}>
        Embedded view failed to render
      </strong>
      {error.message ? <div style={{ marginTop: 4 }}>{error.message}</div> : null}
    </div>
  );
}

export function SpacePlayer({
  embedId,
  title,
  bundleJs = null,
  bundleCss = null,
  component: directComponent = null,
  exportCandidates = DEFAULT_EXPORT_CANDIDATES,
  runtime: providedRuntime = null,
  theme: providedTheme,
  locale = 'en',
  toolkitCss = null,
  active = true,
  maxHeight,
  className,
  style,
  loadBundle = defaultBundleLoader,
  loadingFallback = null,
  errorFallback,
  onError,
  onCommit,
  onResize,
}: SpacePlayerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const shadowRootRef = useRef<ShadowRoot | null>(null);
  const bundleSheetRef = useRef<CSSStyleSheet | null>(null);
  const toolkitFallbackSheetRef = useRef<CSSStyleSheet | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;
  const loadBundleRef = useRef(loadBundle);
  loadBundleRef.current = loadBundle;
  const exportCandidatesRef = useRef(exportCandidates);
  exportCandidatesRef.current = exportCandidates;
  const exportCandidatesKey = exportCandidates.join('\0');
  const resetSeqRef = useRef<{ seq: number; embedId: string; bundleJs: string | null; directComponent: React.ComponentType | null }>({
    seq: 0,
    embedId,
    bundleJs,
    directComponent,
  });
  if (
    resetSeqRef.current.embedId !== embedId
    || resetSeqRef.current.bundleJs !== bundleJs
    || resetSeqRef.current.directComponent !== directComponent
  ) {
    resetSeqRef.current = {
      seq: resetSeqRef.current.seq + 1,
      embedId,
      bundleJs,
      directComponent,
    };
  }
  const [mountEl, setMountEl] = useState<HTMLElement | null>(null);
  const [loadedState, setLoadedState] = useState<{
    source: string | null;
    component: React.ComponentType | null;
    error: Error | null;
  }>({ source: null, component: null, error: null });

  const [autoTheme, setAutoTheme] = useState<SpacePlayerTheme>(() =>
    providedTheme ?? (typeof document !== 'undefined' ? readDocumentTheme(document) : { mode: 'light', style: {} }),
  );

  // Sync theme with documentElement when no explicit theme prop is supplied.
  useEffect(() => {
    if (providedTheme) return;
    const doc = hostRef.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    if (!doc?.documentElement) return;
    const sync = () => setAutoTheme(readDocumentTheme(doc));
    sync();
    const Observer = doc.defaultView?.MutationObserver;
    if (!Observer) return;
    const observer = new Observer(sync);
    observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-notis-theme'] });
    return () => observer.disconnect();
  }, [providedTheme]);

  const effectiveTheme = providedTheme ?? autoTheme;

  const effectiveRuntime = useMemo<NotisRuntime>(
    () => providedRuntime ?? createSandboxedEmbedRuntime({ id: embedId, title, locale }),
    [providedRuntime, embedId, title, locale],
  );

  // Create ShadowRoot and inner mount container once per host element.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    shadowRootRef.current = root;
    let container = root.querySelector<HTMLDivElement>('[data-notis-embed-mount]');
    if (!container) {
      container = host.ownerDocument.createElement('div');
      container.setAttribute('data-notis-embed-mount', '');
      container.style.display = 'block';
      container.style.width = '100%';
      root.appendChild(container);
    }
    setMountEl(container);
  }, []);

  // Synchronize compiled bundle CSS and @notis/sdk/ui toolkit CSS into the ShadowRoot.
  useLayoutEffect(() => {
    const root = shadowRootRef.current;
    if (!root || !mountEl) return;
    const cascade = toolkitCascadeFor(bundleCss);
    const SheetCtor = getStyleSheetCtor(root);

    // Clear previous fallback <style> tags managed by SpacePlayer.
    root.querySelectorAll('style[data-notis-embed-css]').forEach((el) => el.remove());
    root.querySelectorAll('style[data-notis-embed-toolkit-fallback]').forEach((el) => el.remove());

    if (SheetCtor) {
      const previousBundle = bundleSheetRef.current;
      const previousFallback = toolkitFallbackSheetRef.current;
      const others = root.adoptedStyleSheets.filter(
        (sheet) => sheet !== previousBundle && sheet !== previousFallback,
      );
      if (bundleCss) {
        const sheet = new SheetCtor();
        sheet.replaceSync(bundleCss);
        bundleSheetRef.current = sheet;
        root.adoptedStyleSheets = [sheet, ...others];
      } else {
        bundleSheetRef.current = null;
        root.adoptedStyleSheets = others;
      }
      toolkitFallbackSheetRef.current = null;
    } else if (bundleCss) {
      const styleEl = root.ownerDocument.createElement('style');
      styleEl.setAttribute('data-notis-embed-css', '');
      styleEl.textContent = bundleCss;
      root.insertBefore(styleEl, mountEl);
    }

    const adopted = adoptToolkitStyles(root, { cascade });
    if (!adopted && toolkitCss) {
      const fallbackText = cascade === 'layered'
        ? `@layer properties, theme, base, components, utilities;\n@layer components.notis-sdk, components.notis-toolkit;\n@layer components.notis-toolkit {\n${toolkitCss}\n}\n`
        : toolkitCss;
      if (SheetCtor) {
        const fallbackSheet = new SheetCtor();
        fallbackSheet.replaceSync(fallbackText);
        toolkitFallbackSheetRef.current = fallbackSheet;
        // Append after bundleSheet so unlayered preflight cannot override toolkit rules.
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, fallbackSheet];
      } else {
        const fallbackStyle = root.ownerDocument.createElement('style');
        fallbackStyle.setAttribute('data-notis-embed-toolkit-fallback', '');
        fallbackStyle.textContent = fallbackText;
        root.insertBefore(fallbackStyle, mountEl);
      }
    }
  }, [bundleCss, toolkitCss, mountEl]);

  // Observe natural content height for hosts that want size notifications.
  useEffect(() => {
    if (!mountEl) return;
    const Observer = mountEl.ownerDocument.defaultView?.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) onResizeRef.current?.({ width: rect.width, height: rect.height });
    });
    observer.observe(mountEl);
    return () => observer.disconnect();
  }, [mountEl]);

  // Dynamically load compiled bundleJs when no direct component is provided.
  useEffect(() => {
    if (directComponent || !bundleJs) {
      setLoadedState({ source: null, component: null, error: null });
      return;
    }
    let cancelled = false;
    setLoadedState({ source: bundleJs, component: null, error: null });
    void loadBundleRef.current(bundleJs)
      .then((moduleExports) => {
        if (cancelled) return;
        const resolved = resolveBundleRouteExport(moduleExports, exportCandidatesRef.current, false);
        if (!resolved || typeof resolved.component !== 'function') {
          throw new Error('Embedded view bundle did not export a React component.');
        }
        setLoadedState({ source: bundleJs, component: resolved.component, error: null });
      })
      .catch((rawError: unknown) => {
        if (cancelled) return;
        const err = rawError instanceof Error ? rawError : new Error(String(rawError));
        setLoadedState({ source: bundleJs, component: null, error: err });
        onErrorRef.current?.(err);
      });
    return () => {
      cancelled = true;
    };
  }, [directComponent, bundleJs, exportCandidatesKey]);

  const activeComponent = directComponent ?? (loadedState.source === bundleJs ? loadedState.component : null);
  const loadError = directComponent ? null : (loadedState.source === bundleJs ? loadedState.error : null);
  const isLoading = !directComponent && Boolean(bundleJs) && !activeComponent && !loadError;

  const resetKey = `${embedId}:${resetSeqRef.current.seq}`;

  const handleBoundaryError = useCallback(
    (error: Error, info: ErrorInfo) => {
      onErrorRef.current?.(error, info);
    },
    [],
  );

  const renderFallback = useCallback(
    (error: Error) => (errorFallback ? errorFallback(error) : <DefaultErrorFallback error={error} />),
    [errorFallback],
  );

  const hostStyle = useMemo<CSSProperties>(
    () => ({
      display: 'block',
      width: '100%',
      contain: 'layout style',
      ...(maxHeight !== undefined ? { maxHeight, overflowY: 'auto' } : {}),
      ...style,
    }),
    [maxHeight, style],
  );

  return (
    <div
      data-notis-space-player=""
      data-notis-embed-id={embedId}
      aria-label={title || undefined}
      className={className}
      style={hostStyle}
    >
      {loadError ? renderFallback(loadError) : null}
      {isLoading ? loadingFallback : null}
      <div
        ref={hostRef}
        data-notis-space-player-host=""
        style={{ display: loadError ? 'none' : 'block', width: '100%' }}
      />
      {!loadError && activeComponent ? (
        <SdkPresentation
          mount={mountEl}
          runtime={effectiveRuntime}
          component={activeComponent}
          theme={effectiveTheme}
          resetKey={resetKey}
          active={active}
          fallback={renderFallback}
          onError={handleBoundaryError}
          onCommit={onCommit}
        />
      ) : null}
    </div>
  );
}
