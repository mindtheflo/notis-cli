import { dom } from '../testDom';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { KeyboardEngine, KeyboardEngineCore } from '../engine';
import { AttachmentGallery, galleryItemKind, galleryItemName } from './AttachmentGallery';
import { parentGalleryHost, setGalleryHost, type GalleryHostEvents } from './galleryHost';
import { ImageViewer } from './ImageViewer';

const doc = dom.window.document;
let root: Root | null = null;

async function mount(node: ReactNode, locale: 'en' | 'fr' = 'en') {
  if (root) await act(async () => { root!.unmount(); });
  doc.body.innerHTML = '<div id="app"></div>';
  root = createRoot(doc.getElementById('app')!);
  await act(async () => {
    root!.render(
      <KeyboardEngine host="preview" locale={locale} platform="mac" engine={new KeyboardEngineCore()} document={doc} strict>
        {node}
      </KeyboardEngine>,
    );
  });
}

async function press(key: string) {
  await act(async () => {
    doc.activeElement?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
  });
}

const items = [
  { url: 'https://cdn.test/a.png', name: 'a.png', type: 'image/png' },
  { url: 'https://cdn.test/report.pdf', name: 'report.pdf', type: 'application/pdf' },
  { url: 'https://cdn.test/b.jpg', name: 'b.jpg' },
];

test('galleryItemKind: MIME type first, extension second, webm voice notes are audio', () => {
  assert.equal(galleryItemKind({ type: 'image/png' }), 'image');
  assert.equal(galleryItemKind({ name: 'photo.JPG' }), 'image');
  assert.equal(galleryItemKind({ name: 'clip.mp4' }), 'video');
  assert.equal(galleryItemKind({ name: 'voice.webm' }), 'audio');
  assert.equal(galleryItemKind({ name: 'screen.webm', type: 'video/webm' }), 'video');
  assert.equal(galleryItemKind({ name: 'deck.pdf' }), 'pdf');
  assert.equal(galleryItemKind({ name: 'notes.txt' }), 'file');
  assert.equal(galleryItemKind({ name: 'a.png', kind: 'file' }), 'file', 'an explicit kind wins');
  assert.equal(galleryItemName({ extension: 'csv' }), 'file.csv');
});

test('AttachmentGallery: one card per item, thumbnails for images, icon and badge for files', async () => {
  await mount(<AttachmentGallery items={items} />);
  const row = doc.querySelector('.nui-gallery-row')!;
  assert.equal(row.getAttribute('role'), 'list');
  assert.equal(row.getAttribute('aria-label'), 'Attachments');
  const cards = [...doc.querySelectorAll('.nui-gallery-card')];
  assert.equal(cards.length, 3);
  assert.equal(cards[0].querySelector('.nui-gallery-thumb img')?.getAttribute('src'), 'https://cdn.test/a.png');
  assert.ok(cards[1].querySelector('.nui-gallery-glyph svg.nui-icon'), 'a file shows an icon');
  assert.equal(cards[1].querySelector('.nui-gallery-ext')?.textContent, 'PDF');
  assert.equal(cards[1].getAttribute('aria-label'), 'Open report.pdf');
});

test('AttachmentGallery: an image opens the viewer on the images only; a file goes to onOpen', async () => {
  const opened: string[] = [];
  await mount(<AttachmentGallery items={items} onOpen={(item) => opened.push(item.name!)} />);
  const cards = [...doc.querySelectorAll<HTMLButtonElement>('.nui-gallery-card')];
  await act(async () => { cards[1].click(); });
  assert.deepEqual(opened, ['report.pdf']);
  assert.equal(doc.querySelector('.nui-viewer'), null);

  await act(async () => { cards[2].click(); });
  const viewer = doc.querySelector('.nui-viewer')!;
  assert.equal(viewer.getAttribute('role'), 'dialog');
  assert.equal(viewer.getAttribute('aria-modal'), 'true');
  assert.equal(viewer.querySelector('.nui-viewer-image')?.getAttribute('src'), 'https://cdn.test/b.jpg');
  assert.equal(viewer.querySelector('.nui-viewer-count')?.textContent, '2 / 2', 'the pdf is not in the viewer');

  await press('ArrowLeft');
  assert.equal(doc.querySelector('.nui-viewer-image')?.getAttribute('src'), 'https://cdn.test/a.png');
  await press('Escape');
  assert.equal(doc.querySelector('.nui-viewer'), null, 'Escape closes the viewer');
});

test('AttachmentGallery: renderOpener and itemAction let the host add its own opener and corner button', async () => {
  await mount(
    <AttachmentGallery
      items={items}
      renderOpener={(item, { className, children }) => (item.name === 'report.pdf'
        ? <a className={className} href={item.url!} data-testid="pill">{children}</a> : undefined)}
      itemAction={(item) => <button type="button" aria-label={`Share ${item.name}`} />}
    />,
  );
  const pill = doc.querySelector('[data-testid="pill"]')!;
  assert.equal(pill.className, 'nui-gallery-card');
  assert.equal(pill.querySelector('.nui-gallery-name')?.textContent, 'report.pdf');
  assert.equal(doc.querySelectorAll('button.nui-gallery-card').length, 2, 'images keep the viewer button');
  assert.equal(doc.querySelectorAll('.nui-gallery-action button').length, 3);
});

test('AttachmentGallery: a scroll that changes no fade does not re-render (no update loop in a busy host)', async () => {
  let renders = 0;
  await mount(<AttachmentGallery items={items} itemAction={() => { renders += 1; return null; }} />);
  const settled = renders;
  const row = doc.querySelector('.nui-gallery-row')!;
  await act(async () => { row.dispatchEvent(new dom.window.Event('scroll')); });
  await act(async () => { row.dispatchEvent(new dom.window.Event('scroll')); });
  assert.equal(renders, settled);
});

test('ImageViewer: zoom keys, French words and an actions slot', async () => {
  let closed = 0;
  await mount(
    <ImageViewer
      images={[{ src: 'https://cdn.test/a.png', alt: 'a' }]}
      onClose={() => { closed += 1; }}
      actions={(_image, _index, say) => <button type="button" className="nui-viewer-btn" data-testid="share"
        onClick={() => say('error', 'Partage impossible')}>Partager</button>}
    />,
    'fr',
  );
  const viewer = doc.querySelector('.nui-viewer')!;
  assert.equal(viewer.getAttribute('aria-label'), 'Visionneuse d’images');
  assert.ok(viewer.querySelector('.nui-viewer-bar [data-testid="share"]'));
  await act(async () => { viewer.querySelector<HTMLElement>('[data-testid="share"]')!.click(); });
  assert.equal(viewer.querySelector('.nui-viewer-notice')?.textContent, 'Partage impossible', 'said over the picture, where it can be read');
  assert.equal(viewer.querySelector('.nui-viewer-nav'), null, 'one image has no arrows');
  const zoom = viewer.querySelector('.nui-viewer-zoom')!;
  assert.equal(zoom.textContent, 'Ajuster');
  await press('+');
  assert.equal(doc.querySelector('.nui-viewer-zoom')?.textContent, '150%');
  await press('0');
  assert.equal(doc.querySelector('.nui-viewer-zoom')?.textContent, 'Ajuster');
  await press('Escape');
  assert.equal(closed, 1);
});

/** jsdom lays nothing out: a 400 by 300 stage, filled by its picture. */
function sized() {
  const proto = dom.window.HTMLElement.prototype;
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get: () => 400 });
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => 300 });
  return () => { Reflect.deleteProperty(proto, 'clientWidth'); Reflect.deleteProperty(proto, 'clientHeight'); };
}

async function pointer(target: Element, type: string, x: number, y: number, { id = 1, touch = false, at = 0 } = {}) {
  await act(async () => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    Object.defineProperties(event, { pointerType: { value: touch ? 'touch' : 'mouse' }, pointerId: { value: id }, ...(at ? { timeStamp: { value: at } } : null) });
    target.dispatchEvent(event);
  });
}

const twoImages = [{ src: 'https://cdn.test/a.png', alt: 'a' }, { src: 'https://cdn.test/b.png', alt: 'b' }];

async function mouse(target: Element, type: string, x = 0, y = 0) {
  await act(async () => {
    target.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));
  });
}

test('ImageViewer: mounts on the page body, opens at fit, arrows and labelled buttons move between images', async () => {
  await mount(<ImageViewer images={twoImages} onClose={() => {}} />);
  const viewer = doc.querySelector('.nui-viewer')!;
  assert.equal(viewer.parentElement, doc.body, 'portalled to the body, outside the host');
  assert.equal(doc.getElementById('app')!.querySelector('.nui-viewer'), null);
  assert.equal(viewer.querySelector('.nui-viewer-zoom')?.textContent, 'Fit');
  assert.match((viewer.querySelector('.nui-viewer-image') as HTMLElement).style.transform, /scale\(1\)/);
  assert.equal(viewer.querySelector('.nui-viewer-prev')?.getAttribute('aria-label'), 'Previous image');
  assert.equal(viewer.querySelector('.nui-viewer-next')?.getAttribute('aria-label'), 'Next image');
  assert.equal((viewer.querySelector('.nui-viewer-prev') as HTMLButtonElement).disabled, true);

  await press('ArrowRight');
  assert.equal(doc.querySelector('.nui-viewer-image')?.getAttribute('src'), 'https://cdn.test/b.png');
  assert.equal(doc.querySelector('.nui-viewer-count')?.textContent, '2 / 2');
  assert.equal((doc.querySelector('.nui-viewer-next') as HTMLButtonElement).disabled, true);
  await act(async () => { (doc.querySelector('.nui-viewer-prev') as HTMLButtonElement).click(); });
  assert.equal(doc.querySelector('.nui-viewer-image')?.getAttribute('src'), 'https://cdn.test/a.png');
});

test('ImageViewer in a Space shadow root: mounted empty, it opens in the Space layer once images arrive', async () => {
  if (root) await act(async () => { root!.unmount(); });
  doc.body.innerHTML = '<div id="host"></div>';
  const shadow = doc.getElementById('host')!.attachShadow({ mode: 'open' });
  const app = doc.createElement('div');
  app.setAttribute('data-notis-app-root', '');
  shadow.appendChild(app);
  const mountPoint = doc.createElement('div');
  app.appendChild(mountPoint);
  root = createRoot(mountPoint);
  let show: (images: typeof twoImages) => void = () => {};
  function Host() {
    const [images, setImages] = useState<typeof twoImages>([]);
    show = setImages;
    return <ImageViewer images={images} onClose={() => {}} />;
  }
  await act(async () => {
    root!.render(
      <KeyboardEngine host="preview" locale="en" platform="mac" engine={new KeyboardEngineCore()} document={doc} strict>
        <Host />
      </KeyboardEngine>,
    );
  });
  assert.equal(shadow.querySelector('.nui-viewer'), null);
  await act(async () => { show(twoImages); });
  const viewer = shadow.querySelector('.nui-viewer');
  assert.ok(viewer, 'the viewer opens inside the Space shadow root');
  assert.equal(doc.body.querySelector('.nui-viewer'), null, 'never on the page body');
  assert.ok(viewer!.parentElement!.classList.contains('nui-layer'), 'in the shared layer root, which carries the theme');
  assert.equal(viewer!.parentElement!.parentElement, app);
  assert.ok(viewer!.contains(shadow.activeElement), 'focus moves into the viewer');
});

test('ImageViewer: a drag past 3 px never closes; a click beside the picture does; one on it zooms in, then back', async () => {
  const restore = sized();
  try {
    let closed = 0;
    await mount(<ImageViewer images={twoImages} onClose={() => { closed += 1; }} />);
    const stage = doc.querySelector('.nui-viewer-stage')!;
    const image = () => doc.querySelector<HTMLElement>('.nui-viewer-image')!;
    async function gesture(target: Element, dx: number, dy: number) {
      await pointer(target, 'pointerdown', 50, 50);
      await pointer(target, 'pointermove', 50 + dx, 50 + dy);
      await pointer(target, 'pointerup', 50 + dx, 50 + dy);
      await mouse(target, 'click', 50 + dx, 50 + dy);
    }
    await gesture(stage, 3, 3);
    assert.equal(closed, 1, '3 px on both axes is under the gate: the click closes');
    for (const [dx, dy] of [[4, 0], [0, 4], [-4, -1]]) await gesture(stage, dx, dy);
    assert.equal(closed, 1, 'past the gate it is a drag');

    await gesture(image(), 0, 0);
    assert.match(image().style.transform, /scale\(2\)/);
    assert.match(image().style.transform, /translate\(-50px, -50px\)/, 'the point pressed stays under the cursor');
    await gesture(image(), 30, -500);
    assert.match(image().style.transform, /translate\(-20px, -150px\) scale\(2\)/, 'a drag pans, and stops at the edge of the picture');
    await gesture(image(), 0, 0);
    assert.match(image().style.transform, /scale\(1\)/);
    assert.equal(closed, 1);
  } finally { restore(); }
});

test('ImageViewer: focus moves in, Tab stays inside, focus returns on close', async () => {
  function Host() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" id="opener" onClick={() => setOpen(true)}>open</button>
        {open && <ImageViewer images={twoImages} onClose={() => setOpen(false)} />}
      </>
    );
  }
  await mount(<Host />);
  const opener = doc.getElementById('opener') as HTMLButtonElement;
  opener.focus();
  await act(async () => { opener.click(); });
  const viewer = doc.querySelector<HTMLElement>('.nui-viewer')!;
  assert.equal(doc.activeElement, viewer, 'the dialog takes focus');

  const buttons = [...viewer.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
  buttons[buttons.length - 1]!.focus();
  await press('Tab');
  assert.equal(doc.activeElement, buttons[0], 'Tab from the last button wraps to the first');
  await act(async () => {
    doc.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
  });
  assert.equal(doc.activeElement, buttons[buttons.length - 1], 'Shift+Tab from the first wraps to the last');

  await press('Escape');
  assert.equal(doc.querySelector('.nui-viewer'), null);
  assert.equal(doc.activeElement, opener, 'focus returns to the opener');
});

test('ImageViewer: copy shows a check and reports it; a failed download opens the image in a new tab', async () => {
  const notices: string[] = [];
  const opened: unknown[][] = [];
  const copiedText: string[] = [];
  const realFetch = globalThis.fetch;
  const realOpen = dom.window.open;
  Object.defineProperty(dom.window.navigator, 'clipboard', {
    configurable: true, value: { writeText: async (text: string) => { copiedText.push(text); } },
  });
  globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
  dom.window.open = ((...args: unknown[]) => { opened.push(args); return null; }) as typeof dom.window.open;
  try {
    await mount(<ImageViewer images={twoImages} onClose={() => {}} onNotice={(tone, text) => notices.push(`${tone}:${text}`)} />);
    const copy = doc.querySelector<HTMLButtonElement>('button[aria-label="Copy link"]')!;
    const linkIcon = copy.innerHTML;
    await act(async () => { copy.click(); });
    assert.deepEqual(copiedText, ['https://cdn.test/a.png']);
    assert.equal(copy.getAttribute('aria-label'), 'Link copied');
    assert.notEqual(copy.innerHTML, linkIcon, 'the link icon turns into a check');
    assert.deepEqual(notices, ['success:Link copied']);
    assert.equal(doc.querySelector('.nui-viewer [role="status"]')?.textContent, 'Link copied', 'said over the picture, where a toast is hidden');

    await act(async () => { doc.querySelector<HTMLButtonElement>('button[aria-label="Download"]')!.click(); });
    assert.deepEqual(opened, [['https://cdn.test/a.png', '_blank', 'noopener']]);
    assert.deepEqual(notices, ['success:Link copied', 'error:Failed to download image']);
  } finally {
    await act(async () => { root?.unmount(); });
    root = null;
    globalThis.fetch = realFetch;
    dom.window.open = realOpen;
    delete (dom.window.navigator as { clipboard?: unknown }).clipboard;
  }
});

const toolkitCss = readFileSync(new URL('../toolkit.css', import.meta.url), 'utf8');

function cssRule(selector: string): Record<string, string> {
  const match = toolkitCss.match(new RegExp(`(?:^|\\n)${selector.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `${selector} has a rule in toolkit.css`);
  return Object.fromEntries(match[1].split(';').map((part) => part.split(':').map((side) => side.trim()))
    .filter(([name, value]) => name && value).map(([name, value]) => [name, value]));
}

test('ImageViewer: covers the whole app and fits the picture in it; zoom keys and buttons; the copy check clears on its own', async () => {
  const viewer = cssRule('.nui-viewer');
  assert.deepEqual([viewer.position, viewer.inset, viewer.width, viewer.height], ['fixed', '0', '100%', '100%']);
  assert.equal(viewer['-webkit-app-region'], 'no-drag', 'the desktop app window bar under it takes no press');
  const stage = cssRule('.nui-viewer-stage');
  assert.deepEqual([stage.overflow, stage['touch-action']], ['hidden', 'none']);

  const copiedText: string[] = [];
  Object.defineProperty(dom.window.navigator, 'clipboard', {
    configurable: true, value: { writeText: async (text: string) => { copiedText.push(text); } },
  });
  try {
    await mount(<ImageViewer images={twoImages} onClose={() => {}} />);
    const img = doc.querySelector<HTMLImageElement>('.nui-viewer-image')!;
    assert.equal(img.style.maxWidth, '', 'no inline size overrides the viewport fit');
    assert.equal(img.style.maxHeight, '');
    assert.equal(img.draggable, false);
    const zoom = () => doc.querySelector('.nui-viewer-zoom')?.textContent;
    const button = (label: string) => doc.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

    assert.equal(button('Zoom out').disabled, true, 'never smaller than the window allows');
    await press('-');
    assert.equal(zoom(), 'Fit');
    await press('+');
    assert.equal(zoom(), '150%');
    await act(async () => { doc.querySelector<HTMLButtonElement>('.nui-viewer-zoom')!.click(); });
    assert.equal(zoom(), 'Fit', 'the zoom label resets to fit');
    for (let i = 0; i < 6; i += 1) await act(async () => { button('Zoom in').click(); });
    assert.equal(zoom(), '800%');
    assert.equal(button('Zoom in').disabled, true, 'zoom in stops at the largest level');
    await press('-');
    assert.equal(zoom(), '600%');

    await act(async () => { button('Copy link').click(); });
    assert.deepEqual(copiedText, ['https://cdn.test/a.png']);
    assert.ok(doc.querySelector('button[aria-label="Link copied"]'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1600)); });
    assert.equal(doc.querySelector('button[aria-label="Link copied"]'), null, 'the check goes back to the link icon');
    assert.ok(button('Copy link'));
  } finally {
    await act(async () => { root?.unmount(); });
    root = null;
    delete (dom.window.navigator as { clipboard?: unknown }).clipboard;
  }
});

test('ImageViewer: replacing the picture at the same index resets its zoom and pan', async () => {
  let replace!: (src: string) => void;
  function Gallery() {
    const [src, setSrc] = useState(twoImages[0]!.src);
    replace = setSrc;
    return <ImageViewer images={[{ src }]} onClose={() => {}} />;
  }
  const restore = sized();
  try {
    await mount(<Gallery />);
    const stage = doc.querySelector<HTMLElement>('.nui-viewer-stage')!;
    const image = () => doc.querySelector<HTMLImageElement>('.nui-viewer-image')!;
    await press('+');
    await pointer(stage, 'pointerdown', 10, 40);
    await pointer(stage, 'pointermove', 60, 10);
    assert.equal(image().style.transform, 'translate(50px, -30px) scale(1.5)');
    await act(() => replace(twoImages[1]!.src));
    assert.equal(image().src, twoImages[1]!.src);
    await pointer(stage, 'pointermove', 80, 20);
    assert.equal(image().style.transform, 'translate(0px, 0px) scale(1)', 'the old drag ends with the old picture');
    assert.equal(doc.querySelector('.nui-viewer-zoom')?.textContent, 'Fit');
  } finally { restore(); }
});

test('ImageViewer: fingers pinch and pan, double tap zooms, one tap hides the controls, and none of it closes', async (t) => {
  const restore = sized();
  t.after(restore);
  let closed = 0;
  await mount(<ImageViewer images={twoImages} onClose={() => { closed += 1; }}
    actions={() => <button className="nui-viewer-btn">Partager</button>} />, 'fr');
  const viewer = doc.querySelector<HTMLElement>('.nui-viewer')!;
  const image = () => doc.querySelector<HTMLElement>('.nui-viewer-image')!;
  assert.ok(image().closest('[data-no-swipe][data-no-swipe-back]'), 'the viewer owns the gestures');
  const finger = (type: string, x: number, y: number, id = 4) => pointer(image(), type, x, y, { id, touch: true });
  // Two fingers 100 px apart around the middle of the stage move to 250 px: two and a half times as large.
  await finger('pointerdown', -50, 0, 1);
  await finger('pointerdown', 50, 0, 2);
  await finger('pointermove', -125, 0, 1);
  await finger('pointermove', 125, 0, 2);
  assert.match(image().style.transform, /scale\(2\.5\)/);
  await finger('pointerup', -125, 0, 1);
  await finger('pointerup', 125, 0, 2);
  await mouse(image(), 'click');
  await finger('pointerdown', 100, 20);
  await finger('pointermove', 10, 20, 8);
  assert.match(image().style.transform, /translate\(200px, 0px\)|translate\(0px, 0px\)/, 'a finger that is not down moves nothing');
  const before = image().style.transform;
  await finger('pointermove', 60, 20);
  assert.notEqual(image().style.transform, before);
  await finger('pointercancel', 60, 20);
  const panned = image().style.transform;
  await finger('pointermove', 0, 20);
  assert.equal(image().style.transform, panned, 'cancellation releases the drag');
  await press('0');
  const tap = async () => {
    await finger('pointerdown', 0, 0);
    await finger('pointerup', 0, 0);
    await mouse(image(), 'click');
  };
  await tap();
  await tap();
  assert.match(image().style.transform, /scale\(2\)/, 'double tap');
  await tap();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
  assert.ok(viewer.classList.contains('nui-viewer-bare'), 'one tap leaves the picture alone');
  await tap();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
  assert.ok(!viewer.classList.contains('nui-viewer-bare'));
  await act(async () => { doc.querySelector<HTMLButtonElement>('.nui-viewer-next')!.click(); });
  assert.match(image().style.transform, /translate\(0px, 0px\) scale\(1\)/);
  assert.equal(closed, 0);
});

test('ImageViewer: keys typed in a text field (including inside a shadow root) never reach the viewer', async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = null;
  let closed = 0;
  doc.body.innerHTML = '<div id="mount"></div><textarea id="chat-reply"></textarea><div id="shadow-host"></div>';
  const reply = doc.getElementById('chat-reply') as HTMLTextAreaElement;
  const shadow = doc.getElementById('shadow-host')!.attachShadow({ mode: 'open' });
  const shadowReply = doc.createElement('textarea');
  shadow.appendChild(shadowReply);

  root = createRoot(doc.getElementById('mount')!);
  await act(async () => {
    root!.render(<ImageViewer images={twoImages} onClose={() => { closed += 1; }} />);
  });
  const counter = () => doc.body.querySelector('.nui-viewer-count')!.textContent;
  const zoomText = () => doc.body.querySelector('.nui-viewer-zoom')!.textContent;
  assert.equal(counter(), '1 / 2');
  assert.equal(zoomText(), 'Fit');

  // Typing in a light-DOM side-panel textarea must not navigate, zoom, or close the viewer.
  for (const key of ['ArrowRight', 'ArrowLeft', '+', '=', '-', '0', 'Escape']) {
    await act(async () => {
      reply.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
    });
  }
  assert.equal(counter(), '1 / 2');
  assert.equal(zoomText(), 'Fit');
  assert.equal(closed, 0);

  // Typing in a shadow-DOM Comments reply textarea (composedPath()[0]) must also leave the viewer untouched.
  for (const key of ['ArrowRight', '+', 'Escape']) {
    await act(async () => {
      shadowReply.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
    });
  }
  assert.equal(counter(), '1 / 2');
  assert.equal(zoomText(), 'Fit');
  assert.equal(closed, 0);

  // Keys outside a text field still navigate, zoom, and close.
  await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  assert.equal(counter(), '2 / 2');
  await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '+', bubbles: true })); });
  assert.equal(zoomText(), '150%');
  await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  assert.equal(closed, 1);
});

const STEPS = [
  { src: 'https://cdn.test/m1.png', caption: 'Open the menu', group: 'Mobile' },
  { src: 'https://cdn.test/m2.png', caption: 'Pick one', group: 'Mobile' },
  { src: 'https://cdn.test/d1.png', caption: 'Open the menu', group: 'Desktop' },
  { src: 'https://cdn.test/d2.png', caption: 'Pick one', group: 'Desktop' },
];
const shown = () => doc.querySelector('.nui-viewer-image')?.getAttribute('src');
const button = (text: string) => [...doc.querySelectorAll<HTMLButtonElement>('.nui-viewer button')]
  .find((el) => el.textContent === text || el.getAttribute('aria-label') === text)!;

test('ImageViewer: a switch between sets keeps the step, arrows stay in the set, and the strip jumps', async () => {
  const seen: number[] = [];
  await mount(<ImageViewer images={STEPS} initialIndex={1} onIndexChange={(at) => seen.push(at)} onClose={() => {}} />);
  assert.equal(shown(), 'https://cdn.test/m2.png');
  assert.equal(doc.querySelector('.nui-viewer-count')?.textContent, '2 / 2', 'counts the set on screen');
  assert.equal(doc.querySelector('.nui-viewer-caption')?.textContent, 'Pick one');
  await press('ArrowRight');
  assert.equal(shown(), 'https://cdn.test/m2.png', 'the last of a set is the end');
  await act(async () => { button('Desktop').click(); });
  assert.equal(shown(), 'https://cdn.test/d2.png', 'the same step of the other set');
  assert.equal(button('Desktop').getAttribute('aria-pressed'), 'true');
  const strip = [...doc.querySelectorAll<HTMLButtonElement>('.nui-viewer-strip button')];
  assert.deepEqual(strip.map((el) => el.querySelector('img')?.getAttribute('src')), ['https://cdn.test/d1.png', 'https://cdn.test/d2.png']);
  assert.equal(strip[1].getAttribute('aria-current'), 'true');
  await act(async () => { strip[0].click(); });
  assert.equal(shown(), 'https://cdn.test/d1.png');
  assert.deepEqual(seen, [1, 3, 2]);
});

test('ImageViewer: the current thumbnail stays in sight as thumbnails load, unless the person scrolls the strip', async () => {
  const scrolled: string[] = [];
  const proto = dom.window.HTMLElement.prototype as unknown as { scrollIntoView?: (this: HTMLElement) => void };
  const was = proto.scrollIntoView;
  proto.scrollIntoView = function scroll() { scrolled.push(this.getAttribute('aria-label') ?? ''); };
  try {
    await mount(<ImageViewer images={STEPS} onClose={() => {}} />);
    const strip = () => doc.querySelector('.nui-viewer-strip')!;
    const load = () => act(async () => { strip().querySelector('img')!.dispatchEvent(new dom.window.Event('load')); });
    const opened = scrolled.length;
    await load();
    assert.deepEqual([opened > 0, scrolled.length], [true, opened + 1]);
    await act(async () => { strip().dispatchEvent(new dom.window.Event('wheel', { bubbles: true })); });
    await load();
    assert.equal(scrolled.length, opened + 1);
    await press('ArrowRight');
    await load();
    assert.equal(scrolled.length, opened + 3);
  } finally { if (was) proto.scrollIntoView = was; else delete proto.scrollIntoView; }
});

test('ImageViewer: a key pressed over a picture never reaches the app under it', async () => {
  const heard: string[] = [];
  const app = (event: KeyboardEvent) => { heard.push(event.key); };
  doc.addEventListener('keydown', app, true);
  dom.window.addEventListener('keydown', app);
  try {
    await mount(<ImageViewer images={twoImages} onClose={() => {}} />);
    for (const key of ['c', 'e', 'j', '/', 'Enter', 'ArrowRight', 'ArrowDown', 'Escape']) await press(key);
    await act(async () => { doc.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, composed: true })); });
    assert.equal(heard.join(' '), '');
    await mount(null);
    await press('c');
    assert.ok(heard.includes('c'), 'the app has its keys back');
  } finally {
    doc.removeEventListener('keydown', app, true);
    dom.window.removeEventListener('keydown', app);
  }
});

test('ImageViewer: opens in the top layer of the browser, above every bar and panel', async () => {
  const proto = dom.window.HTMLElement.prototype as unknown as { showPopover?: () => void };
  const shownOver: Element[] = [];
  proto.showPopover = function show(this: Element) { shownOver.push(this); };
  try {
    await mount(<ImageViewer images={twoImages} onClose={() => {}} />);
    assert.deepEqual(shownOver, [doc.querySelector('.nui-viewer')]);
    assert.equal(doc.querySelector<HTMLElement>('.nui-viewer')!.popover ?? 'manual', 'manual', 'another popover never closes it');
  } finally { delete proto.showPopover; }
});

test('ImageViewer: F takes the browser full screen; Escape leaves it first, then closes; closing leaves it too', async () => {
  const page = doc.documentElement as unknown as { requestFullscreen?: () => Promise<void> };
  let current: Element | null = null;
  const change = (next: Element | null) => { current = next; doc.dispatchEvent(new dom.window.Event('fullscreenchange')); };
  Object.defineProperties(doc, {
    fullscreenEnabled: { configurable: true, value: true },
    fullscreenElement: { configurable: true, get: () => current },
    exitFullscreen: { configurable: true, value: async () => { change(null); } },
  });
  page.requestFullscreen = async () => { change(doc.documentElement); };
  try {
    let closed = 0;
    await mount(<ImageViewer images={STEPS} onClose={() => { closed += 1; }} />);
    assert.equal(current, null, 'never without being asked');
    await press('f');
    assert.equal(current, doc.documentElement);
    assert.equal(button('Full screen').getAttribute('aria-pressed'), 'true');
    await press('Escape');
    assert.deepEqual([current, closed], [null, 0]);
    await act(async () => { doc.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: 'Escape', bubbles: true, composed: true })); });
    await press('Escape');
    assert.equal(closed, 1);
    await press('f');
    await mount(null);
    assert.equal(current, null);
    let finish = () => {};
    page.requestFullscreen = () => new Promise((resolve) => { finish = () => { change(doc.documentElement); resolve(); }; });
    await mount(<ImageViewer images={STEPS} onClose={() => {}} />);
    await press('f');
    await mount(null);
    await act(async () => { finish(); });
    assert.equal(current, null, 'closed while the browser was still going full screen');
  } finally {
    delete page.requestFullscreen;
    for (const name of ['fullscreenEnabled', 'fullscreenElement', 'exitFullscreen']) Reflect.deleteProperty(doc, name);
  }
  await mount(<ImageViewer images={STEPS} onClose={() => {}} />);
  assert.equal(button('Full screen'), undefined, 'an iPhone has none to offer');
});

test('ImageViewer: a swipe follows the finger and changes the picture, a short one does not, and down closes', async (t) => {
  const restore = sized();
  t.after(restore);
  let closed = 0;
  await mount(<ImageViewer images={STEPS} onClose={() => { closed += 1; }} />);
  let time = 1000;
  const swipe = async (dx: number, dy: number, ms: number) => {
    const picture = doc.querySelector('.nui-viewer-image')!;
    const touch = { id: 7, touch: true };
    await pointer(picture, 'pointerdown', 200, 150, { ...touch, at: time });
    await pointer(picture, 'pointermove', 200 + dx, 150 + dy, { ...touch, at: time + ms / 2 });
    const followed = picture.parentElement!.style.transform;
    await pointer(picture, 'pointerup', 200 + dx, 150 + dy, { ...touch, at: time + ms });
    time += 5000;
    return followed;
  };
  assert.match(await swipe(-60, 10, 900), /\+ -60px\)\) translateY\(0px\)/, 'the picture moves with the finger');
  assert.equal(shown(), 'https://cdn.test/m1.png', 'short and slow: it comes back');
  await swipe(-60, 10, 90);
  assert.equal(shown(), 'https://cdn.test/m2.png', 'a flick is enough');
  await swipe(-200, 0, 300);
  assert.equal(shown(), 'https://cdn.test/m2.png', 'the last one stays');
  await swipe(100, 0, 900);
  assert.equal(shown(), 'https://cdn.test/m1.png');
  await swipe(0, 60, 900);
  assert.equal(closed, 0);
  await swipe(0, 140, 900);
  assert.equal(closed, 1);
});

test('ImageViewer: a trackpad pinches at the pointer, pans a zoomed picture, and changes picture once per swipe', async (t) => {
  const restore = sized();
  t.after(restore);
  await mount(<ImageViewer images={[...twoImages, { src: 'https://cdn.test/c.png' }]} onClose={() => {}} />);
  const stage = doc.querySelector('.nui-viewer-stage')!;
  const wheel = async (init: WheelEventInit, at: number) => {
    const event = new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
    Object.defineProperty(event, 'timeStamp', { value: at });
    await act(async () => { stage.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  for (const at of [1000, 1016, 1032, 1048]) await wheel({ deltaX: 40 }, at);
  assert.equal(shown(), 'https://cdn.test/b.png', 'one swipe, one picture');
  await wheel({ deltaX: 70 }, 2000);
  assert.equal(shown(), 'https://cdn.test/c.png');
  await wheel({ deltaY: 300 }, 3000);
  assert.equal(doc.querySelector('.nui-viewer-zoom')?.textContent, 'Fit', 'a plain scroll is not a zoom');
  assert.equal(await wheel({ deltaY: -50, ctrlKey: true }, 4000), true, 'the page under it never zooms');
  assert.equal(doc.querySelector('.nui-viewer-zoom')?.textContent, '165%');
  await wheel({ deltaX: 10, deltaY: 20 }, 5000);
  assert.match(doc.querySelector<HTMLElement>('.nui-viewer-image')!.style.transform, /translate\(-10px, -20px\)/);
});

test('ImageViewer: a picture already on the page shows at once, until its own copy has arrived', async (t) => {
  const painted: unknown[] = [];
  const canvas = dom.window.HTMLCanvasElement.prototype as unknown as { getContext: unknown };
  t.mock.method(canvas as { getContext: () => unknown }, 'getContext', () => ({ drawImage: (image: unknown) => painted.push(image) }));
  function Page() {
    const ready = (node: HTMLImageElement | null) => { node && Object.defineProperties(node, { complete: { value: true }, naturalWidth: { value: 400 }, naturalHeight: { value: 300 } }); };
    return <><img id="reply" ref={ready} src="https://cdn.test/a.png" alt="" /><ImageViewer images={twoImages} onClose={() => {}} /></>;
  }
  await mount(<Page />);
  const copies = () => [...doc.querySelectorAll<HTMLCanvasElement>('.nui-viewer-pane canvas:not([hidden])')];
  assert.deepEqual(painted, [doc.getElementById('reply')], 'only the picture the page has');
  assert.deepEqual(copies().map((copy) => [copy.width, copy.height, copy.style.maxWidth]), [[400, 300, '800px']]);
  await act(async () => { doc.querySelector('.nui-viewer-image')!.dispatchEvent(new dom.window.Event('load')); });
  assert.equal(copies().length, 0);
});

test('ImageViewer: a picture that fails says so and can be tried again', async () => {
  await mount(<ImageViewer images={twoImages} onClose={() => {}} />, 'fr');
  await act(async () => { doc.querySelector('.nui-viewer-image')!.dispatchEvent(new dom.window.Event('error')); });
  assert.equal(doc.querySelector('.nui-viewer [role="alert"] p')?.textContent, 'Impossible de charger cette image.');
  assert.equal(doc.querySelector('.nui-viewer-zoom'), null);
  await act(async () => { button('Réessayer').click(); });
  assert.equal(shown(), 'https://cdn.test/a.png');
});

test('ImageViewer: a recording plays in place, without sound', async () => {
  await mount(<ImageViewer images={[{ src: 'https://cdn.test/demo.mp4', alt: 'Demo', video: true }]} onClose={() => {}} />);
  const video = doc.querySelector<HTMLVideoElement>('video.nui-viewer-image')!;
  assert.equal(video.getAttribute('src'), 'https://cdn.test/demo.mp4');
  assert.ok(video.controls && video.muted);
});

test('parentGalleryHost: pictures leave their frame only on a press in it', async (t) => {
  const sent: Array<Record<string, unknown>> = [];
  t.mock.method(dom.window, 'postMessage', (data: Record<string, unknown>) => { sent.push(data); });
  const saved = Object.getOwnPropertyDescriptor(navigator, 'userActivation');
  const press = { isActive: false };
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: press });
  try {
    const host = parentGalleryHost('https://app.test');
    let refused = 0;
    const events = { onClose: () => {}, onRefused: () => { refused += 1; } };
    host(STEPS, 1, events)();
    assert.deepEqual([sent.length, refused], [0, 1], 'opened on its own: it stays in the frame');
    press.isActive = true;
    const take = host(STEPS, 1, events);
    assert.deepEqual([sent[0].type, sent[0].index, (sent[0].images as unknown[]).length, refused], ['notis:gallery', 1, 4, 1]);
    take();
    assert.equal(sent[1].images, null);
  } finally {
    if (saved) Object.defineProperty(navigator, 'userActivation', saved);
    else Reflect.deleteProperty(navigator, 'userActivation');
  }
});

test('ImageViewer in a view with a gallery host: hands over the pictures, comes back on the last one, opens here when refused', async () => {
  const asked: Array<{ count: number; index: number; events: GalleryHostEvents }> = [];
  let taken = 0;
  setGalleryHost((images, index, events) => { asked.push({ count: images.length, index, events }); return () => { taken += 1; }; });
  try {
    const log: string[] = [];
    const viewer = <ImageViewer images={STEPS} initialIndex={2} onIndexChange={(at) => log.push(`at ${at}`)} onClose={() => log.push('closed')} />;
    await mount(viewer);
    assert.equal(doc.querySelector('.nui-viewer'), null);
    assert.deepEqual([asked[0].count, asked[0].index], [4, 2]);
    await act(async () => { asked[0].events.onClose(3); });
    assert.deepEqual(log, ['at 3', 'closed']);
    await act(async () => { asked[0].events.onRefused(); });
    assert.equal(shown(), 'https://cdn.test/d1.png', 'refused: the page shows it itself');
    assert.equal(taken, 1);
    await mount(<ImageViewer images={STEPS} actions={() => <i />} onClose={() => {}} />);
    assert.equal(asked.length, 1, 'extra buttons need this page');
    await mount(<ImageViewer images={STEPS} actions={() => <i data-testid="share" />} sharedActions onClose={() => {}} />);
    assert.equal(asked.length, 2, 'unless the page around has them too');
    await act(async () => { asked[1].events.onRefused(); });
    assert.ok(doc.querySelector('.nui-viewer [data-testid="share"]'), 'and they are here when it opens here');
  } finally { setGalleryHost(null); }
});
