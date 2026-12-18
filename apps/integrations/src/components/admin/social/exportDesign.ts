// Draws one page of a design to a PNG or JPG in the browser: the page is
// laid out in an off-screen frame at its exact artboard size (the same
// sandboxed document the preview uses), then modern-screenshot paints that
// document, fonts and images included. Client-only.

import { domToBlob } from 'modern-screenshot';
import { buildDesignDocument } from '@/lib/social/document';
import { type ExportFormat, SIZES, type SizeKey } from '@/lib/social/sizes';

const LOAD_TIMEOUT_MS = 30_000;

export interface ExportOptions {
  files: { html: string; css: string };
  page: number;
  size: SizeKey;
  format: ExportFormat;
  transparent?: boolean;
}

export async function exportDesignPage(options: ExportOptions): Promise<Blob> {
  const { w, h } = SIZES[options.size];
  const clear = options.format === 'png' && options.transparent === true;
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('sandbox', 'allow-same-origin');
  iframe.tabIndex = -1;
  // Laid out at full size but off-screen: a hidden frame skips layout, fonts and images.
  iframe.style.cssText = `position: fixed; top: 0; left: -${w + 200}px; width: ${w}px; height: ${h}px; border: 0; pointer-events: none;`;
  const loaded = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('The design took too long to load')),
      LOAD_TIMEOUT_MS
    );
    iframe.addEventListener('load', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  iframe.srcdoc = buildDesignDocument({
    files: options.files,
    page: options.page,
    size: options.size,
    transparent: clear,
  });
  document.body.appendChild(iframe);
  try {
    await loaded;
    const doc = iframe.contentDocument;
    if (!doc) throw new Error('Could not read the design');
    await doc.fonts.ready;
    await Promise.all(
      [...doc.images].map((img) => (img.complete ? undefined : img.decode().catch(() => undefined)))
    );
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const blob = await domToBlob(doc.documentElement, {
      width: w,
      height: h,
      scale: 1,
      type: options.format === 'jpg' ? 'image/jpeg' : 'image/png',
      quality: 0.92,
      backgroundColor: clear ? null : '#ffffff',
    });
    if (!blob) throw new Error('The browser could not draw this design');
    return blob;
  } finally {
    iframe.remove();
  }
}

/** The file name a download gets: hours-sign-letter-p2.png. */
export function exportFileName(
  slug: string,
  size: SizeKey,
  page: number,
  pages: number,
  format: ExportFormat
): string {
  return `${slug}-${size}${pages > 1 ? `-p${page}` : ''}.${format}`;
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
