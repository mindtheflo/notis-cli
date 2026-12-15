'use client';

import React, { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ErrorInfo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { NotisProvider } from './provider';
import { citeSpaceSelection, copySpaceSelection } from './components/NotisSelectionBoundary';
import { CiteSelectionBar } from './components/SelectionActionBar';
import { SpaceTextComments, canCommentOnPage, commentOnSelection } from './components/SpaceTextComments';
import { CommentPageRootProvider } from './ui/comments/pageRoot';
import { SELECTION_BAR_COMMENTS_ATTR } from './ui/comments/passageModel';
import type { NotisRuntime } from './runtime';
import { ShortcutScope } from './ui/engine/KeyboardEngine';

type BoundaryProps = {
  children: ReactNode;
  resetKey: string;
  fallback: (error: Error) => ReactNode;
  onError: (error: Error, info: ErrorInfo) => void;
};

/** A navigation can recover a crashed view without remounting healthy drafts. */
export class PresentationErrorBoundary extends React.Component<BoundaryProps, { error: Error | null; resetKey: string }> {
  constructor(props: BoundaryProps) { super(props); this.state = { error: null, resetKey: props.resetKey }; }
  static getDerivedStateFromError(error: Error) { return { error }; }
  static getDerivedStateFromProps(props: BoundaryProps, state: { resetKey: string }) {
    return props.resetKey !== state.resetKey ? { error: null, resetKey: props.resetKey } : null;
  }
  componentDidCatch(error: Error, info: ErrorInfo) { this.props.onError(error, info); }
  render() { return this.state.error ? this.props.fallback(this.state.error) : this.props.children; }
}

/**
 * Live phone viewport/keyboard CSS custom properties written to documentElement.style continuously
 * (matches portal/src/components/apps/AppViewRenderer.tsx LIVE_ROOT_PROPERTY).
 */
const LIVE_ROOT_STYLE_PROPERTY = /^--notis-(?:viewport-|keyboard-|notice-|phone-|bulk-actions-|safe-area-bottom$|chat-launcher-phone-bottom$)/;

function nonLiveRootStyleKey(root: HTMLElement): string {
  const { style } = root;
  let key = '';
  for (let index = 0; index < style.length; index += 1) {
    const name = style.item(index);
    if (!LIVE_ROOT_STYLE_PROPERTY.test(name)) {
      key += `${name}:${style.getPropertyValue(name)}:${style.getPropertyPriority(name)};`;
    }
  }
  return key;
}

function CommittedPresentation({ mount, active, resetKey, onCommit, children }: {
  mount: HTMLElement;
  active: boolean;
  resetKey: string;
  onCommit?: (hasContent: boolean) => void;
  children: ReactNode;
}) {
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const lastNotifiedRef = useRef<{
    fn: ((hasContent: boolean) => void) | undefined;
    active: boolean;
    resetKey: string;
    hasContent: boolean;
  } | null>(null);
  const metaRef = useRef({ active, resetKey });
  metaRef.current = { active, resetKey };
  const hasCallback = Boolean(onCommit);

  const notify = useCallback((hasContent: boolean) => {
    const fn = onCommitRef.current;
    if (!fn) return;
    const { active: curActive, resetKey: curResetKey } = metaRef.current;
    const prev = lastNotifiedRef.current;
    if (prev && prev.fn === fn && prev.active === curActive
        && prev.resetKey === curResetKey && prev.hasContent === hasContent) {
      return;
    }
    lastNotifiedRef.current = { fn, active: curActive, resetKey: curResetKey, hasContent };
    fn(hasContent);
  }, []);

  useLayoutEffect(() => {
    if (!hasCallback) {
      lastNotifiedRef.current = null;
      return;
    }
    let observedRoot: Element | null = null;
    const Observer = mount.ownerDocument.defaultView?.MutationObserver;
    let observer: MutationObserver | null = null;
    const bindObserver = (appRoot: Element | null) => {
      if (!Observer || !observer) return;
      if (appRoot && observedRoot !== appRoot) {
        observedRoot = appRoot;
        observer.disconnect();
        // Once [data-notis-app-root] exists, only its direct child list can change childNodes.length;
        // avoid observing deep subtree edits or characterData mutations for the rest of the session.
        observer.observe(appRoot, { childList: true });
      } else if (!appRoot && observedRoot !== mount) {
        observedRoot = mount;
        observer.disconnect();
        observer.observe(mount, { childList: true, subtree: true });
      }
    };
    const publish = () => {
      const appRoot = mount.querySelector('[data-notis-app-root]');
      bindObserver(appRoot);
      notify(Boolean(appRoot?.childNodes.length));
    };
    // A source may render null while its first query resolves. Observe the
    // committed source DOM without reconnecting on every callback identity change.
    observer = Observer ? new Observer(publish) : null;
    publish();
    return () => observer?.disconnect();
  }, [mount, hasCallback, notify]);

  // Re-evaluate when the callback itself, active state, or resetKey changes so a replacement
  // callback or newly activated retained presentation immediately receives the committed state.
  useLayoutEffect(() => {
    if (!onCommit) return;
    notify(Boolean(mount.querySelector('[data-notis-app-root]')?.childNodes.length));
  }, [mount, onCommit, active, resetKey, notify]);

  return children;
}

/** Portal and offline verification share this exact React/Shadow presentation.
 * Source is trusted code in the host JS realm; Shadow DOM only isolates CSS.
 * Loading, credentials and action authority belong to the respective host.
 */
export function SdkPresentation({ mount, runtime, component: Component, shell: Shell, theme, resetKey, active = true,
  fallback, onError, onCommit, boundsCss, onProtocolError }: {
  mount: HTMLElement | null;
  runtime: NotisRuntime | null;
  component: React.ComponentType | null;
  shell?: React.ComponentType<{ children: ReactNode }>;
  theme: { mode: 'light' | 'dark'; style: CSSProperties };
  resetKey: string;
  fallback: BoundaryProps['fallback'];
  onError: BoundaryProps['onError'];
  onCommit?: (hasContent: boolean) => void;
  boundsCss?: string;
  active?: boolean;
  onProtocolError?: (error: Error) => void;
}) {
  // A retained record and its parent can render the same source at once.
  // Keyboard ownership belongs to this presentation, not to the source ID.
  const shortcutOwner = `space:presentation:${useId()}`;
  const shortcutsAvailable = useCallback(() => {
    if (!active || !mount?.isConnected) return false;
    let element: HTMLElement | null = mount;
    while (element) {
      // Check cheap DOM visibility attributes before forcing a getComputedStyle resolution.
      if (element.hidden || element.hasAttribute('inert') || element.getAttribute('aria-hidden') === 'true') return false;
      const style = element.ownerDocument.defaultView?.getComputedStyle(element);
      if (style?.display === 'none' || style?.visibility === 'hidden') return false;
      const root = element.getRootNode();
      element = element.parentElement || ('host' in root ? (root as ShadowRoot).host as HTMLElement : null);
    }
    return true;
  }, [active, mount]);
  const [scopeAvailable, setScopeAvailable] = useState<boolean>(() => shortcutsAvailable());
  useLayoutEffect(() => {
    const sync = () => {
      const next = shortcutsAvailable();
      setScopeAvailable((prev) => (prev === next ? prev : next));
    };
    sync();
    if (!active || !mount?.isConnected) return;
    const Observer = mount.ownerDocument.defaultView?.MutationObserver;
    if (!Observer) return;
    const docEl = mount.ownerDocument.documentElement;
    let lastNonLiveStyle = nonLiveRootStyleKey(docEl);
    const observer = new Observer((records) => {
      // Live viewport/keyboard CSS custom properties write to documentElement.style continuously;
      // skip an ancestor getComputedStyle walk ONLY when every mutation is on documentElement.style
      // and all non-live inline style properties on documentElement are unchanged.
      if (records.every((record) => record.target === docEl && record.attributeName === 'style')) {
        const nextStyle = nonLiveRootStyleKey(docEl);
        if (nextStyle === lastNonLiveStyle) return;
        lastNonLiveStyle = nextStyle;
      }
      sync();
    });
    let element: HTMLElement | null = mount;
    while (element) {
      observer.observe(element, { attributes: true, attributeFilter: ['hidden', 'inert', 'aria-hidden', 'style', 'class'] });
      const root = element.getRootNode();
      element = element.parentElement || ('host' in root ? (root as ShadowRoot).host as HTMLElement : null);
    }
    return () => observer.disconnect();
  }, [active, mount, shortcutsAvailable]);
  // Every Space quotes copied text by default; a Site's runtime has no chat to quote into.
  const onCopy = useCallback((event: React.ClipboardEvent<HTMLDivElement>) => copySpaceSelection(event, runtime), [runtime]);
  const appRoot = useRef<HTMLDivElement | null>(null);
  const [appRootEl, setAppRootEl] = useState<HTMLDivElement | null>(null);
  const bindAppRoot = useCallback((node: HTMLDivElement | null) => {
    appRoot.current = node;
    setAppRootEl(node);
  }, []);
  return <PresentationErrorBoundary resetKey={resetKey} fallback={fallback} onError={onError}>
    {mount && runtime && Component ? createPortal(<CommittedPresentation mount={mount} active={active} resetKey={resetKey} onCommit={onCommit}>
      {boundsCss ? <style data-notis-runtime-bounds>{boundsCss}</style> : null}
      <ShortcutScope owner={shortcutOwner} kind="space" available={active && scopeAvailable}>
      <NotisProvider runtime={runtime} onProtocolError={onProtocolError} shortcutsAvailable={shortcutsAvailable}>
        <div ref={bindAppRoot} data-notis-app-root data-notis-theme={theme.mode} style={theme.style} onCopy={onCopy}
          {...(runtime.spaceComments?.startComment ? { [SELECTION_BAR_COMMENTS_ATTR]: '' } : {})}>
          <CommentPageRootProvider element={appRootEl}>
            {Shell ? <Shell><Component /></Shell> : <Component />}
          </CommentPageRootProvider>
          <SpaceSelectionCite root={appRoot} runtime={runtime} />
          <SpaceTextComments root={appRoot} runtime={runtime} />
        </div>
      </NotisProvider>
      </ShortcutScope>
    </CommittedPresentation>, mount) : null}
  </PresentationErrorBoundary>;
}

/**
 * Every Space view gets Cite on selected text by default (truth PRT-087), quoting what copy would quote, and Comment
 * next to it while the host takes comments (`spaceComments` with `startComment`): the host's new comment opens on the
 * selected words. A Site's runtime has neither chat nor comments, so no bar shows there. On a Space's own commentable
 * rich text the same bar shows Cite and Comment, and Comment starts that text's own new comment (SPC-487); a text
 * field keeps its own Comment button.
 */
function SpaceSelectionCite({ root, runtime }: { root: React.RefObject<HTMLDivElement | null>; runtime: NotisRuntime }) {
  const canComment = Boolean(runtime.spaceComments?.startComment);
  return <CiteSelectionBar root={root} cite={Boolean(runtime.addContext)}
    onComment={canComment ? (range => { commentOnSelection(runtime, root.current, range); }) : undefined}
    canComment={canCommentOnPage}
    onCite={(range, text) => { void citeSpaceSelection(runtime, range, text).catch(() => false); }} />;
}
