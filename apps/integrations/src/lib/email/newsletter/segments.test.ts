import { describe, expect, it } from 'vitest';
import { searchFilters } from './segments';

describe('the subscriber search', () => {
  it('looks for each word in every column', () => {
    expect(searchFilters(' Ana  reyes ')).toEqual([
      'first_key.like."%ana%",last_key.like."%ana%",email.like."%ana%",source.like."%ana%"',
      'first_key.like."%reyes%",last_key.like."%reyes%",email.like."%reyes%",source.like."%reyes%"',
    ]);
    expect(searchFilters('  ')).toEqual([]);
  });

  it('compares a phone number by its digits, however it is typed', () => {
    const [area, rest] = searchFilters('(757) 555-0123');
    expect(area).toContain('phone_key.like."%757%"');
    expect(rest).toContain('phone_key.like."%5550123%"');
    expect(searchFilters('ana7')[0]).not.toContain('phone_key');
  });

  it('takes wildcards, quotes and commas as text', () => {
    expect(searchFilters('a_"b,c')[0]).toMatch(/^first_key\.like\."%a\\\\_\\"b,c%",/);
  });
});
