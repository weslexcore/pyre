// Closing a side drawer (.card-drawer-panel, styles/admin.css) the way it opened.

/**
 * Plays the drawer's entry animation backwards from wherever it is now, so one
 * closed mid-entry turns round. Reduced motion has no animation: done at once.
 */
export async function slideDrawerAway(panel: HTMLElement | null): Promise<void> {
  const animation = panel
    ?.getAnimations()
    .find(
      (animation) =>
        animation instanceof CSSAnimation && animation.animationName.startsWith('card-drawer-open-')
    );
  if (!animation) return;
  animation.reverse();
  const duration = animation.effect?.getComputedTiming().duration;
  if (typeof duration === 'number' && duration > 0) {
    // A full exit takes 300ms; reversing mid-entry covers less distance.
    animation.updatePlaybackRate(-duration / 300);
  }
  // A breakpoint or reduced-motion change can cancel the animation.
  await animation.finished.catch(() => undefined);
}
