// Edge swipe for a drawer that slides in from the left: a pull to the right
// that starts at the left edge of the root brings the drawer out under the
// finger, and a pull to the left on the open drawer (or its backdrop) pushes
// it back. A release past half way, or a flick, finishes the move; anything
// less settles back where it started.
//
// Touch events, attached directly so the moves we claim can be
// preventDefault-ed: nothing is claimed until the finger has gone sideways
// past the slop, so a vertical scroll that starts at the edge stays a scroll.
// A touch that lands on a row with a swipe of its own (SwipeRow: a suggestion
// in the chat, a conversation in the drawer) is the row's, at the edge too.
// The drawer is moved with inline styles and no re-render per move. The
// caller renders the drawer while this returns true as well as while it is
// open: an opening pull needs it mounted (off screen) before it is open.
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** How close to the root's left edge an opening pull must begin. */
const EDGE_PX = 28;
const SLOP_PX = 10;
const SETTLE_MS = 200;
/** px per ms: a release faster than this goes the way it was moving. */
const FLICK_VELOCITY = 0.4;
const VELOCITY_WINDOW_MS = 100;

export interface DrawerSwipeOptions {
  open: boolean;
  /** Asked when a touch lands at the edge with the drawer closed. */
  canOpen: () => boolean;
  /** The swipe opened or closed the drawer; it has already been animated. */
  onOpenChange: (open: boolean) => void;
}

/** Puts the drawer at a fraction of the way out: 0 is away, 1 is fully open. */
function place(
  panel: HTMLElement | null,
  backdrop: HTMLElement | null,
  progress: number,
  ms = 0
): void {
  if (panel) {
    panel.style.transition = ms ? `transform ${ms}ms ease-out` : 'none';
    panel.style.transform = `translateX(${(progress - 1) * 100}%)`;
  }
  if (backdrop) {
    backdrop.style.transition = ms ? `opacity ${ms}ms ease-out` : 'none';
    backdrop.style.opacity = String(progress);
  }
}

function release(panel: HTMLElement | null, backdrop: HTMLElement | null): void {
  for (const el of [panel, backdrop]) {
    if (!el) continue;
    el.style.transition = '';
    el.style.transform = '';
    el.style.opacity = '';
  }
}

export function useDrawerSwipe(
  rootRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  backdropRef: RefObject<HTMLElement | null>,
  options: DrawerSwipeOptions
): boolean {
  const latest = useRef(options);
  latest.current = options;
  const [dragging, setDragging] = useState(false);
  const progress = useRef(0);

  // An opening pull mounts the drawer: put it where the finger is before it
  // is painted, not at rest.
  useLayoutEffect(() => {
    if (dragging) place(panelRef.current, backdropRef.current, progress.current);
  }, [dragging, panelRef, backdropRef]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const gesture = {
      touchId: null as number | null,
      mode: 'open' as 'open' | 'close',
      startX: 0,
      startY: 0,
      claimed: false,
      dead: false,
      width: 1,
      samples: [] as { t: number; x: number }[],
    };
    let settling: number | null = null;

    const findTouch = (event: TouchEvent): Touch | null => {
      if (gesture.touchId === null) return null;
      for (const touch of Array.from(event.changedTouches)) {
        if (touch.identifier === gesture.touchId) return touch;
      }
      return null;
    };

    const move = (to: number, ms = 0) => {
      progress.current = to;
      place(panelRef.current, backdropRef.current, to, ms);
    };

    /** Carries the drawer the rest of the way, then hands it back to React. */
    const settle = (toOpen: boolean) => {
      const reduced = !window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
      const ms = reduced ? 0 : SETTLE_MS;
      move(toOpen ? 1 : 0, ms);
      if (toOpen && !latest.current.open) latest.current.onOpenChange(true);
      settling = window.setTimeout(() => {
        settling = null;
        if (toOpen) {
          release(panelRef.current, backdropRef.current);
        } else if (latest.current.open) {
          // Left off screen as it is: it unmounts with this.
          latest.current.onOpenChange(false);
        }
        setDragging(false);
      }, ms + 20);
    };

    const onTouchStart = (event: TouchEvent) => {
      if (gesture.touchId !== null || event.touches.length !== 1 || settling !== null) return;
      const touch = event.touches[0];
      const target = event.target as Node | null;
      if (target instanceof Element && target.closest('[data-swipe-row]')) return;
      if (latest.current.open) {
        const onDrawer =
          !!target && (panelRef.current?.contains(target) || backdropRef.current?.contains(target));
        if (!onDrawer) return;
        gesture.mode = 'close';
      } else {
        const left = Math.max(0, root.getBoundingClientRect().left);
        if (touch.clientX - left > EDGE_PX || !latest.current.canOpen()) return;
        gesture.mode = 'open';
      }
      gesture.touchId = touch.identifier;
      gesture.startX = touch.clientX;
      gesture.startY = touch.clientY;
      gesture.claimed = false;
      gesture.dead = false;
      gesture.samples = [{ t: event.timeStamp, x: touch.clientX }];
    };

    const onTouchMove = (event: TouchEvent) => {
      const touch = findTouch(event);
      if (!touch || gesture.dead) return;
      const dx = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;
      if (!gesture.claimed) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP_PX) return;
        const ours =
          event.touches.length === 1 &&
          Math.abs(dx) > Math.abs(dy) &&
          (gesture.mode === 'open' ? dx > 0 : dx < 0);
        if (!ours) {
          gesture.dead = true;
          return;
        }
        gesture.claimed = true;
        gesture.width =
          panelRef.current?.offsetWidth || Math.max(1, Math.min(320, root.clientWidth * 0.85));
        progress.current = gesture.mode === 'open' ? 0 : 1;
        if (gesture.mode === 'open') setDragging(true);
      }
      if (event.cancelable) event.preventDefault();
      const raw = gesture.mode === 'open' ? dx / gesture.width : 1 + dx / gesture.width;
      move(Math.min(1, Math.max(0, raw)));
      gesture.samples.push({ t: event.timeStamp, x: touch.clientX });
      while (
        gesture.samples.length > 2 &&
        event.timeStamp - gesture.samples[1].t > VELOCITY_WINDOW_MS
      ) {
        gesture.samples.shift();
      }
    };

    const end = (event: TouchEvent, cancelled: boolean) => {
      if (!findTouch(event)) return;
      gesture.touchId = null;
      if (!gesture.claimed) return;
      if (cancelled) {
        settle(gesture.mode === 'close');
        return;
      }
      const first = gesture.samples[0];
      const last = gesture.samples[gesture.samples.length - 1];
      const velocity = last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
      if (velocity > FLICK_VELOCITY) settle(true);
      else if (velocity < -FLICK_VELOCITY) settle(false);
      else settle(progress.current > 0.5);
    };
    const onTouchEnd = (event: TouchEvent) => end(event, false);
    const onTouchCancel = (event: TouchEvent) => end(event, true);

    root.addEventListener('touchstart', onTouchStart, { passive: true });
    root.addEventListener('touchmove', onTouchMove, { passive: false });
    root.addEventListener('touchend', onTouchEnd, { passive: true });
    root.addEventListener('touchcancel', onTouchCancel, { passive: true });
    return () => {
      root.removeEventListener('touchstart', onTouchStart);
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('touchend', onTouchEnd);
      root.removeEventListener('touchcancel', onTouchCancel);
      if (settling !== null) window.clearTimeout(settling);
    };
  }, [rootRef, panelRef, backdropRef]);

  return dragging;
}
