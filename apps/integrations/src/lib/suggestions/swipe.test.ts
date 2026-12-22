import { describe, expect, it } from 'vitest';
import { suggestionSwipeAction } from './swipe';

const both = { approve: true, dismiss: true };

describe('suggestionSwipeAction', () => {
  it('approves to the right and dismisses to the left', () => {
    expect(suggestionSwipeAction(80, both)).toBe('approve');
    expect(suggestionSwipeAction(-80, both)).toBe('dismiss');
  });

  it('does nothing without movement', () => {
    expect(suggestionSwipeAction(0, both)).toBeNull();
  });

  it('leaves a direction dead when its decision is not offered', () => {
    expect(suggestionSwipeAction(80, { approve: false, dismiss: true })).toBeNull();
    expect(suggestionSwipeAction(-80, { approve: false, dismiss: true })).toBe('dismiss');
    expect(suggestionSwipeAction(-80, { approve: true, dismiss: false })).toBeNull();
    expect(suggestionSwipeAction(80, { approve: true, dismiss: false })).toBe('approve');
  });
});
