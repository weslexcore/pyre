/* Browser-side export for the hosted preview shell (the admin dashboard's Social page), where there
   is no Playwright server behind /__render. Each page is loaded into an off-screen iframe at its
   exact artboard size, and modern-screenshot draws that document to a PNG or JPG the same way the
   browser painted it. MP4 still needs the local renderer (ffmpeg), so it is not offered here. */

import { domToBlob } from 'modern-screenshot';
import { SIZES, type SizeKey } from './sizes.ts';

export interface BrowserExportOptions {
  /** URL of the post page, including its #page=N hash. */
  url: string;
  size: SizeKey;
  format: 'png' | 'jpg';
  /** PNG only: keep the alpha channel, like the renderer's `transparent` export entries. */
  transparent?: boolean;
  /** Extra wait after load, from the post's `settleMs`. */
  settleMs?: number;
}

const LOAD_TIMEOUT_MS = 30_000;

/** Same override render-image.ts injects for transparent PNGs. */
const TRANSPARENT_CSS =
  'html, body, .page, .post, .tpl-menu { background: transparent !important; }';

export async function exportPageInBrowser(opts: BrowserExportOptions): Promise<Blob> {
  const size = SIZES[opts.size];
  if (!size) throw new Error(`Unknown size ${opts.size}`);

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.tabIndex = -1;
  iframe.width = String(size.w);
  iframe.height = String(size.h);
  // Laid out at full size but off-screen: a hidden or zero-size frame skips layout, fonts and images.
  iframe.style.cssText = `position: fixed; top: 0; left: -${size.w + 200}px; width: ${size.w}px; height: ${size.h}px; border: 0; pointer-events: none;`;

  const loaded = new Promise<void>((resolveLoad, rejectLoad) => {
    const timer = setTimeout(
      () => rejectLoad(new Error(`Timed out loading ${opts.url}`)),
      LOAD_TIMEOUT_MS
    );
    iframe.addEventListener('load', () => {
      clearTimeout(timer);
      resolveLoad();
    });
  });
  iframe.src = opts.url;
  document.body.appendChild(iframe);

  try {
    await loaded;
    const doc = iframe.contentDocument;
    if (!doc) throw new Error('Could not read the post page');

    const wantsTransparent = opts.format === 'png' && opts.transparent === true;
    if (wantsTransparent) {
      const style = doc.createElement('style');
      style.textContent = TRANSPARENT_CSS;
      doc.head.appendChild(style);
    }

    await doc.fonts.ready;
    await Promise.all(
      [...doc.images].map((img) => (img.complete ? undefined : img.decode().catch(() => undefined)))
    );
    // Two frames so template scripts that build the page on load have painted.
    await nextFrame(iframe.contentWindow);
    await nextFrame(iframe.contentWindow);
    if (opts.settleMs) await sleep(opts.settleMs);

    const blob = await domToBlob(doc.documentElement, {
      width: size.w,
      height: size.h,
      scale: 1,
      type: opts.format === 'jpg' ? 'image/jpeg' : 'image/png',
      quality: 0.92,
      // The renderer paints a white canvas unless the entry asks for transparency.
      backgroundColor: wantsTransparent ? null : '#ffffff',
    });
    if (!blob) throw new Error('The browser could not draw this page');
    return blob;
  } finally {
    iframe.remove();
  }
}

function nextFrame(win: Window | null): Promise<void> {
  return new Promise((r) => (win ?? window).requestAnimationFrame(() => r()));
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
