// A suggestion that swipes: right approves, left dismisses. The wrapper
// around a suggestion card (open or folded) and around each row of an
// inventory batch. The gesture and the track are SwipeRow's. A swipe commits
// exactly what the matching button would, so the caller passes the same
// handlers and the same rules for when each applies.

import type { ReactNode } from 'react';
import { SwipeRow } from '../SwipeRow';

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
  return (
    <SwipeRow
      right={canApprove ? { label: 'Approve', tone: 'gold', run: onApprove } : undefined}
      left={canDismiss ? { label: 'Dismiss', tone: 'red', run: onDismiss } : undefined}
      mouse={mouse}
      className={className}
    >
      {children}
    </SwipeRow>
  );
}
