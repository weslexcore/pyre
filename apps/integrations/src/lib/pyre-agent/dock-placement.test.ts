import { describe, expect, it } from 'vitest';
import { placeLauncher, placeWindow, type Rect } from './dock-placement';

const desk = { width: 1280, height: 800 };
const phone = { width: 390, height: 664 };
const rect = (left: number, top: number, right: number, bottom: number): Rect => ({
  left,
  top,
  right,
  bottom,
});
const none = () => [];

const launcher = (view: typeof desk, obstacles: Rect[], content: () => Rect[] = none) =>
  placeLauncher({ view, homeBottom: 16, obstacles, content });

describe('placeLauncher', () => {
  it('stays in its corner while that is clear', () => {
    expect(launcher(desk, [])).toBeNull();
    expect(launcher(desk, [rect(416, 200, 864, 600)])).toBeNull();
  });

  it('stands beside a drawer on the right, at the same height', () => {
    expect(launcher(desk, [rect(768, 0, 1280, 800)])).toEqual({ right: 524, bottom: 16, size: 48 });
  });

  it('stands over a notice in its corner rather than far to its side', () => {
    expect(launcher(desk, [rect(900, 740, 1264, 784)])).toEqual({
      right: 16,
      bottom: 72,
      size: 48,
    });
  });

  it('fits the strip above a phone’s sheet, smaller', () => {
    expect(launcher(phone, [rect(0, 53, 390, 664)])).toEqual({ right: 16, bottom: 617, size: 40 });
  });

  it('finds a bare spot in a dialog that fills the screen, and keeps it while it is bare', () => {
    const full = [rect(0, 0, 390, 664)];
    const content = [rect(0, 0, 390, 60), rect(20, 500, 370, 664)];
    const spot = launcher(phone, full, () => content);
    if (!spot) throw new Error('no spot');
    const top = phone.height - spot.bottom - spot.size;
    expect(top).toBeGreaterThanOrEqual(60);
    expect(top + spot.size).toBeLessThanOrEqual(500);
    const again = (taken: Rect[]) =>
      placeLauncher({
        view: phone,
        homeBottom: 16,
        obstacles: full,
        content: () => taken,
        current: spot,
      });
    expect(again([rect(0, 0, 390, 60)])).toEqual(spot);
    expect(again([rect(0, 400, 390, 664)])).not.toEqual(spot);
  });
});

describe('placeWindow', () => {
  const place = (width: number, obstacles: Rect[]) =>
    placeWindow({ view: { width, height: 800 }, top: 104, bottom: 784, obstacles });

  it('stays while its corner is clear', () => {
    expect(place(1280, [rect(0, 0, 500, 800)])).toBeNull();
  });

  it('stands left of a drawer', () => {
    expect(place(1280, [rect(768, 0, 1280, 800)])).toEqual({ right: 528, width: 420 });
  });

  it('narrows to the space beside a centred dialog', () => {
    expect(place(1280, [rect(416, 200, 864, 600)])).toEqual({ right: 16, width: 384 });
  });

  it('has nowhere to go beside a wide one', () => {
    expect(place(1280, [rect(304, 200, 976, 600)])).toBe('none');
    expect(place(800, [rect(288, 0, 800, 800)])).toBe('none');
  });
});
