// An image drawn by SopMarkdown from one of the app's own media routes: a
// library image embedded in an SOP (`![Alt](/api/admin/sop-images/<id>)`, see
// lib/sops/media), or a photo Pyre Agent put in an answer or a comment (from
// a shift note, a lost and found item, a task, or the web). Most of those
// routes redirect to a short-lived signed link. Tapping the image opens it
// full size in a new tab, which matters on a phone, where a photo of a
// breaker panel is too small to read inline.
//
// Each route decides who may load its file, so a photo in a comment can fail
// for a reader without the page it lives on: the note in its place says so.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { sopMediaSrc } from '@/lib/sops/media';

export function SopImage({ id, alt }: { id: string; alt?: string }) {
  return (
    <MediaImage src={sopMediaSrc({ kind: 'image', id })} alt={alt}>
      It may have been removed from the library.
    </MediaImage>
  );
}

const WEB_IMAGE = '/api/admin/web-image?';

/** Whether an address is one of the app's media routes, which MediaImage draws. */
export function isMediaRoute(src: string): boolean {
  return /^\/api\/admin\/(shift-note-media|lost-found-media|board-media|web-image)\?/.test(src);
}

/** The address on the web a web-image route shows, or null for Pyre's own photos. */
function webAddress(src: string): string | null {
  if (!src.startsWith(WEB_IMAGE)) return null;
  const address = new URLSearchParams(src.slice(WEB_IMAGE.length)).get('u') ?? '';
  return address.startsWith('https://') ? address : null;
}

export function MediaImage({
  src,
  alt,
  children,
}: {
  src: string;
  alt?: string;
  /** Why it may be missing, after "couldn’t be loaded." */
  children?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  const label = alt?.trim() ?? '';
  const web = webAddress(src);

  // An image that failed before the page came alive has no error event left to give.
  useEffect(() => {
    if (image.current?.complete && image.current.naturalWidth === 0) setFailed(true);
  }, []);

  if (failed) {
    return (
      <span className="my-3 block rounded border border-dashed border-white/15 px-3 py-4 text-center text-xs text-white/50">
        {label ? `“${label}” couldn’t be loaded.` : 'This image couldn’t be loaded.'}{' '}
        {web ? (
          <a
            href={web}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--pyre-gold)] underline hover:text-white"
          >
            Open it on {new URL(web).hostname}
          </a>
        ) : (
          (children ?? 'It may have been removed, or be on a page you don’t have.')
        )}
      </span>
    );
  }

  return (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label ? `${label} (open full size)` : 'Open image full size'}
      className="my-3 inline-block max-w-full"
    >
      <img
        ref={image}
        src={src}
        alt={label}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="block max-h-[70vh] max-w-full rounded border border-white/10 bg-white/5"
      />
    </a>
  );
}
