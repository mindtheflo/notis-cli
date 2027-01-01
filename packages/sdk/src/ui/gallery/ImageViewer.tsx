/**
 * The image viewer of every gallery (attachments, pictures of a reply, comments, the Store, a view's demo). It covers the
 * whole app, in the browser's top layer: above every bar, panel, chat and banner, wherever it was opened from.
 *
 * Mouse: click the picture to zoom at that point, drag to pan, click beside it to close. Trackpad: pinch to zoom, two
 * fingers to pan or to change picture. Touch: swipe, pinch, double tap, swipe down to close, tap to hide the controls.
 * Keys: arrows, Home, End, + - 0, F (the browser's full screen), Escape. Modal: focus moves in, Tab stays inside, and
 * focus returns on close.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { fillWords } from '../../words';
import { ESCAPE_PRIORITY } from '../engine/core';
import { fieldOwnsEscape, isTextEntry } from '../engine/dom';
import { useEscapeLayer, useToolkitLocale } from '../engine/hooks';
import { Icon } from '../icons';
import { findLayerRoot, usePinnedLayerRoot } from '../overlay/layerRoot';
import { cx, deepActiveElement, useIsoLayoutEffect, useLatest, useT } from '../util';
import { galleryHost, type GalleryHost } from './galleryHost';
import { GALLERY_WORDS } from './galleryWords';
import { FIT, clampView, isFit, useViewerGestures, zoomAt, type ViewerView } from './viewerGestures';

export interface ImageViewerImage {
  src: string;
  /** Alt text, also the download file name. */
  alt?: string;
  /** A line shown under the picture. */
  caption?: string;
  /** Pictures of the same set, for example "Mobile" and "Desktop": one set shows at a time, with a switch between them. */
  group?: string;
  /** `src` is a recording: it plays in place, without sound, with its own controls. */
  video?: boolean;
}

export type GalleryNoticeTone = 'success' | 'error';

export interface ImageViewerProps {
  images: readonly ImageViewerImage[];
  /** The image shown first. Default 0. */
  initialIndex?: number;
  onClose: () => void;
  /** Where the viewer mounts. Default: the pinned layer root, else the page body (inside a Space: its layer root). */
  container?: Element | DocumentFragment | null;
  /** Extra buttons placed first in the control bar for the current image (for example a share button). `say` shows a
   * message over the picture: one shown by the app would be under it. */
  actions?: (image: ImageViewerImage, index: number, say: (tone: GalleryNoticeTone, text: string) => void) => ReactNode;
  /** The page that draws the gallery of a framed page adds the same `actions` itself, so they do not keep the viewer here. */
  sharedActions?: boolean;
  /** Also told about copy and download outcomes. The viewer already says them over the picture. */
  onNotice?: (tone: GalleryNoticeTone, text: string) => void;
  /** Kept so older Spaces still compile: the viewer always covers the whole app. */
  fullScreen?: boolean;
  /** Called with the picture on screen, each time it changes. */
  onIndexChange?: (index: number) => void;
  className?: string;
}

/** What the zoom buttons and the + and - keys step through, from fit. A pinch goes anywhere between the ends. */
export const IMAGE_VIEWER_ZOOM_LEVELS = Object.freeze([1, 1.5, 2, 3, 4, 6, 8]);
const MAX_ZOOM = 8;
const NOTICE_MS = 2500;
const COPIED_MS = 1500;
/** Two taps closer than this are a double tap. */
const DOUBLE_TAP_MS = 260;

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), '
  + 'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(Math.max(index, 0), length - 1);
}

export function ImageViewer(props: ImageViewerProps) {
  // Read once: a viewer stays where it opened. Extra buttons only work in this page, so they keep the viewer here.
  const [host] = useState(() => ((props.actions && !props.sharedActions) || props.container ? null : galleryHost()));
  const [refused, setRefused] = useState(false);
  return host && !refused
    ? <HostedViewer {...props} host={host} onRefused={() => setRefused(true)} />
    : <PageViewer {...props} />;
}

function HostedViewer({ host, images, initialIndex = 0, onClose, onIndexChange, onRefused }:
  ImageViewerProps & { host: GalleryHost; onRefused: () => void }) {
  const latest = useLatest({ images, initialIndex, onClose, onIndexChange, onRefused });
  const hasImages = images.length > 0;
  useEffect(() => {
    if (!hasImages) return undefined;
    const now = latest.current;
    return host(now.images, clampIndex(now.initialIndex, now.images.length), {
      onClose: (index) => { latest.current.onIndexChange?.(index); latest.current.onClose(); },
      onRefused: () => latest.current.onRefused(),
    });
  }, [hasImages, host, latest]);
  return null;
}

function PageViewer({ container, ...props }: ImageViewerProps) {
  const pinned = usePinnedLayerRoot();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [target, setTarget] = useState<Element | DocumentFragment | null>(container ?? pinned ?? null);
  const hasImages = props.images.length > 0;

  useEffect(() => {
    if (container || pinned) { setTarget(container ?? pinned); return; }
    // Resolve only once the anchor is rendered: a viewer mounted empty must still find its Space when images arrive.
    if (!hasImages) { setTarget(null); return; }
    setTarget(findLayerRoot(anchorRef.current) ?? (typeof document === 'undefined' ? null : document.body));
  }, [container, pinned, hasImages]);

  if (!hasImages) return null;
  // The anchor finds the Space's shadow root (findLayerRoot) before the viewer portals out of the flow.
  if (!target) return <span ref={anchorRef} hidden />;
  return createPortal(<ImageViewerPanel {...props} />, target);
}

/** A small picture grows to twice its size at most: past that it is only blur. A drawing (SVG) has no such limit. */
function limitGrowth(element: HTMLElement, { naturalWidth, naturalHeight }: HTMLImageElement, src: string) {
  if (!naturalWidth || /^data:image\/svg|\.svg(?:$|\?)/.test(src)) return;
  element.style.maxWidth = `${naturalWidth * 2}px`;
  element.style.maxHeight = `${naturalHeight * 2}px`;
}

/**
 * The copy of a picture the page already shows, until the viewer's own has arrived: a file link leads to a new address
 * each time, so the browser downloads again what is on screen, which is seconds of black on a phone.
 */
function AlreadyShown({ src, style }: { src: string; style?: CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useIsoLayoutEffect(() => {
    const canvas = ref.current!;
    const roots = new Set([canvas.ownerDocument, canvas.getRootNode() as Document | ShadowRoot]);
    const shown = [...roots].flatMap((root) => [...root.querySelectorAll('img')])
      .find((image) => image.getAttribute('src') === src && image.complete && image.naturalWidth > 0);
    const paint = shown && canvas.getContext('2d');
    if (!paint) return;
    const scale = Math.min(1, 2048 / Math.max(shown.naturalWidth, shown.naturalHeight));
    canvas.width = Math.round(shown.naturalWidth * scale);
    canvas.height = Math.round(shown.naturalHeight * scale);
    limitGrowth(canvas, shown, src);
    paint.drawImage(shown, 0, 0, canvas.width, canvas.height);
    canvas.hidden = false;
  }, [src]);
  return <canvas ref={ref} hidden aria-hidden="true" style={style} />;
}

function ImageViewerPanel({ images, initialIndex = 0, onClose, actions, onNotice, className, onIndexChange }:
  Omit<ImageViewerProps, 'container' | 'fullScreen'>) {
  const t = useT();
  const locale = useToolkitLocale();
  const panelRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(() => clampIndex(initialIndex, images.length));
  const [view, setView] = useState<ViewerView>(FIT);
  const [bare, setBare] = useState(false);
  const [full, setFull] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<{ tone: GalleryNoticeTone; text: string } | null>(null);
  /** How each picture's loading ended, by address. */
  const [loads, setLoads] = useState<Record<string, 'done' | 'failed'>>({});
  const closeRef = useLatest(onClose);
  const indexRef = useLatest(onIndexChange);
  const position = clampIndex(index, images.length);
  const current = images[position];
  // The pictures of the set on screen, by their place in `images`. Without groups, all of them.
  const groups = useMemo(() => [...new Set(images.map((image) => image.group).filter(Boolean))] as string[], [images]);
  const group = groups.length > 1 ? current?.group : undefined;
  const set = useMemo(() => images.flatMap((image, at) => (group === undefined || image.group === group ? [at] : [])), [images, group]);
  const place = Math.max(0, set.indexOf(position));
  const many = set.length > 1;

  /** The picture as drawn at fit, inside its box: the box is larger when the shapes differ. */
  const pictureBox = useCallback(() => {
    const picture = stageRef.current?.querySelector<HTMLImageElement>('img.nui-viewer-image');
    const width = picture?.clientWidth ?? 0;
    const height = picture?.clientHeight ?? 0;
    if (!picture?.naturalWidth || !picture.naturalHeight) return { width, height, natural: 0 };
    const fit = Math.min(width / picture.naturalWidth, height / picture.naturalHeight);
    return { width: picture.naturalWidth * fit, height: picture.naturalHeight * fit, natural: 1 / (fit || 1) };
  }, []);
  const bounded = useCallback((next: ViewerView) => {
    const stage = stageRef.current;
    return clampView(next, pictureBox(), { width: stage?.clientWidth ?? 0, height: stage?.clientHeight ?? 0 });
  }, [pictureBox]);
  const zoomable = Boolean(current && !current.video && loads[current.src] !== 'failed');
  const zoomTo = useCallback((scale: number, at = { x: 0, y: 0 }) => {
    if (!zoomable) return;
    setView((now) => bounded(zoomAt(now, Math.min(Math.max(1, scale), MAX_ZOOM), at)));
  }, [bounded, zoomable]);
  const scaleRef = useLatest(view.scale);
  const zoomIn = useCallback(() => zoomTo(IMAGE_VIEWER_ZOOM_LEVELS.find((level) => level > scaleRef.current + 0.01) ?? MAX_ZOOM), [zoomTo, scaleRef]);
  const zoomOut = useCallback(() => zoomTo([...IMAGE_VIEWER_ZOOM_LEVELS].reverse().find((level) => level < scaleRef.current - 0.01) ?? 1), [zoomTo, scaleRef]);
  const resetZoom = useCallback(() => setView(FIT), []);
  /** A press on the picture: to its real size when that is clearly larger, else twice as large; again, back to fit. */
  const toggleZoom = useCallback((at: { x: number; y: number }) => {
    if (!isFit({ scale: scaleRef.current, x: 0, y: 0 })) { resetZoom(); return; }
    const { natural } = pictureBox();
    zoomTo(natural > 1.3 ? Math.min(natural, 4) : 2, at);
  }, [pictureBox, resetZoom, scaleRef, zoomTo]);

  const go = useCallback((to: number) => setIndex(set[clampIndex(to, set.length)] ?? 0), [set]);
  const step = useCallback((by: number) => go(place + by), [go, place]);
  // Another set opens on the same step.
  const showGroup = (name: string) => {
    const members = images.flatMap((image, at) => (image.group === name ? [at] : []));
    setIndex(members[clampIndex(place, members.length)] ?? 0);
  };

  useEffect(() => { setIndex((i) => clampIndex(i, images.length)); }, [images.length]);
  /** The thumbnail of the picture on screen, kept in sight: each one takes its width only once it has loaded. A strip the
   * person scrolls is theirs until the picture changes. */
  const stripFollows = useRef(true);
  const keepThumbnail = useCallback(() => {
    if (!stripFollows.current) return;
    strip.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, []);
  useEffect(() => {
    indexRef.current?.(position);
    stripFollows.current = true;
    keepThumbnail();
  }, [position, indexRef, keepThumbnail]);
  // A window that changes size keeps the zoom, never a picture out of sight.
  useEffect(() => {
    const keep = () => setView((now) => (isFit(now) ? now : bounded(now)));
    window.addEventListener('resize', keep);
    return () => window.removeEventListener('resize', keep);
  }, [bounded]);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // The top layer is above everything of the page whatever its z-index, its transforms or the shadow root this is in.
  const raise = useCallback(() => {
    const panel = panelRef.current;
    if (!panel || typeof panel.showPopover !== 'function') return;
    panel.popover = 'manual';
    try { panel.hidePopover?.(); } catch { /* not shown yet */ }
    try { panel.showPopover(); } catch { /* already shown */ }
  }, []);
  useIsoLayoutEffect(raise, [raise]);

  // The browser's own full screen hides its tabs and the system's bars too. The page itself goes full screen, so the
  // viewer keeps its place on top of it, and leaving full screen keeps the picture open.
  const entered = useRef(false);
  const canFull = typeof document !== 'undefined' && document.fullscreenEnabled === true;
  const leaveFull = useCallback(() => {
    if (!entered.current || !document.fullscreenElement) return false;
    void document.exitFullscreen().catch(() => undefined);
    return true;
  }, []);
  const toggleFull = useCallback(() => {
    if (!canFull || leaveFull()) return;
    void document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(() => {
      entered.current = true;
      // Closed while the browser was still going full screen.
      if (!panelRef.current) { leaveFull(); return; }
      setFull(true);
      // A page that goes full screen is put above what was in the top layer.
      raise();
    }, () => undefined);
  }, [canFull, leaveFull, raise]);
  useEffect(() => {
    const changed = () => { if (!document.fullscreenElement) { entered.current = false; setFull(false); } };
    document.addEventListener('fullscreenchange', changed);
    return () => { document.removeEventListener('fullscreenchange', changed); leaveFull(); };
  }, [leaveFull]);

  // A Back gesture or button reaches the viewer through the toolkit chain.
  const escape = useLatest(() => { if (!leaveFull()) closeRef.current(); });
  useEscapeLayer('image-viewer', () => { escape.current(); return true; }, { priority: ESCAPE_PRIORITY.overlay });

  // First in line for every key, and the last: the app is out of sight, so a key meant for the picture must never move,
  // archive or open something under it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const rawTarget = typeof event.composedPath === 'function' ? event.composedPath()[0] : event.target;
      const target = rawTarget && typeof rawTarget === 'object' && 'tagName' in rawTarget ? (rawTarget as Element) : null;
      if (event.isComposing || (target && (isTextEntry(target) || fieldOwnsEscape(target)))) return;
      if (event.key === 'Tab') return;
      event.stopImmediatePropagation();
      // A shortcut of the browser, or a key of the player under focus.
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || (target?.tagName === 'VIDEO' && event.key !== 'Escape')) return;
      const run: Record<string, () => void> = {
        Escape: () => { if (!event.repeat) escape.current(); },
        '+': zoomIn, '=': zoomIn, '-': zoomOut, 0: resetZoom,
        ...(canFull ? { f: toggleFull, F: toggleFull } : null),
        ...(many ? { ArrowLeft: () => step(-1), ArrowRight: () => step(1), Home: () => go(0), End: () => go(set.length - 1) } : null),
      };
      const act = run[event.key];
      if (!act) return;
      event.preventDefault();
      act();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [canFull, escape, go, many, resetZoom, set.length, step, toggleFull, zoomIn, zoomOut]);

  // Focus moves in, and back to where it was on close.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;
    const previousFocus = deepActiveElement(panel.ownerDocument) as HTMLElement | null;
    panel.focus({ preventScroll: true });
    return () => { if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true }); };
  }, []);

  const trapTab = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;
    setBare(false);
    const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (!items.length) { event.preventDefault(); panel.focus(); return; }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = deepActiveElement(panel.getRootNode() as Document | ShadowRoot);
    if (event.shiftKey && (active === first || active === panel)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
  };

  // Said over the picture: a toast of the page would be under the viewer.
  const say = (tone: GalleryNoticeTone, text: string) => { setNotice({ tone, text }); onNotice?.(tone, text); };

  const download = async () => {
    if (!current) return;
    try {
      const response = await fetch(current.src);
      if (!response.ok) throw new Error(String(response.status));
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = current.alt || 'image';
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      say('error', t(GALLERY_WORDS.downloadFailed));
      window.open(current.src, '_blank', 'noopener');
    }
  };

  const copyLink = async () => {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current.src);
      setCopied(true);
      say('success', t(GALLERY_WORDS.linkCopied));
    } catch {
      say('error', t(GALLERY_WORDS.copyFailed));
    }
  };

  const gestures = useViewerGestures({
    stageRef, view, setView: (next) => setView(bounded(next)), maxZoom: MAX_ZOOM, zoomable,
    place, count: set.length, step, close: onClose,
  });
  // A refresh can replace the photo without moving its slot. Fit it before the next paint.
  const letGo = useLatest(gestures.end);
  useIsoLayoutEffect(() => { letGo.current(); resetZoom(); setCopied(false); }, [index, current?.src, letGo, resetZoom]);

  const fromCentre = (event: { clientX: number; clientY: number }) => {
    const box = stageRef.current?.getBoundingClientRect();
    return box ? { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 } : { x: 0, y: 0 };
  };
  const onPicture = (event: ReactMouseEvent) => {
    const picture = pictureBox();
    if (!picture.natural) return (event.target as Element).classList.contains('nui-viewer-image');
    const at = fromCentre(event);
    return Math.abs(at.x - view.x) <= (picture.width * view.scale) / 2 && Math.abs(at.y - view.y) <= (picture.height * view.scale) / 2;
  };
  const lastTap = useRef(0);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (tapTimer.current) clearTimeout(tapTimer.current); }, []);
  const onStageClick = (event: ReactMouseEvent) => {
    if (gestures.moved() || (event.target as Element).closest('video, button')) return;
    if (gestures.touch()) {
      if (tapTimer.current) clearTimeout(tapTimer.current);
      if (event.timeStamp - lastTap.current < DOUBLE_TAP_MS) {
        lastTap.current = 0;
        toggleZoom(fromCentre(event));
        return;
      }
      lastTap.current = event.timeStamp;
      tapTimer.current = setTimeout(() => setBare((now) => !now), DOUBLE_TAP_MS);
      return;
    }
    if (!onPicture(event)) onClose();
    else toggleZoom(fromCentre(event));
  };

  if (!current) return null;
  const label = (at: number) => images[at]?.caption || images[at]?.alt || t(fillWords(GALLERY_WORDS.showImage, { index: set.indexOf(at) + 1 }));
  const settle = (src: string, end: 'done' | 'failed') => setLoads((now) => (now[src] === end ? now : { ...now, [src]: end }));
  const retry = () => setLoads(({ [current.src]: _ended, ...others }) => others);

  /** One picture of the set; its neighbours are ready beside it, so a swipe shows them at once. */
  const picture = (at: number) => {
    const image = images[at]!;
    const here = at === position;
    const failed = loads[image.src] === 'failed';
    if (image.video && !here) return null;
    const zoomed = { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` };
    return (
      <div key={`${image.group ?? ''}:${at}`} className="nui-viewer-pane" aria-hidden={here ? undefined : true}
        data-loading={here && !image.video && !loads[image.src] ? '' : undefined}
        style={{ transform: `translateX(calc(${set.indexOf(at) - place} * (100% + 24px) + ${gestures.drag.x}px)) translateY(${gestures.drag.y}px)` }}>
        {failed ? (
          <div className="nui-viewer-failed" role="alert">
            <p>{t(image.video ? GALLERY_WORDS.videoFailed : GALLERY_WORDS.imageFailed)}</p>
            <button type="button" className="nui-viewer-btn" onClick={retry}><Icon name="arrow-clockwise" />{t(GALLERY_WORDS.retry)}</button>
          </div>
        ) : image.video ? (
          <video className="nui-viewer-image" src={image.src} aria-label={image.alt || image.caption}
            controls autoPlay muted loop playsInline onError={() => settle(image.src, 'failed')} />
        ) : (<>
          {!loads[image.src] && <AlreadyShown src={image.src} style={here ? zoomed : undefined} />}
          <img className={here ? 'nui-viewer-image' : undefined} src={image.src} alt={here ? image.alt || '' : ''} draggable={false}
            onError={() => settle(image.src, 'failed')}
            onLoad={({ currentTarget: loaded }) => {
              limitGrowth(loaded, loaded, image.src);
              settle(image.src, 'done');
            }}
            style={here ? zoomed : undefined} />
        </>)}
      </div>
    );
  };

  return (
    <div
      ref={panelRef}
      className={cx('nui-root nui-viewer', bare && 'nui-viewer-bare', className)}
      style={gestures.drag.y > 0 ? { backgroundColor: `rgb(0 0 0 / ${Math.max(0.4, 1 - gestures.drag.y / 500)})` } : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={t(GALLERY_WORDS.viewer)}
      tabIndex={-1}
      lang={locale}
      data-notis-escape-owned=""
      data-no-swipe=""
      data-no-swipe-back=""
      onKeyDown={trapTab}
    >
      <div className="nui-viewer-head">
        <div className="nui-viewer-where">
          {group !== undefined && (
            <div role="group" aria-label={t(GALLERY_WORDS.view)} className="nui-viewer-groups">
              {groups.map((name) => (
                <button key={name} type="button" className="nui-viewer-btn" aria-pressed={name === group}
                  onClick={() => showGroup(name)}>{name}</button>
              ))}
            </div>
          )}
          {many && (
            <span className="nui-viewer-count" aria-live="polite">
              {t(fillWords(GALLERY_WORDS.counter, { index: place + 1, count: set.length }))}
            </span>
          )}
        </div>
        <div className="nui-viewer-bar">
          {actions?.(current, position, say)}
          {zoomable && <span className="nui-viewer-zooms">
            <button type="button" className="nui-viewer-btn" onClick={zoomOut} disabled={isFit(view)}
              title={t(GALLERY_WORDS.zoomOutHint)} aria-label={t(GALLERY_WORDS.zoomOut)}>
              <Icon name="magnifying-glass-minus" />
            </button>
            <button type="button" className="nui-viewer-btn nui-viewer-zoom" onClick={resetZoom}
              title={t(GALLERY_WORDS.resetZoom)}>
              {isFit(view) ? t(GALLERY_WORDS.fit) : `${Math.round(view.scale * 100)}%`}
            </button>
            <button type="button" className="nui-viewer-btn" onClick={zoomIn} disabled={view.scale >= MAX_ZOOM}
              title={t(GALLERY_WORDS.zoomInHint)} aria-label={t(GALLERY_WORDS.zoomIn)}>
              <Icon name="magnifying-glass-plus" />
            </button>
          </span>}
          <button type="button" className="nui-viewer-btn" onClick={() => void download()}
            title={t(GALLERY_WORDS.download)} aria-label={t(GALLERY_WORDS.download)}>
            <Icon name="download-simple" />
          </button>
          <button type="button" className="nui-viewer-btn" onClick={() => void copyLink()}
            title={t(copied ? GALLERY_WORDS.linkCopied : GALLERY_WORDS.copyLink)}
            aria-label={t(copied ? GALLERY_WORDS.linkCopied : GALLERY_WORDS.copyLink)}>
            <Icon name={copied ? 'check' : 'link'} />
          </button>
          {canFull && <button type="button" className="nui-viewer-btn nui-viewer-expand" onClick={toggleFull} aria-pressed={full}
            title={t(full ? GALLERY_WORDS.leaveFullHint : GALLERY_WORDS.fullHint)} aria-label={t(GALLERY_WORDS.full)}>
            <Icon name="corners-out" />
          </button>}
        </div>
        <button type="button" className="nui-viewer-btn nui-viewer-close" onClick={onClose}
          title={t(GALLERY_WORDS.closeHint)} aria-label={t(GALLERY_WORDS.close)}>
          <Icon name="x" />
        </button>
      </div>

      <div className="nui-viewer-middle">
        <div ref={stageRef} className="nui-viewer-stage" data-zoomed={isFit(view) ? undefined : ''}
          data-moving={gestures.moving ? '' : undefined} {...gestures.handlers} onClick={onStageClick}>
          {[place - 1, place, place + 1].map((to) => set[to]).map((at) => (at === undefined ? null : picture(at)))}
        </div>
        {many && (
          <>
            <button type="button" className="nui-viewer-nav nui-viewer-prev" onClick={() => step(-1)} disabled={place === 0}
              title={t(GALLERY_WORDS.previousHint)} aria-label={t(GALLERY_WORDS.previous)}>
              <Icon name="caret-left" />
            </button>
            <button type="button" className="nui-viewer-nav nui-viewer-next" onClick={() => step(1)} disabled={place === set.length - 1}
              title={t(GALLERY_WORDS.nextHint)} aria-label={t(GALLERY_WORDS.next)}>
              <Icon name="caret-right" />
            </button>
          </>
        )}
        <p className="nui-viewer-notice" role="status" data-tone={notice?.tone}>{notice?.text}</p>
      </div>

      {(current.caption || many) && (
        <div className="nui-viewer-foot">
          {current.caption && <p className="nui-viewer-caption" aria-live="polite">{current.caption}</p>}
          {many && (
            <div ref={strip} role="group" aria-label={t(GALLERY_WORDS.strip)} className="nui-viewer-strip"
              onPointerDown={() => { stripFollows.current = false; }} onWheel={() => { stripFollows.current = false; }}>
              {set.map((at) => (
                <button key={at} type="button" aria-label={label(at)} title={label(at)} aria-current={at === position}
                  onClick={() => setIndex(at)}>{images[at]!.video
                    ? <video src={images[at]!.src} muted playsInline preload="metadata" tabIndex={-1} />
                    : <img src={images[at]!.src} alt="" loading="lazy" draggable={false} onLoad={keepThumbnail} />}</button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
