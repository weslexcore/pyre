// One page of a social design, drawn at its artboard size and scaled down to
// the width it is given. The design runs in <iframe srcdoc> with a sandbox
// that allows no scripts (lib/social/document.ts sets a CSP that loads only
// this site's assets), so nothing in a design can act in the dashboard.

import { useEffect, useMemo, useRef, useState } from 'react';
import { buildDesignDocument } from '@/lib/social/document';
import { SIZES, type SizeKey } from '@/lib/social/sizes';

export function DesignFrame({
  files,
  page,
  size,
  transparent,
  title,
  maxHeight,
  className = '',
}: {
  files: { html: string; css: string };
  page: number;
  size: SizeKey;
  transparent?: boolean;
  title: string;
  /** Cap the drawn height in CSS px (the width then shrinks to keep the shape). */
  maxHeight?: number;
  className?: string;
}) {
  const { w, h } = SIZES[size];
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const doc = useMemo(
    () => buildDesignDocument({ files, page, size, transparent }),
    [files, page, size, transparent]
  );

  let scale = width > 0 ? width / w : 0;
  if (maxHeight && scale * h > maxHeight) scale = maxHeight / h;

  return (
    <div ref={box} className={`w-full ${className}`}>
      <div
        className="relative mx-auto overflow-hidden rounded border border-white/10 bg-[repeating-conic-gradient(#2c2b25_0%_25%,#23221c_0%_50%)] bg-[length:16px_16px]"
        style={{ width: w * scale, height: h * scale }}
      >
        {scale > 0 && (
          <iframe
            title={title}
            srcDoc={doc}
            sandbox="allow-same-origin"
            loading="lazy"
            width={w}
            height={h}
            tabIndex={-1}
            className="pointer-events-none absolute top-0 left-0 origin-top-left border-0"
            style={{ width: w, height: h, transform: `scale(${scale})` }}
          />
        )}
      </div>
    </div>
  );
}
