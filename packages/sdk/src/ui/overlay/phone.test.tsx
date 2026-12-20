import { dom } from '../testDom';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { KeyboardEngine, KeyboardEngineCore } from '../engine';
import { Menu } from './Menu';
import { Popover } from './Popover';
import { LAYER_ROOT_ATTRIBUTE } from './layerRoot';
import {
  PHONE_MEDIA_QUERY, PHONE_MENU_MAX_ITEMS, isPhoneViewport, menuPresentation, phonePanelStyle, popoverPresentation, zoomOrigin,
} from './phone';

const doc = dom.window.document;
const win = dom.window as unknown as { matchMedia?: (query: string) => unknown };
const toolkitCss = readFileSync(new URL('../toolkit.css', import.meta.url), 'utf8');

/** A phone (390px) or a desktop viewport, as `matchMedia` answers the phone query. */
function viewport(kind: 'phone' | 'desktop') {
  win.matchMedia = (query: string) => ({
    matches: kind === 'phone' && query === PHONE_MEDIA_QUERY, media: query, addEventListener() {}, removeEventListener() {},
  });
}

let root: Root | null = null;

async function mountInShadow(node: ReactNode) {
  if (root) await act(async () => { root!.unmount(); });
  doc.body.innerHTML = '<div id="host"></div>';
  const shadow = doc.getElementById('host')!.attachShadow({ mode: 'open' });
  const app = doc.createElement('div');
  app.setAttribute('data-notis-app-root', '');
  shadow.appendChild(app);
  const mountPoint = doc.createElement('div');
  app.appendChild(mountPoint);
  root = createRoot(mountPoint);
  const engine = new KeyboardEngineCore();
  await act(async () => {
    root!.render(<KeyboardEngine host="preview" locale="en" platform="mac" engine={engine} document={doc} strict>{node}</KeyboardEngine>);
  });
  return { shadow, app };
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, composed: true, button: 0 }));
  });
}

/**
 * A tap on `element`: pointer down and mouse down, then the up events and the click on `release`, what is under the
 * finger then (the page body once the element is gone).
 */
async function tap(element: Element, release?: Element) {
  const init = { bubbles: true, cancelable: true, composed: true, button: 0 };
  await act(async () => {
    element.dispatchEvent(new dom.window.MouseEvent('pointerdown', init));
    element.dispatchEvent(new dom.window.MouseEvent('mousedown', init));
  });
  const up = release ?? (element.isConnected ? element : doc.body);
  await act(async () => {
    up.dispatchEvent(new dom.window.MouseEvent('pointerup', init));
    up.dispatchEvent(new dom.window.MouseEvent('mouseup', init));
    up.dispatchEvent(new dom.window.MouseEvent('click', init));
  });
}

function RowMenu({ count = 3, withField = false }: { count?: number; withField?: boolean }) {
  return (
    <Menu label="Row actions" trigger={<button type="button" id="trigger">More</button>}>
      {withField ? <input id="menu-field" aria-label="Filter" /> : null}
      {Array.from({ length: count }, (_, index) => (
        <Menu.Item key={index} keys={index === 0 ? 'e' : undefined} tone={index === count - 1 ? 'danger' : 'default'}
          onSelect={() => {}}>{`Item ${index + 1}`}</Menu.Item>
      ))}
    </Menu>
  );
}

const menuOf = (shadow: ShadowRoot) => shadow.querySelector<HTMLElement>('[role="menu"]');

test('phone presentation helper: phone width, card or sheet, popover mode, zoom origin', () => {
  viewport('phone');
  assert.equal(isPhoneViewport(win as Window), true);
  viewport('desktop');
  assert.equal(isPhoneViewport(win as Window), false);
  assert.equal(isPhoneViewport(undefined), false, 'no window: never a phone');
  assert.equal(isPhoneViewport({ matchMedia: () => { throw new Error('nope'); } } as unknown as Window), false);

  assert.equal(menuPresentation(false, { items: 30, hasField: true }), null, 'desktop keeps the dropdown');
  assert.equal(menuPresentation(true, { items: PHONE_MENU_MAX_ITEMS }), 'menu', 'seven items: a card');
  assert.equal(menuPresentation(true, { items: PHONE_MENU_MAX_ITEMS + 1 }), 'sheet', 'eight items: a sheet');
  assert.equal(menuPresentation(true, { items: 2, hasField: true }), 'sheet', 'a text field: a sheet');
  assert.equal(menuPresentation(true, { items: 2, sub: true }), 'sheet', 'a submenu: a sheet');

  assert.equal(popoverPresentation(true), 'sheet');
  assert.equal(popoverPresentation(true, 'anchored'), null);
  assert.equal(popoverPresentation(false), null);

  assert.equal(zoomOrigin('bottom', 'start'), 'left top');
  assert.equal(zoomOrigin('bottom', 'end'), 'right top');
  assert.equal(zoomOrigin('top', 'center'), 'center bottom');
  assert.equal(zoomOrigin('right', 'start'), 'left top');
  const floating = { top: 40, left: 12 };
  assert.deepEqual(phonePanelStyle('sheet', floating, 'bottom', 'start'), {}, 'a sheet takes no top/left');
  assert.deepEqual(phonePanelStyle('menu', floating, 'bottom', 'end'), { top: 40, left: 12, transformOrigin: 'right top' });
  assert.equal(phonePanelStyle(null, floating, 'bottom', 'start'), floating, 'desktop: the floating style as is');
});

test('a short menu on a phone is a card over a veil in the same layer root; keycaps are hidden by the phone rules', async () => {
  viewport('phone');
  const { shadow } = await mountInShadow(<RowMenu count={3} />);
  await click(shadow.getElementById('trigger')!);
  const menu = menuOf(shadow)!;
  assert.equal(menu.getAttribute('data-nui-phone'), 'menu');
  assert.ok(menu.style.top !== '' && menu.style.left !== '', 'the card stays at its trigger');
  assert.equal(menu.style.transformOrigin, 'left top', 'it zooms out of the trigger');
  const veil = shadow.querySelector<HTMLElement>('[data-nui-phone-veil]')!;
  assert.ok(veil, 'a veil behind the card');
  assert.equal(veil.getAttribute('data-nui-phone-veil'), 'menu');
  assert.equal(veil.parentElement, menu.parentElement, 'in the Space layer root, not the page body');
  assert.ok(veil.parentElement!.hasAttribute(LAYER_ROOT_ATTRIBUTE));
  assert.equal(doc.body.querySelector('[data-nui-phone-veil]'), null);
  assert.ok(menu.querySelector('.nui-menu-keys'), 'the keycap is still drawn (keys work on an attached keyboard)');
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone\] :is\(\.nui-menu-keys, \.nui-menu-hint\) \{ display: none; \}/,
    'and hidden on a phone');
});

test('a long menu, or one with a text field, is a sheet on a phone with no top/left', async () => {
  viewport('phone');
  const { shadow } = await mountInShadow(<RowMenu count={PHONE_MENU_MAX_ITEMS + 1} />);
  await click(shadow.getElementById('trigger')!);
  let menu = menuOf(shadow)!;
  assert.equal(menu.getAttribute('data-nui-phone'), 'sheet');
  assert.equal(menu.style.top, '');
  assert.equal(menu.style.left, '');
  assert.equal(shadow.querySelector('[data-nui-phone-veil]')!.getAttribute('data-nui-phone-veil'), 'sheet');

  const field = await mountInShadow(<RowMenu count={2} withField />);
  await click(field.shadow.getElementById('trigger')!);
  menu = menuOf(field.shadow)!;
  assert.equal(menu.getAttribute('data-nui-phone'), 'sheet', 'a text field makes it a sheet');
});

test('a tap on the menu veil closes only the menu, and nothing under it gets the tap', async () => {
  viewport('phone');
  let underneath = 0;
  let outsidePresses = 0;
  const { shadow } = await mountInShadow(
    <>
      <button type="button" id="under" onClick={() => { underneath += 1; }}>Under</button>
      <Popover label="Filters" trigger={<button type="button" id="open">Filters</button>}
        content={<RowMenu count={2} />} />
    </>,
  );
  const onDocPress = () => { outsidePresses += 1; };
  doc.addEventListener('pointerdown', onDocPress, true);
  try {
    await click(shadow.getElementById('open')!);
    assert.equal(shadow.querySelector('.nui-popover')!.getAttribute('data-nui-phone'), 'sheet');
    await click(shadow.getElementById('trigger')!);
    assert.ok(menuOf(shadow), 'the menu opened over the popover sheet');
    const veil = shadow.querySelector<HTMLElement>('[data-nui-phone-veil="menu"]')!;
    await tap(veil, shadow.getElementById('under')!);
    assert.equal(menuOf(shadow), null, 'the menu closed');
    assert.ok(shadow.querySelector('.nui-popover'), 'the popover under it stays open');
    assert.equal(underneath, 0, 'the click that followed was swallowed');
    assert.equal(outsidePresses, 0, 'the press never reached the page');
    assert.equal(shadow.getElementById('trigger')!.getAttribute('aria-expanded'), 'false');
  } finally {
    doc.removeEventListener('pointerdown', onDocPress, true);
  }
  await tap(shadow.getElementById('under')!);
  assert.equal(underneath, 1, 'the next tap reaches the page again');
});

test('a submenu on a phone opens as a sheet; its scrim closes the submenu only', async () => {
  viewport('phone');
  const { shadow } = await mountInShadow(
    <Menu label="Row actions" trigger={<button type="button" id="trigger">More</button>}>
      <Menu.Item onSelect={() => {}}>Rename</Menu.Item>
      <Menu.Sub label="Move to">
        <Menu.Item onSelect={() => {}}>Inbox</Menu.Item>
        <Menu.Item onSelect={() => {}}>Archive</Menu.Item>
      </Menu.Sub>
    </Menu>,
  );
  await click(shadow.getElementById('trigger')!);
  const sub = [...shadow.querySelectorAll<HTMLElement>('[aria-haspopup="menu"]')].find((item) => item.textContent?.includes('Move to'))!;
  await click(sub);
  const panels = [...shadow.querySelectorAll<HTMLElement>('[role="menu"]')];
  assert.equal(panels.length, 2);
  assert.deepEqual(panels.map((panel) => panel.getAttribute('data-nui-phone')), ['menu', 'sheet']);
  const scrim = [...shadow.querySelectorAll<HTMLElement>('[data-nui-phone-veil]')].at(-1)!;
  assert.equal(scrim.getAttribute('data-nui-phone-veil'), 'sheet');
  await tap(scrim);
  assert.equal(shadow.querySelectorAll('[role="menu"]').length, 1, 'the submenu closed, the menu stays');
});

test('a popover on a phone is a sheet over a scrim; phone="anchored" keeps its placement', async () => {
  viewport('phone');
  const { shadow } = await mountInShadow(
    <>
      <Popover label="Sheet" trigger={<button type="button" id="sheet">Sheet</button>} content={<p>Body</p>} />
      <Popover phone="anchored" label="Anchored" trigger={<button type="button" id="anchored">Anchored</button>}
        content={<p>Body</p>} />
    </>,
  );
  await click(shadow.getElementById('sheet')!);
  let panel = shadow.querySelector<HTMLElement>('.nui-popover')!;
  assert.equal(panel.getAttribute('data-nui-phone'), 'sheet');
  assert.equal(panel.style.top, '');
  assert.equal(panel.style.left, '');
  const scrim = shadow.querySelector<HTMLElement>('[data-nui-phone-veil="sheet"]')!;
  assert.equal(scrim.parentElement, panel.parentElement);
  await tap(scrim);
  assert.equal(shadow.querySelector('.nui-popover'), null, 'a tap on the scrim closes it');

  await click(shadow.getElementById('anchored')!);
  panel = shadow.querySelector<HTMLElement>('.nui-popover')!;
  assert.equal(panel.hasAttribute('data-nui-phone'), false);
  assert.ok(panel.style.top !== '' && panel.style.left !== '', 'placed at its trigger as on desktop');
  assert.equal(shadow.querySelector('[data-nui-phone-veil]'), null, 'no scrim');
});

test('a phone sheet with a search field opens without focusing it, and stops under the Space\'s top edge and the keyboard', async () => {
  viewport('phone');
  const view = dom.window as unknown as { innerWidth: number; innerHeight: number };
  const size = { width: view.innerWidth, height: view.innerHeight };
  Object.defineProperty(dom.window, 'innerWidth', { value: 390, configurable: true });
  Object.defineProperty(dom.window, 'innerHeight', { value: 844, configurable: true });
  const visual = Object.assign(new dom.window.EventTarget(), { width: 390, height: 500, offsetTop: 0, offsetLeft: 0 });
  Object.defineProperty(dom.window, 'visualViewport', { value: visual, configurable: true });
  try {
    const { shadow } = await mountInShadow(
      <Popover label="Labels" trigger={<button type="button" id="labels">Labels</button>}
        content={<div><input id="search" aria-label="Search" /><button type="button">work</button></div>} />,
    );
    const host = doc.getElementById('host')!;
    host.getBoundingClientRect = () => ({ left: 0, top: 216, right: 390, bottom: 844, width: 390, height: 628, x: 0, y: 216,
      toJSON() {} }) as DOMRect;
    await click(shadow.getElementById('labels')!);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
    const panel = shadow.querySelector<HTMLElement>('.nui-popover')!;
    assert.equal(panel.getAttribute('data-nui-phone'), 'sheet');
    assert.notEqual(shadow.activeElement, shadow.getElementById('search'), 'the search field waits for a tap: no keyboard');
    assert.equal(shadow.activeElement, panel, 'the sheet itself takes focus');
    // bottom 844 - 344 (keyboard) - 8 = 492; top 216 (the Space's top edge) + 8 = 224.
    assert.equal(panel.style.getPropertyValue('--nui-phone-maxh'), '268px');
    assert.match(toolkitCss, /\.nui-popover\[data-nui-phone="sheet"\] \{[^}]*min\(80dvh, var\(--nui-phone-maxh,/);
    assert.match(toolkitCss, /\.nui-menu\[data-nui-phone="sheet"\] \{[^}]*min\(70dvh, var\(--nui-phone-maxh,/);
  } finally {
    Object.defineProperty(dom.window, 'innerWidth', { value: size.width, configurable: true });
    Object.defineProperty(dom.window, 'innerHeight', { value: size.height, configurable: true });
    Object.defineProperty(dom.window, 'visualViewport', { value: undefined, configurable: true });
  }
});

test('a phone panel keeps its shape while open when the viewport turns wide', async () => {
  viewport('phone');
  const { shadow } = await mountInShadow(<RowMenu count={3} />);
  await click(shadow.getElementById('trigger')!);
  viewport('desktop');
  const item = shadow.querySelector<HTMLElement>('[role="menuitem"]')!;
  await act(async () => { item.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, composed: true })); });
  assert.equal(menuOf(shadow)!.getAttribute('data-nui-phone'), 'menu', 'latched while open');
  await act(async () => { item.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true })); });
  await click(shadow.getElementById('trigger')!);
  assert.equal(menuOf(shadow)!.hasAttribute('data-nui-phone'), false, 'read again on the next open');
});

test('a phone menu counts its disabled rows and keeps its shape while open when rows turn on or arrive', async () => {
  viewport('phone');
  const disabled = await mountInShadow(
    <Menu label="Options" trigger={<button type="button" id="trigger">More</button>}>
      {Array.from({ length: PHONE_MENU_MAX_ITEMS + 1 }, (_, index) => (
        <Menu.Item key={index} disabled={index > 2} onSelect={() => {}}>{`Option ${index + 1}`}</Menu.Item>
      ))}
    </Menu>,
  );
  await click(disabled.shadow.getElementById('trigger')!);
  assert.equal(menuOf(disabled.shadow)!.getAttribute('data-nui-phone'), 'sheet', 'eight rows, five of them disabled: a sheet');

  let grow: () => void = () => {};
  function Growing() {
    const [count, setCount] = useState(3);
    grow = () => setCount(PHONE_MENU_MAX_ITEMS + 2);
    return (
      <Menu label="Options" trigger={<button type="button" id="trigger">More</button>}>
        {Array.from({ length: count }, (_, index) => <Menu.Item key={index} onSelect={() => {}}>{`Option ${index + 1}`}</Menu.Item>)}
      </Menu>
    );
  }
  const growing = await mountInShadow(<Growing />);
  await click(growing.shadow.getElementById('trigger')!);
  assert.equal(menuOf(growing.shadow)!.getAttribute('data-nui-phone'), 'menu');
  await act(async () => { grow(); });
  assert.equal(menuOf(growing.shadow)!.querySelectorAll('[role="menuitem"]').length, PHONE_MENU_MAX_ITEMS + 2);
  assert.equal(menuOf(growing.shadow)!.getAttribute('data-nui-phone'), 'menu', 'still the card it opened as');
});

test('a phone sheet and its veil cover the screen even inside a transformed ancestor, and rise above the keyboard', async () => {
  viewport('phone');
  const view = dom.window as unknown as { innerWidth: number; innerHeight: number; visualViewport?: unknown };
  const size = { width: view.innerWidth, height: view.innerHeight };
  Object.defineProperty(dom.window, 'innerWidth', { value: 390, configurable: true });
  Object.defineProperty(dom.window, 'innerHeight', { value: 844, configurable: true });
  const visual = Object.assign(new dom.window.EventTarget(), { width: 390, height: 500, offsetTop: 0, offsetLeft: 0 });
  Object.defineProperty(dom.window, 'visualViewport', { value: visual, configurable: true });
  try {
    const { shadow } = await mountInShadow(<RowMenu count={PHONE_MENU_MAX_ITEMS + 1} />);
    const host = doc.getElementById('host')!;
    host.style.transform = 'translateX(0px)';
    host.getBoundingClientRect = () => ({ left: 20, top: 100, right: 370, bottom: 600, width: 350, height: 500, x: 20, y: 100,
      toJSON() {} }) as DOMRect;
    Object.defineProperty(host, 'clientWidth', { value: 350, configurable: true });
    Object.defineProperty(host, 'clientHeight', { value: 500, configurable: true });
    await click(shadow.getElementById('trigger')!);
    const menu = menuOf(shadow)!;
    assert.equal(menu.getAttribute('data-nui-phone'), 'sheet');
    assert.equal(menu.style.getPropertyValue('--nui-phone-dl'), '-20px', 'moved back to the screen\'s left edge');
    assert.equal(menu.style.getPropertyValue('--nui-phone-dr'), '-20px', 'and to its right edge');
    assert.equal(menu.style.getPropertyValue('--nui-phone-db'), '-244px', 'and to its bottom');
    assert.equal(menu.style.getPropertyValue('--nui-phone-kb'), '344px', 'above the keyboard');
    const veil = shadow.querySelector<HTMLElement>('[data-nui-phone-veil]')!;
    assert.equal(veil.style.left, '-20px');
    assert.equal(veil.style.top, '-100px');
    assert.equal(veil.style.width, '390px');
    assert.equal(veil.style.height, '844px');
    assert.match(toolkitCss, /bottom: calc\(max\(8px, env\(safe-area-inset-bottom\)\) \+ var\(--nui-phone-db, 0px\) \+ var\(--nui-phone-kb, 0px\)\)/);
  } finally {
    Object.defineProperty(dom.window, 'innerWidth', { value: size.width, configurable: true });
    Object.defineProperty(dom.window, 'innerHeight', { value: size.height, configurable: true });
    Object.defineProperty(dom.window, 'visualViewport', { value: undefined, configurable: true });
  }
});

test('in the Notis app a phone sheet rises above the keyboard from the room the Portal committed, not the full-height web view', async () => {
  viewport('phone');
  const view = dom.window as unknown as { innerWidth: number; innerHeight: number };
  const size = { width: view.innerWidth, height: view.innerHeight };
  const root = doc.documentElement;
  Object.defineProperty(dom.window, 'innerWidth', { value: 390, configurable: true });
  Object.defineProperty(dom.window, 'innerHeight', { value: 828, configurable: true });
  // The shell keeps the web view the window's height under the keyboard: the visual viewport never shrinks.
  const visual = Object.assign(new dom.window.EventTarget(), { width: 390, height: 828, offsetTop: 0, offsetLeft: 0 });
  Object.defineProperty(dom.window, 'visualViewport', { value: visual, configurable: true });
  Object.defineProperty(dom.window, 'notisNative', { value: { keyboard: { setPageRides: async () => null } }, configurable: true });
  try {
    const { shadow } = await mountInShadow(<RowMenu count={PHONE_MENU_MAX_ITEMS + 1} />);
    const host = doc.getElementById('host')!;
    host.getBoundingClientRect = () => ({ left: 0, top: 0, right: 390, bottom: 828, width: 390, height: 828, x: 0, y: 0,
      toJSON() {} }) as DOMRect;
    await click(shadow.getElementById('trigger')!);
    const menu = menuOf(shadow)!;
    assert.equal(menu.getAttribute('data-nui-phone'), 'sheet');
    assert.equal(menu.style.getPropertyValue('--nui-phone-kb'), '', 'keyboard closed: the full room');
    assert.equal(menu.style.getPropertyValue('--nui-phone-maxh'), '812px');
    // The keyboard rises: only the Portal's committed room changes (828 - 320).
    await act(async () => { root.style.setProperty('--notis-viewport-height', '508px'); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(menu.style.getPropertyValue('--nui-phone-kb'), '320px', 'above the keyboard the web view does not report');
    // The 508px room less the 8px margins above and below the sheet.
    assert.equal(menu.style.getPropertyValue('--nui-phone-maxh'), '492px');
    // A room no shorter than the web view (a stale value) is the whole screen.
    await act(async () => { root.style.setProperty('--notis-viewport-height', '900px'); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(menu.style.getPropertyValue('--nui-phone-kb'), '');
  } finally {
    root.style.removeProperty('--notis-viewport-height');
    Reflect.deleteProperty(dom.window, 'notisNative');
    Object.defineProperty(dom.window, 'innerWidth', { value: size.width, configurable: true });
    Object.defineProperty(dom.window, 'innerHeight', { value: size.height, configurable: true });
    Object.defineProperty(dom.window, 'visualViewport', { value: undefined, configurable: true });
  }
});

test('in a browser a phone sheet follows the visual viewport, whatever room a Portal variable holds', async () => {
  viewport('phone');
  const view = dom.window as unknown as { innerWidth: number; innerHeight: number };
  const size = { width: view.innerWidth, height: view.innerHeight };
  const root = doc.documentElement;
  Object.defineProperty(dom.window, 'innerWidth', { value: 390, configurable: true });
  Object.defineProperty(dom.window, 'innerHeight', { value: 844, configurable: true });
  const visual = Object.assign(new dom.window.EventTarget(), { width: 390, height: 500, offsetTop: 0, offsetLeft: 0 });
  Object.defineProperty(dom.window, 'visualViewport', { value: visual, configurable: true });
  root.style.setProperty('--notis-viewport-height', '300px');
  try {
    const { shadow } = await mountInShadow(<RowMenu count={PHONE_MENU_MAX_ITEMS + 1} />);
    await click(shadow.getElementById('trigger')!);
    assert.equal(menuOf(shadow)!.style.getPropertyValue('--nui-phone-kb'), '344px');
  } finally {
    root.style.removeProperty('--notis-viewport-height');
    Object.defineProperty(dom.window, 'innerWidth', { value: size.width, configurable: true });
    Object.defineProperty(dom.window, 'innerHeight', { value: size.height, configurable: true });
    Object.defineProperty(dom.window, 'visualViewport', { value: undefined, configurable: true });
  }
});

test('on a touch screen a row\'s More button shows at rest, so iOS opens its menu on the first tap; sheets stop under the top bar', () => {
  assert.match(toolkitCss, /@media \(hover: none\) \{ \.nui-row-more \{ opacity: 1; \} \}/);
  const hoverReveal = toolkitCss.indexOf('.nui-row:hover .nui-row-more');
  const touchRule = toolkitCss.indexOf('@media (hover: none) { .nui-row-more');
  assert.ok(hoverReveal > 0 && touchRule > hoverReveal, 'the touch rule follows the hover reveal');
  assert.match(toolkitCss, /\.nui-popover\[data-nui-phone="sheet"\] \{[^}]*var\(--nui-phone-kb, 0px\) - var\(--notis-phone-top-inset, 0px\)/);
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone="sheet"\] \{[^}]*var\(--nui-phone-kb, 0px\) - var\(--notis-phone-top-inset, 0px\)/);
});

test('desktop: menus and popovers carry no phone attribute and draw no veil', async () => {
  for (const kind of ['desktop', 'none'] as const) {
    if (kind === 'desktop') viewport('desktop');
    else win.matchMedia = undefined;
    const { shadow } = await mountInShadow(
      <>
        <RowMenu count={PHONE_MENU_MAX_ITEMS + 3} />
        <Popover label="Filters" trigger={<button type="button" id="open">Filters</button>} content={<p>Body</p>} />
      </>,
    );
    await click(shadow.getElementById('trigger')!);
    const menu = menuOf(shadow)!;
    assert.equal(menu.hasAttribute('data-nui-phone'), false, kind);
    assert.equal(menu.style.transformOrigin, '', kind);
    assert.ok(menu.style.top !== '', kind);
    await act(async () => { menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true })); });
    await click(shadow.getElementById('open')!);
    assert.equal(shadow.querySelector('.nui-popover')!.hasAttribute('data-nui-phone'), false, kind);
    assert.equal(shadow.querySelector('[data-nui-phone-veil]'), null, kind);
  }
});

test('a phone menu is the Portal\'s one iOS 26 menu: name first, glyph trailing, 22px glass card, 16px highlight, 8px group band', () => {
  // The card and the held-row menu share the Portal's menu radius and Liquid Glass rim (globals.css --notis-glass-rim).
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone="menu"\] \{[^}]*padding: 6px; border-radius: var\(--notis-menu-radius, 22px\);/);
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone="menu"\] \{[^}]*box-shadow: inset 0 1px 0 hsl\(0 0% 100% \/ \.55\), inset 0 0 0 \.5px hsl\(0 0% 0% \/ \.06\)/);
  assert.match(toolkitCss, /\.nui-menu\[data-nui-lift\] \{[^}]*padding: 6px; border-radius: var\(--notis-menu-radius, 22px\);/);
  assert.doesNotMatch(toolkitCss, /\.nui-menu\[data-nui-lift\] \.nui-menu-item \{/, 'the held menu\'s rows are the phone card\'s, not their own');
  // The name first and whatever icon the item was given at the trailing edge; only a check leads, a caret ends.
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone\] \.nui-menu-item > \.nui-menu-label \{ order: 1; flex: 1; \}/);
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone\] \.nui-menu-item > :not\(\.nui-menu-label, \.nui-menu-keys, \.nui-menu-check, \.nui-menu-caret\) \{ order: 2; margin-left: auto; flex-shrink: 0; \}/);
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone\] \.nui-menu-item > \.nui-menu-check \{ order: 0; margin-left: 0; \}/);
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone\] \.nui-menu-item \{ border-radius: 16px; \}/);
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone\] \.nui-menu-sep \{ height: 8px; margin: 6px -6px; border: 0; background: hsl\(var\(--foreground\) \/ \.06\); \}/);
  // The dimmed list behind a held row stays crisp (no backdrop blur) in both light and dark themes.
  assert.match(toolkitCss, /\.nui-lift-pane \{ position: absolute; background: rgb\(0 0 0 \/ \.12\); \}/);
  assert.doesNotMatch(toolkitCss, /\.nui-lift-pane \{[^}]*backdrop-filter/);
  assert.match(toolkitCss, /:is\(\.dark, \[data-notis-theme="dark"\]\) \.nui-lift-pane, :host\(\[data-notis-theme="dark"\]\) \.nui-lift-pane \{ background: rgb\(0 0 0 \/ \.4\); \}/);
});

test('on a touch screen a row tag\'s x keeps its look and takes a 32px finger target', () => {
  assert.match(toolkitCss, /@media \(pointer: coarse\) \{ \.nui-row-tag-x \{ position: relative; \} \.nui-row-tag-x::after \{ content: ""; position: absolute; inset: -7px; \} \}/);
  // The tags clip their overflow, so they keep room for that area inside their own box (4px above and below a 24px tag,
  // 6px past the last x, 8px between tags and wrapped lines): no x's area is clipped or overlaps a neighbour's.
  const tags = toolkitCss.match(/@media \(pointer: coarse\) \{\n {2}\.nui-row-tags:has\(\.nui-row-tag-x\) \{[^}]*\}/)?.[0] ?? '';
  assert.match(tags, /gap: 8px;/);
  assert.match(tags, /padding-top: 4px; padding-right: 6px; padding-bottom: 4px;/);
  assert.match(tags, /margin-top: -4px; margin-bottom: -4px;/);
  assert.doesNotMatch(tags, /padding-left|padding: /, 'the wrapped line keeps its 32px indent');
});

test('a phone menu sheet keeps its 6px side padding (only its top and bottom are set again)', () => {
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone="sheet"\] \{ padding-left: 6px; padding-right: 6px; \}/);
  assert.doesNotMatch(toolkitCss, /\.nui-menu\[data-nui-phone="sheet"\] \{ max-height:[^}]*padding: 6px 0;/);
  assert.match(toolkitCss, /\.nui-menu\[data-nui-phone="sheet"\] \{ max-height:[^}]*padding-top: 6px; padding-bottom: 6px; \}/);
});

test('a lifted menu goes inert, fades each pane, and releases the held row after the card exits', async () => {
  viewport('phone');
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const proto = dom.window.HTMLElement.prototype;
  const previous = proto.animate;
  const targets: HTMLElement[] = [];
  proto.animate = function (_, timing) {
    targets.push(this);
    assert.equal((timing as KeyframeAnimationOptions).duration, 190);
    return { finished, cancel() {} } as unknown as Animation;
  };
  let released = 0;
  function Held() {
    const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
    const [held, setHeld] = useState(true);
    return <>
      <button ref={setAnchor} id="held">Row</button>
      {anchor && held && <Menu anchor={anchor} open lift onOpenChange={() => { released++; setHeld(false); }}>
        <Menu.Item>Choose</Menu.Item>
      </Menu>}
    </>;
  }
  try {
    const { shadow } = await mountInShadow(<Held />);
    const anchor = shadow.getElementById('held')!;
    const menu = menuOf(shadow)!;
    await click(menu.querySelector('button')!);
    assert.equal(menu.dataset.state, 'closing');
    assert.ok(menu.hasAttribute('inert'));
    assert.ok(shadow.querySelector('.nui-phone-veil')?.hasAttribute('inert'));
    assert.equal(targets.filter(el => el.classList.contains('nui-lift-pane')).length, 4);
    assert.equal(released, 0);
    await act(async () => finish());
    assert.equal(released, 1);
    assert.equal(menuOf(shadow), null);
    assert.equal(anchor.hasAttribute('data-nui-lifted'), false);
  } finally {
    proto.animate = previous;
    if (root) await act(async () => root!.unmount());
    root = null;
  }
});
