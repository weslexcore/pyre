// Names an icon-only button on hover or keyboard focus, right away rather than
// after the browser's own title delay. Only for the eye: the button inside
// still carries its aria-label, and should drop its title so the name isn't
// shown twice.

import type { ReactNode } from 'react';

export function IconTip({
  label,
  align = 'center',
  children,
}: {
  label: string;
  /** 'right' opens the tip leftward, for a button at the right edge of the page. */
  align?: 'center' | 'right';
  children: ReactNode;
}) {
  return (
    <span className="group/tip relative inline-flex">
      {children}
      <span
        aria-hidden="true"
        className={`pointer-events-none invisible absolute top-full z-30 mt-1.5 whitespace-nowrap rounded border border-white/20 bg-[var(--pyre-black)] px-2 py-1 text-[11px] leading-snug text-white/80 opacity-0 shadow-lg transition-opacity group-hover/tip:visible group-hover/tip:opacity-100 group-has-[:focus-visible]/tip:visible group-has-[:focus-visible]/tip:opacity-100 ${
          align === 'right' ? 'right-0' : 'left-1/2 -translate-x-1/2'
        }`}
      >
        {label}
      </span>
    </span>
  );
}
