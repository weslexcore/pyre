// Where Pyre Agent stands when something opens over the page (a task's
// drawer, a dialog): the nearest place to its own corner that covers none of
// it. Pure geometry in viewport pixels, so it is tested without a browser;
// useDockPlacement measures and PyreAgentDock moves.

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Viewport {
  width: number;
  height: number;
}

/** The launcher's place, as the CSS that puts it there. */
export interface LauncherPlace {
  right: number;
  bottom: number;
  size: number;
}

/** The window's place: its distance from the right edge, and its width. */
export interface WindowPlace {
  right: number;
  width: number;
}

export const LAUNCHER_SIZE = 48;
/** For a strip the full size does not fit, such as above a phone's sheet. */
const SMALL_SIZE = 40;
export const EDGE = 16;
export const WINDOW_WIDTH = 420;
/** Narrower than this the chat is not worth reading. */
export const MIN_WINDOW_WIDTH = 320;
/** Between spots tried inside a dialog that fills the screen. */
const STEP = 8;

const overlaps = (a: Rect, b: Rect, gap = 0): boolean =>
  a.left < b.right + gap &&
  a.right > b.left - gap &&
  a.top < b.bottom + gap &&
  a.bottom > b.top - gap;

const square = (left: number, top: number, size: number): Rect => ({
  left,
  top,
  right: left + size,
  bottom: top + size,
});

function overlapArea(a: Rect, b: Rect): number {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? width * height : 0;
}

const placeOf = (rect: Rect, view: Viewport): LauncherPlace => ({
  right: view.width - rect.right,
  bottom: view.height - rect.bottom,
  size: rect.right - rect.left,
});

/**
 * The launcher's place clear of `obstacles`, nearest its corner (`homeBottom`
 * up from the bottom edge). Null: its corner is clear, stay. When they leave
 * no room on any side (a dialog the size of a phone's screen), the nearest
 * spot inside that holds none of `content()`, the rects of what can be read
 * or pressed there; `current` is kept while it is still such a spot, so the
 * launcher does not hop about as the dialog is scrolled.
 */
export function placeLauncher({
  view,
  homeBottom,
  obstacles,
  content,
  current,
}: {
  view: Viewport;
  homeBottom: number;
  obstacles: Rect[];
  content: () => Rect[];
  current?: LauncherPlace | null;
}): LauncherPlace | null {
  const home = square(
    view.width - EDGE - LAUNCHER_SIZE,
    view.height - homeBottom - LAUNCHER_SIZE,
    LAUNCHER_SIZE
  );
  if (!obstacles.some((rect) => overlaps(home, rect))) return null;

  const distance = (rect: Rect) => Math.hypot(rect.right - home.right, rect.bottom - home.bottom);
  const nearest = (spots: Rect[]): Rect | undefined =>
    spots.reduce<Rect | undefined>(
      (best, spot) => (!best || distance(spot) < distance(best) ? spot : best),
      undefined
    );

  // Beside, above or below what is in the way.
  for (const [size, gap, edge] of [
    [LAUNCHER_SIZE, 12, 12],
    [SMALL_SIZE, 6, 4],
  ]) {
    const lefts = [home.right - size, EDGE];
    const tops = [home.bottom - size, EDGE];
    for (const rect of obstacles) {
      lefts.push(rect.left - gap - size, rect.right + gap);
      tops.push(rect.top - gap - size, rect.bottom + gap);
    }
    const spot = nearest(
      lefts
        .flatMap((left) => tops.map((top) => square(left, top, size)))
        .filter(
          (rect) =>
            rect.left >= edge &&
            rect.top >= edge &&
            rect.right <= view.width - edge &&
            rect.bottom <= view.height - edge &&
            !obstacles.some((other) => overlaps(rect, other, gap - 1))
        )
    );
    if (spot) return placeOf(spot, view);
  }

  // Nowhere around it: a bare spot inside.
  const taken = content();
  if (current) {
    const held = square(
      view.width - current.right - current.size,
      view.height - current.bottom - current.size,
      current.size
    );
    if (
      held.left >= 0 &&
      held.top >= 0 &&
      held.right <= view.width &&
      held.bottom <= view.height &&
      !taken.some((rect) => overlaps(held, rect, 2))
    ) {
      return current;
    }
  }
  const spots: Rect[] = [];
  for (let top = view.height - 8 - SMALL_SIZE; top >= 8; top -= STEP) {
    for (let left = view.width - 8 - SMALL_SIZE; left >= 8; left -= STEP) {
      spots.push(square(left, top, SMALL_SIZE));
    }
  }
  const bare = nearest(spots.filter((spot) => !taken.some((rect) => overlaps(spot, rect, 4))));
  if (bare) return placeOf(bare, view);
  // Full to the brim: wherever it hides the least.
  let least = home;
  let hidden = Number.POSITIVE_INFINITY;
  for (const spot of spots) {
    const area = taken.reduce((sum, rect) => sum + overlapArea(spot, rect), 0);
    if (area < hidden || (area === hidden && distance(spot) < distance(least))) {
      least = spot;
      hidden = area;
    }
  }
  return placeOf(least, view);
}

/**
 * The open window's place clear of `obstacles`: null where its own corner is
 * clear, 'none' when nothing beside them is wide enough to chat in. `top` and
 * `bottom` are the window's own, which do not change.
 */
export function placeWindow({
  view,
  top,
  bottom,
  obstacles,
}: {
  view: Viewport;
  top: number;
  bottom: number;
  obstacles: Rect[];
}): WindowPlace | 'none' | null {
  const inWay = obstacles.filter((rect) => rect.top < bottom && rect.bottom > top);
  const home = { left: view.width - EDGE - WINDOW_WIDTH, right: view.width - EDGE, top, bottom };
  if (!inWay.some((rect) => overlaps(home, rect))) return null;

  // The free columns between them, from the right edge leftwards.
  let edge = view.width;
  const columns: { left: number; right: number }[] = [];
  for (const rect of [...inWay].sort((a, b) => b.right - a.right)) {
    if (rect.right < edge) columns.push({ left: rect.right, right: edge });
    edge = Math.min(edge, rect.left);
  }
  columns.push({ left: 0, right: edge });
  const column = columns.find(({ left, right }) => right - left - 2 * EDGE >= MIN_WINDOW_WIDTH);
  if (!column) return 'none';
  return {
    right: view.width - column.right + EDGE,
    width: Math.min(WINDOW_WIDTH, column.right - column.left - 2 * EDGE),
  };
}
