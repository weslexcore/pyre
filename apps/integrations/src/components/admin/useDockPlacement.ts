// Watches for what opens over the page and says where Pyre Agent should stand
// meanwhile (lib/pyre-agent/dock-placement). Two things count: a dialog
// marked aria-modal, as every drawer and dialog in the admin is, and
// anything marked data-dock-avoid (a notice in the launcher's corner), which
// only the launcher steps around. A dialog on its way out (inert) is already
// gone, so the way home starts with it. Dialogs the chat itself opened, inside
// its window, do not move it.

import { type RefObject, useEffect, useState } from 'react';
import {
  EDGE,
  type LauncherPlace,
  placeLauncher,
  placeWindow,
  type Rect,
  type WindowPlace,
} from '@/lib/pyre-agent/dock-placement';

export interface DockPlacement {
  /** A dialog is open over the page: Pyre Agent stands above its backdrop. */
  modal: boolean;
  /** Null: its own corner. */
  launcher: LauncherPlace | null;
  /** Null: its own corner. 'none': there is no room for it. */
  window: WindowPlace | 'none' | null;
}

const AT_HOME: DockPlacement = { modal: false, launcher: null, window: null };
const MODAL = '[aria-modal="true"]';
/** Let a scroll come to rest before looking for a bare spot again. */
const SCROLL_REST_MS = 180;

/**
 * Where an element comes to rest: its layout box, which a drawer still
 * sliding in (a transform) already has.
 */
function restingRect(el: HTMLElement): Rect {
  let left = el.offsetLeft;
  let top = el.offsetTop;
  for (let parent = el.offsetParent; parent instanceof HTMLElement; parent = parent.offsetParent) {
    // Offsets into <body> are from the top of the page, not of the screen.
    const page = parent === document.body;
    left += parent.offsetLeft + parent.clientLeft - (page ? window.scrollX : parent.scrollLeft);
    top += parent.offsetTop + parent.clientTop - (page ? window.scrollY : parent.scrollTop);
  }
  return { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight };
}

const CONTENT =
  'a, button, input, textarea, select, label, summary, img, video, svg, canvas, iframe, hr, [role="button"], [contenteditable="true"]';

/** The rects of what can be read or pressed in a dialog, on screen. */
function contentRects(panel: HTMLElement): Rect[] {
  const rects: Rect[] = [];
  const add = (rect: DOMRect) => {
    if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight) {
      rects.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
    }
  };
  for (const el of panel.querySelectorAll(CONTENT)) add(el.getBoundingClientRect());
  const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    if (!walker.currentNode.nodeValue?.trim()) continue;
    range.selectNodeContents(walker.currentNode);
    for (const rect of range.getClientRects()) add(rect);
  }
  return rects;
}

/** The launcher's height off the bottom edge, which admin.css sets per page. */
function homeBottom(): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--pyre-agent-bottom');
  return Number.parseFloat(value) || EDGE;
}

export function useDockPlacement(
  windowRef: RefObject<HTMLElement | null>,
  /** Below this the window is a full-screen sheet, with no beside to stand in. */
  phoneQuery: string
): DockPlacement {
  const [placement, setPlacement] = useState<DockPlacement>(AT_HOME);

  useEffect(() => {
    let current = AT_HOME;
    let frame = 0;
    let rest = 0;
    let watched: HTMLElement[] = [];

    const measure = () => {
      frame = 0;
      const shown = (selector: string) =>
        [...document.querySelectorAll<HTMLElement>(selector)].filter(
          (el) => el.offsetWidth > 0 && !el.closest('[inert]') && !windowRef.current?.contains(el)
        );
      const modals = shown(MODAL);
      const obstacles = [...modals, ...shown('[data-dock-avoid]')];
      if (obstacles.length !== watched.length || obstacles.some((el, i) => el !== watched[i])) {
        sizes.disconnect();
        for (const el of obstacles) sizes.observe(el);
        watched = obstacles;
      }

      let next = AT_HOME;
      if (obstacles.length > 0) {
        const view = { width: document.documentElement.clientWidth, height: window.innerHeight };
        const modalRects = modals.map(restingRect);
        const bottom = windowRef.current
          ? Number.parseFloat(getComputedStyle(windowRef.current).bottom) || EDGE
          : EDGE;
        next = {
          modal: modals.length > 0,
          launcher: placeLauncher({
            view,
            homeBottom: homeBottom(),
            obstacles: obstacles.map(restingRect),
            content: () => obstacles.flatMap(contentRects),
            current: current.launcher,
          }),
          window:
            modals.length === 0
              ? null
              : window.matchMedia(phoneQuery).matches
                ? 'none'
                : placeWindow({
                    view,
                    top: Math.max(0, view.height - bottom - Math.min(680, view.height - 96)),
                    bottom: view.height - bottom,
                    obstacles: modalRects,
                  }),
        };
      }
      if (JSON.stringify(next) === JSON.stringify(current)) return;
      current = next;
      setPlacement(next);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const onScroll = () => {
      if (watched.length === 0) return;
      window.clearTimeout(rest);
      rest = window.setTimeout(schedule, SCROLL_REST_MS);
    };

    const sizes = new ResizeObserver(schedule);
    // <html> outlives the router's swap of <body>.
    const tree = new MutationObserver(schedule);
    tree.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'hidden', 'inert', 'aria-modal'],
    });
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    schedule();
    return () => {
      tree.disconnect();
      sizes.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('scroll', onScroll, { capture: true });
      window.clearTimeout(rest);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [windowRef, phoneQuery]);

  return placement;
}
