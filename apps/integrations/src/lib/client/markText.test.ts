import { describe, expect, it } from 'vitest';
import { locate, marksOf, normalizeMark } from './markText';

describe('marksOf', () => {
  it('reads the words an address asks to have marked', () => {
    expect(marksOf('?view=week&mark=Sam+Rivera')).toEqual(['Sam Rivera']);
    expect(marksOf('mark=Shock%20the%20tub&mark=ppm')).toEqual(['Shock the tub', 'ppm']);
    expect(marksOf('?view=week')).toEqual([]);
  });

  it('drops what is too short to find, repeats, and anything past the third', () => {
    expect(marksOf('?mark=a&mark=++&mark=**')).toEqual([]);
    expect(marksOf('?mark=one&mark=one&mark=two&mark=three&mark=four')).toEqual([
      'one',
      'two',
      'three',
    ]);
  });
});

describe('normalizeMark', () => {
  it('drops markdown emphasis and folds case, quotes and whitespace', () => {
    expect(normalizeMark('  **Shock**  the `tub`\n weekly ')).toBe('shock the tub weekly');
    expect(normalizeMark('Don\u{2019}t \u{201c}skip\u{201d}')).toBe('don\'t "skip"');
  });
});

describe('locate', () => {
  it('finds words inside one text', () => {
    expect(locate(['Add 2 oz of shock weekly.'], 'shock weekly')).toEqual({
      start: { node: 0, offset: 12 },
      end: { node: 0, offset: 24 },
    });
  });

  it('finds words that run across inline elements and line breaks', () => {
    // <p>Add <strong>2 oz</strong>\n   of shock</p>
    expect(locate(['Add ', '2 oz', '\n   of shock'], '**2 oz** of shock')).toEqual({
      start: { node: 1, offset: 0 },
      end: { node: 2, offset: 12 },
    });
  });

  it('is null when the words are not there', () => {
    expect(locate(['Add 2 oz of shock.'], 'chlorine')).toBeNull();
    expect(locate([], 'chlorine')).toBeNull();
    expect(locate(['anything'], '*')).toBeNull();
  });
});
