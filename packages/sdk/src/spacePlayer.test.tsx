import { dom } from './ui/testDom';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { SpacePlayer, createSandboxedEmbedRuntime } from './spacePlayer';
import { SpaceActionError } from './space';
import { useNotisRuntime } from './provider';
import { registerToolkitStyles, resetToolkitStylesForTests } from './ui/styles';

const doc = dom.window.document;

function mountHost(): { container: HTMLDivElement; root: Root; cleanup: () => void } {
  const container = doc.createElement('div');
  doc.body.replaceChildren(container);
  const root = createRoot(container);
  return {
    container,
    root,
    cleanup: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

test('createSandboxedEmbedRuntime denies all database, action, function, and tool calls', async () => {
  const runtime = createSandboxedEmbedRuntime({ id: 'embed-1', title: 'Runway calculator' });
  assert.deepEqual(runtime.databases, []);
  assert.deepEqual(runtime.space?.actions, {});
  assert.deepEqual(runtime.space?.bindings, {});
  assert.deepEqual(await runtime.listTools(), []);

  for (const call of [
    () => runtime.callAction!('read_data'),
    () => runtime.callFunction!('run_job'),
    () => runtime.callTool('LOCAL_NOTIS_LIST_SPACES'),
    () => runtime.request('/portal_spaces'),
  ]) {
    await assert.rejects(
      call,
      (error: unknown) =>
        error instanceof SpaceActionError && error.code === 'embed_sandbox_read_only',
    );
  }
});

test('SpacePlayer renders compiled bundle inside isolated Shadow DOM with scoped CSS and sandboxed runtime', async () => {
  resetToolkitStylesForTests();
  registerToolkitStyles('.nui-toolkit-sheet-marker { --nui-toolkit-sheet: 1; }');
  const { container, root, cleanup } = mountHost();
  try {
    function SampleView() {
      const runtime = useNotisRuntime();
      return (
        <div className="embed-card" data-runtime-id={runtime?.app.id ?? ''}>
          Hello from portable SpacePlayer
        </div>
      );
    }

    const loadedSources: string[] = [];
    await act(async () => {
      root.render(
        <SpacePlayer
          embedId="embed-42"
          title="Calculator"
          bundleJs="export default function SampleView() { return null; }"
          bundleCss="@layer utilities { .embed-card { padding: 16px; } }"
          theme={{ mode: 'dark', style: { colorScheme: 'dark' } }}
          loadBundle={async (js) => {
            loadedSources.push(js);
            return { default: SampleView };
          }}
        />,
      );
    });

    assert.equal(loadedSources.length, 1);
    const hostEl = container.querySelector<HTMLDivElement>('[data-notis-space-player-host]');
    assert.ok(hostEl, 'shadow host exists');
    const shadow = hostEl.shadowRoot;
    assert.ok(shadow, 'open shadow root attached');

    const appRoot = shadow.querySelector<HTMLDivElement>('[data-notis-app-root]');
    assert.ok(appRoot, 'SdkPresentation mounted app root in shadow DOM');
    assert.equal(appRoot.getAttribute('data-notis-theme'), 'dark');
    assert.match(appRoot.textContent || '', /Hello from portable SpacePlayer/);
    assert.equal(appRoot.querySelector('.embed-card')?.getAttribute('data-runtime-id'), 'embed-42');

    // Bundle CSS is scoped inside the shadow root, never leaked into document.head.
    const styleTag = shadow.querySelector('style[data-notis-embed-css]');
    assert.ok(
      styleTag?.textContent?.includes('.embed-card') ||
        (Array.isArray(shadow.adoptedStyleSheets) && shadow.adoptedStyleSheets.length > 0),
      'bundle CSS applied inside shadow root',
    );
    assert.equal(doc.head.querySelector('style[data-notis-embed-css]'), null);
  } finally {
    cleanup();
    resetToolkitStylesForTests();
  }
});

test('SpacePlayer isolates load and render errors via errorFallback and onError', async () => {
  const { container, root, cleanup } = mountHost();
  const seenErrors: string[] = [];
  try {
    await act(async () => {
      root.render(
        <SpacePlayer
          embedId="embed-broken-load"
          bundleJs="broken"
          loadBundle={async () => {
            throw new Error('Failed to load ESM');
          }}
          onError={(err) => seenErrors.push(err.message)}
          errorFallback={(err) => <div data-custom-error="">Caught: {err.message}</div>}
        />,
      );
    });

    assert.deepEqual(seenErrors, ['Failed to load ESM']);
    assert.match(container.textContent || '', /Caught: Failed to load ESM/);
  } finally {
    cleanup();
  }
});

test('SpacePlayer does not reload or lose state when parent re-renders with inline callbacks', async () => {
  const { container, root, cleanup } = mountHost();
  let loads = 0;
  let mounts = 0;
  function StatefulView() {
    const [count, setCount] = React.useState(0);
    React.useEffect(() => {
      mounts += 1;
    }, []);
    return (
      <button type="button" data-counter="" onClick={() => setCount((c) => c + 1)}>
        Count: {count}
      </button>
    );
  }

  try {
    const renderWithFreshCallbacks = async (rev: number) => {
      await act(async () => {
        root.render(
          <SpacePlayer
            embedId="embed-stable"
            title={`Stable ${rev}`}
            bundleJs="export default function StatefulView() { return null; }"
            onError={() => {
              void rev;
            }}
            onResize={() => {
              void rev;
            }}
            loadBundle={async () => {
              loads += 1;
              return { default: StatefulView };
            }}
          />,
        );
      });
    };

    await renderWithFreshCallbacks(1);
    const hostEl = container.querySelector<HTMLDivElement>('[data-notis-space-player-host]');
    const btn = hostEl?.shadowRoot?.querySelector<HTMLButtonElement>('[data-counter]');
    assert.ok(btn);
    await act(async () => {
      btn.click();
    });
    assert.equal(btn.textContent, 'Count: 1');

    // Re-render with brand-new inline callbacks; bundleJs/embedId unchanged.
    await renderWithFreshCallbacks(2);
    assert.equal(loads, 1);
    assert.equal(mounts, 1);
    const btnAfter = hostEl?.shadowRoot?.querySelector<HTMLButtonElement>('[data-counter]');
    assert.equal(btnAfter?.textContent, 'Count: 1');
  } finally {
    cleanup();
  }
});

test('SpacePlayer resets ErrorBoundary on same-length bundle update after render crash', async () => {
  const { container, root, cleanup } = mountHost();
  const realError = console.error;
  console.error = () => {};
  try {
    function CrashView(): React.ReactElement {
      throw new Error('Render crash');
    }
    function FixedView() {
      return <div data-fixed="">Recovered cleanly</div>;
    }

    await act(async () => {
      root.render(
        <SpacePlayer
          embedId="embed-reset"
          bundleJs="export default function A() {}"
          loadBundle={async () => ({ default: CrashView })}
        />,
      );
    });
    assert.match(container.textContent || '', /Render crash/);

    // Same string length as previous bundleJs, different content.
    await act(async () => {
      root.render(
        <SpacePlayer
          embedId="embed-reset"
          bundleJs="export default function B() {}"
          loadBundle={async () => ({ default: FixedView })}
        />,
      );
    });
    const hostEl = container.querySelector<HTMLDivElement>('[data-notis-space-player-host]');
    const fixed = hostEl?.shadowRoot?.querySelector('[data-fixed]');
    assert.equal(fixed?.textContent, 'Recovered cleanly');
  } finally {
    console.error = realError;
    cleanup();
  }
});
