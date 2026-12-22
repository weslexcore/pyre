// Swiping a suggestion to decide it: which decision a drag in each direction
// would commit. Right approves and left dismisses, the way a checklist row
// completes to the right and an inbox row dismisses to the left. A direction
// that isn't offered right now (an approval while the editor holds something
// that can't be saved, anything while a request is out) is dead: the row
// barely moves and a release does nothing. The pointer half is useRowSwipe;
// how far a drag has to travel is lib/sops/swipe.

export type SuggestionSwipe = 'approve' | 'dismiss';

/** The decision a release at this finger delta would commit, or null. */
export function suggestionSwipeAction(
  dx: number,
  offered: { approve: boolean; dismiss: boolean }
): SuggestionSwipe | null {
  if (dx > 0) return offered.approve ? 'approve' : null;
  if (dx < 0) return offered.dismiss ? 'dismiss' : null;
  return null;
}
