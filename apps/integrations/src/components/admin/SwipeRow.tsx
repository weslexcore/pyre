// A row that swipes to act: drag it right or left and release past the
// threshold to run that side's action. Suggestions approve and dismiss this
// way (SwipeToDecide), and a shift note resolves. The gesture is
// useRowSwipe's (touch and pen, and a mouse only where asked), it yields to
// a vertical scroll, and a release short of the threshold springs back. What
// a release would do is drawn in the track the content uncovers. A side left
// out is dead: the row barely moves and a release does nothing.
//
// A touch that lands in the field being typed in is left to the field (it
// moves the cursor or selects); on any other field a sideways drag means
// nothing, so it swipes the row. An open suggestion is mostly fields, and
// would hardly swipe otherwise. A mouse selects text in either, so it leaves
// them all alone. A touch that lands in another swipe row inside this one (a
// suggestion under a note) is left to that row.

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useRowSwipe } from './useRowSwipe';

export interface SwipeSide {
  /** The word shown in the track ("Resolve"). */
  label: string;
  tone: keyof typeof TONES;
  run: () => void;
}

const TONES = {
  gold: { tint: 'bg-[var(--pyre-gold)]/20', text: 'text-[var(--pyre-gold)]' },
  sage: { tint: 'bg-[var(--pyre-sage)]/20', text: 'text-[var(--pyre-sage)]' },
  red: { tint: 'bg-[var(--pyre-red)]/25', text: 'text-[var(--pyre-red)]' },
} as const;

type Direction = 'right' | 'left';

/** How long the content takes to slide home (duration-200), with a frame to spare. */
const SETTLE_MS = 220;

const FIELDS = 'input, textarea, select, [contenteditable="true"]';

/** Whether a drag that starts here belongs to a field rather than the row. */
export function fieldKeepsDrag(target: Element, pointerType: string): boolean {
  const field = target.closest(FIELDS);
  if (!field) return false;
  // A slider is dragged sideways whether or not it has focus.
  if (pointerType === 'mouse' || field.matches('input[type="range"]')) return true;
  return field.contains(field.ownerDocument.activeElement);
}

export function SwipeRow({
  right,
  left,
  mouse = false,
  labelAt = 'center',
  className = '',
  children,
}: {
  /** What a swipe to the right does; its label sits on the left edge. */
  right?: SwipeSide;
  /** What a swipe to the left does; its label sits on the right edge. */
  left?: SwipeSide;
  /**
   * A mouse can drag it too. Only for a row with no text to select: dragging
   * across text selects it.
   */
  mouse?: boolean;
  /** Where the label sits in the track: 'top' for a row taller than a screen. */
  labelAt?: 'center' | 'top';
  /** The content's own box (border, padding, background). */
  className?: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const side = (dx: number): Direction | null =>
    dx > 0 ? (right ? 'right' : null) : dx < 0 ? (left ? 'left' : null) : null;
  const swipe = useRowSwipe<Direction>({
    enabled: !!right || !!left,
    actionAt: side,
    onAction: (direction) => (direction === 'right' ? right : left)?.run(),
    ignore: (target, pointerType) =>
      target instanceof Element &&
      (fieldKeepsDrag(target, pointerType) || target.closest('[data-swipe-row]') !== root.current),
    mouse,
  });

  // The content is clipped only while it is off its resting place (the drag
  // and the slide home), so a menu that opens out of the row is never cut
  // off the rest of the time.
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    if (swipe.dragging) {
      setMoving(true);
      return;
    }
    const timer = setTimeout(() => setMoving(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [swipe.dragging]);

  const shown = swipe.action ? (swipe.action === 'right' ? right : left) : undefined;
  const tone = shown ? TONES[shown.tone] : null;

  return (
    <div
      className={`relative touch-pan-y rounded [&_:is(input,textarea,select)]:touch-pan-y ${
        moving ? 'overflow-hidden' : ''
      }`}
      ref={root}
      data-swipe-row=""
      {...swipe.handlers}
    >
      {shown && tone && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 rounded transition-opacity ${tone.tint} ${
            swipe.armed ? 'opacity-100' : 'opacity-50'
          }`}
        >
          <div
            className={`absolute inset-y-0 flex px-3 font-mono text-[10px] uppercase tracking-wide ${
              labelAt === 'top' ? 'items-start pt-4' : 'items-center'
            } ${tone.text} ${swipe.action === 'right' ? 'left-0' : 'right-0'}`}
          >
            {shown.label}
          </div>
        </div>
      )}
      {/* The content rides over the track; while it moves it needs an opaque
          back of its own so the track never shows through the text. */}
      <div
        className={`${className} ${
          swipe.dragging
            ? 'select-none'
            : 'transition-transform duration-200 motion-reduce:transition-none'
        }`}
        style={
          swipe.dragging
            ? {
                transform: `translateX(${swipe.dx}px)`,
                backgroundColor: 'var(--pyre-black)',
              }
            : undefined
        }
      >
        {children}
      </div>
    </div>
  );
}
