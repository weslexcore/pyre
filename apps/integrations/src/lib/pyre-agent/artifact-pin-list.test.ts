import { describe, expect, it } from 'vitest';
import { cleanPinIds, MAX_ARTIFACT_PINS, togglePinId } from './artifact-pin-list';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('cleanPinIds', () => {
  it('keeps each id once, in order, lowercased', () => {
    expect(cleanPinIds([B, A.toUpperCase(), B])).toEqual([B, A]);
    expect(cleanPinIds([])).toEqual([]);
  });

  it('refuses anything but a short list of ids', () => {
    expect(cleanPinIds('x')).toBeNull();
    expect(cleanPinIds([A, 'not-an-id'])).toBeNull();
    expect(cleanPinIds(Array.from({ length: MAX_ARTIFACT_PINS + 1 }, () => A))).toBeNull();
  });
});

describe('togglePinId', () => {
  it('pins at the end and unpins in place', () => {
    expect(togglePinId([A], B, true)).toEqual([A, B]);
    expect(togglePinId([A, B], A, true)).toEqual([B, A]);
    expect(togglePinId([A, B], A, false)).toEqual([B]);
  });
});
