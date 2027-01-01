/**
 * A page that shows its pictures somewhere bigger than the page itself. A view inside an answer runs in a small
 * sandboxed frame, so its `ImageViewer` could never be larger than that frame: the frame's player registers a host here
 * and the viewer hands it the pictures. Only pictures cross over, never the view's own code.
 */

import type { ImageViewerImage } from './ImageViewer';

export interface GalleryHostEvents {
  /** The person closed the gallery, on this picture. */
  onClose: (index: number) => void;
  /** The host cannot show these pictures: the viewer opens in the page as usual. */
  onRefused: () => void;
}

/** Shows the pictures and returns what takes them away. */
export type GalleryHost = (images: readonly ImageViewerImage[], index: number, events: GalleryHostEvents) => () => void;

/**
 * The host of a page shown in a frame: the page around it draws the gallery, over everything, and answers when the
 * person closed it. `origin` is where the pictures may be sent.
 */
export function parentGalleryHost(origin: string): GalleryHost {
  let sequence = 0;
  return (images, index, { onClose, onRefused }) => {
    // Only just after a press: pictures that open on their own stay in the frame. In a sandboxed view only a press in
    // the view counts, which the page around cannot tell from its own; in a page of this same site, one around it does too.
    if (navigator.userActivation?.isActive === false) { onRefused(); return () => {}; }
    const id = ++sequence;
    const answer = ({ source, data }: MessageEvent) => {
      if (source !== window.parent || data?.type !== 'notis:gallery' || data.id !== id) return;
      window.removeEventListener('message', answer);
      if (data.state === 'refused') onRefused();
      else onClose(Math.min(Math.max(0, Number(data.index) || 0), images.length - 1));
    };
    window.addEventListener('message', answer);
    window.parent.postMessage({ type: 'notis:gallery', id, index,
      images: images.map(({ src, alt, caption, group, video }) => ({ src, alt, caption, group, video })) }, origin);
    return () => {
      window.removeEventListener('message', answer);
      window.parent.postMessage({ type: 'notis:gallery', id, images: null }, origin);
    };
  };
}

let host: GalleryHost | null = null;

export function setGalleryHost(next: GalleryHost | null): void { host = next; }
export function galleryHost(): GalleryHost | null { return host; }
