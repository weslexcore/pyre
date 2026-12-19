import { describe, expect, it } from 'vitest';
import { greetingName, joinName, namePartsOf, parseName } from './name';

describe('staff names', () => {
  it('joins the parts, with or without a last name', () => {
    expect(joinName(' Maya ', ' Lin ')).toBe('Maya Lin');
    expect(joinName('Maya', '')).toBe('Maya');
  });

  it('reads the stored parts, and splits the full name when there are none', () => {
    expect(
      namePartsOf({ display_name: 'Mary Ann Lee', first_name: 'Mary Ann', last_name: 'Lee' })
    ).toEqual({ first: 'Mary Ann', last: 'Lee' });
    expect(namePartsOf({ display_name: 'Mary Ann Lee' })).toEqual({
      first: 'Mary',
      last: 'Ann Lee',
    });
    expect(greetingName({ display_name: 'Maya Lin' })).toBe('Maya');
  });

  it('needs a first name and keeps the whole within the limit', () => {
    expect(parseName(' Maya  Rose ', undefined)).toEqual({
      ok: true,
      first: 'Maya Rose',
      last: '',
    });
    expect(parseName(' ', 'Lin').ok).toBe(false);
    expect(parseName('a'.repeat(40), 'b'.repeat(20)).ok).toBe(false);
  });
});
