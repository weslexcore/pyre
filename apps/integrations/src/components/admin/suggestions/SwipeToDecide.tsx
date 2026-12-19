// A suggestion that swipes on touch: right approves, left dismisses. The
// wrapper around a suggestion card (open or folded) and around each row of
// an inventory batch. The gesture is useRowSwipe's — touch and pen, and a
// mouse too on a folded card (the one line under a shift note), it
// yields to a vertical scroll, and a release short of the threshold springs
// back — and what a release would do is drawn in the track the content
// uncovers. A swipe commits exactly what the matching button would, so the
// caller passes the same handlers and the same rules for when each applies.
//
// A touch that lands in a text field is left to the field: dragging there
// moves the caret or selects, and must never decide the suggestion.

import { type ReactNode, useEffect, useState } from 'react';
import { type SuggestionSwipe, suggestionSwipeAction } from '@/lib/suggestions/swipe';
import { useRowSwipe } from '../useRowSwipe';

const TONE: Record<SuggestionSwipe, { tint: string; text: string; label: string; edge: string }> = {
  // Approve is the right swipe, so its label sits on the left edge the
  // content uncovers; Dismiss swipes left and sits on the right.
  approve: {
    tint: 'bg-[var(--pyre-gold)]/20',
    text: 'text-[var(--pyre-gold)]',
    label: 'Approve',
    edge: 'left-0',
  },
  dismiss: {
    tint: 'bg-[var(--pyre-red)]/25',
    text: 'text-[var(--pyre-red)]',
    label: 'Dismiss',
    edge: 'right-0',
  },
};

/** How long the content takes to slide home (duration-200), with a frame to spare. */
const SETTLE_MS = 220;

function inTextField(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('input, textarea, select, [contenteditable="true"]') !== null
  );
}

export function SwipeToDecide({
  canApprove,
  canDismiss,
  onApprove,
  onDismiss,
  className = '',
  mouse = false,
  children,
}: {
  /**
   * A mouse can drag it too. For the folded one-line card only: an open card
   * holds text, and dragging across text selects it.
   */
  mouse?: boolean;
  /** The same rule as the Approve button: false leaves the right swipe dead. */
  canApprove: boolean;
  canDismiss: boolean;
  onApprove: () => void;
  onDismiss: () => void;
  /** The content's own box (border, padding, background). */
  className?: string;
  children: ReactNode;
}) {
  const swipe = useRowSwipe<SuggestionSwipe>({
    enabled: canApprove || canDismiss,
    actionAt: (dx) => suggestionSwipeAction(dx, { approve: canApprove, dismiss: canDismiss }),
    onAction: (action) => (action === 'approve' ? onApprove() : onDismiss()),
    ignore: inTextField,
    mouse,
  });

  // The content is clipped only while it is off its resting place (the drag
  // and the slide home), so a picker's menu that opens out of the card is
  // never cut off the rest of the time.
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    if (swipe.dragging) {
      setMoving(true);
      return;
    }
    const timer = setTimeout(() => setMoving(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [swipe.dragging]);

  const tone = swipe.action ? TONE[swipe.action] : null;

  return (
    <div
      className={`relative touch-pan-y rounded ${moving ? 'overflow-hidden' : ''}`}
      {...swipe.handlers}
    >
      {tone && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 rounded transition-opacity ${tone.tint} ${
            swipe.armed ? 'opacity-100' : 'opacity-50'
          }`}
        >
          <div
            className={`absolute inset-y-0 flex items-center px-3 font-mono text-[10px] uppercase tracking-wide ${tone.text} ${tone.edge}`}
          >
            {tone.label}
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
