import { describe, expect, it } from 'vitest';
import { firstNameOf, joinName, namePartsOf, parseName, shortNameOf, withShortNames } from './name';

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
    expect(firstNameOf({ display_name: 'Maya Lin' })).toBe('Maya');
    expect(
      firstNameOf({ display_name: 'Mary Ann Lee', first_name: 'Mary Ann', last_name: 'Lee' })
    ).toBe('Mary Ann');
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

describe('withShortNames', () => {
  const short = (...names: string[]) =>
    withShortNames(names.map((display_name) => ({ display_name }))).map(shortNameOf);

  it('adds a last initial only for people who share a first name', () => {
    expect(short('Sam Lee', 'sam ruiz', 'Maya Lin')).toEqual(['Sam L.', 'sam R.', 'Maya']);
  });

  it('uses the full name where the initial is shared too', () => {
    expect(short('Sam Lee', 'Sam Long', 'Sam Ruiz')).toEqual(['Sam Lee', 'Sam Long', 'Sam R.']);
  });

  it('leaves someone with no last name as they are', () => {
    expect(short('Sam', 'Sam Lee')).toEqual(['Sam', 'Sam L.']);
  });

  it('answers nothing for no row', () => {
    expect(shortNameOf(undefined)).toBeUndefined();
  });
});
