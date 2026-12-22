// Names an icon-only button on hover or keyboard focus, right away rather than
// after the browser's own title delay. Only for the eye: the button inside
// still carries its aria-label, and should drop its title so the name isn't
// shown twice.
//
// The tip is drawn on the body, not beside the button, so a card that clips
// its overflow or a scrolling modal can't cut it off. It sits under the
// button, above it when there is no room, and is kept inside the window.

import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { tipClass } from './ui';

/** Between the button and its tip, and between the tip and the window's edge. */
const GAP = 6;
const EDGE = 8;

export function IconTip({
  label,
  className = '',
  off = false,
  children,
}: {
  label: string;
  /** Layout the button would otherwise carry in its row (ml-auto). */
  className?: string;
  /** Not while what the button opens is open under it. */
  off?: boolean;
  children: ReactNode;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new label is a new width to place
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      const tip = tipRef.current;
      if (!anchor || !tip) return;
      const { width, height } = tip.getBoundingClientRect();
      const left = anchor.left + anchor.width / 2 - width / 2;
      const below = anchor.bottom + GAP;
      const fits = below + height + EDGE <= window.innerHeight;
      tip.style.left = `${Math.max(EDGE, Math.min(left, document.documentElement.clientWidth - width - EDGE))}px`;
      tip.style.top = `${fits ? below : anchor.top - GAP - height}px`;
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, label]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only listens for the button inside being pointed at or focused
    <span
      ref={anchorRef}
      className={`inline-flex ${className}`}
      onPointerEnter={(e) => {
        // A finger has no hover: a tap should press the button, nothing more.
        if (e.pointerType !== 'touch') setOpen(true);
      }}
      onPointerLeave={() => setOpen(false)}
      onPointerDown={() => setOpen(false)}
      onFocus={(e) => {
        if (e.target.matches(':focus-visible')) setOpen(true);
      }}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open &&
        !off &&
        createPortal(
          <span
            ref={tipRef}
            aria-hidden="true"
            className={`pointer-events-none fixed top-0 left-0 z-[80] w-max max-w-64 ${tipClass}`}
          >
            {label}
          </span>,
          document.body
        )}
    </span>
  );
}
