import { describe, expect, it } from 'vitest';
import { listParam, matchPeople } from './linkFilters';

describe('listParam', () => {
  it('reads a comma list, tidy and capped', () => {
    const params = new URLSearchParams('people=Sam,+Casey+Lee,,Sam&people=Ana');
    expect(listParam(params, 'people')).toEqual(['Sam', 'Casey Lee', 'Ana']);
    expect(listParam(params, 'people', 2)).toEqual(['Sam', 'Casey Lee']);
    expect(listParam(params, 'status')).toEqual([]);
  });
});

describe('matchPeople', () => {
  const staff = [
    { id: '1', name: 'Sam Rivera' },
    { id: '2', name: 'Sam Kim' },
    { id: '3', name: 'Casey Lee' },
    { id: '4', name: null },
  ];
  const match = (wanted: string[]) =>
    matchPeople(
      wanted,
      staff,
      (s) => s.id,
      (s) => s.name
    );

  it('matches a whole name, a first name, and a name cut short', () => {
    expect(match(['casey lee'])).toEqual(['3']);
    expect(match(['Casey'])).toEqual(['3']);
    expect(match(['Sam K'])).toEqual(['2']);
  });

  it('picks everyone who shares a first name', () => {
    expect(match(['sam'])).toEqual(['1', '2']);
  });

  it('matches a key, and nobody for a name nobody has', () => {
    expect(match(['3', 'Jo'])).toEqual(['3']);
    expect(match(['Sa'])).toEqual([]);
  });
});
