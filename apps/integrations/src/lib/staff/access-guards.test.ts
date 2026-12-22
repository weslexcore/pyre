import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { USERS_HREF } from '@/components/admin/adminTools';
import { accessChangeProblem, holdsPeople, removalProblem } from './access-guards';

const pages = fc.uniqueArray(fc.constantFrom(USERS_HREF, '/admin/water', '/admin/schedule'));
const email = (index: number) => fc.constantFrom(null, `person-${index}@example.com`);

/** A roster the dashboard can be run with: an admin, and someone who can open People. */
const roster = fc
  .array(fc.record({ is_admin: fc.boolean(), pages, hasEmail: fc.boolean() }), {
    minLength: 1,
    maxLength: 5,
  })
  .map((people) =>
    people.map(({ is_admin, pages: held, hasEmail }, index) => ({
      id: String(index),
      email: hasEmail ? `person-${index}@example.com` : null,
      is_admin,
      pages: held,
    }))
  )
  .filter((rows) => rows.some((r) => r.is_admin) && rows.some(holdsPeople));

const change = fc.record({ isAdmin: fc.boolean(), pages, email: email(99) }, { requiredKeys: [] });

describe('access guards', () => {
  it('no allowed change leaves the dashboard without an admin or without someone on People', () => {
    fc.assert(
      fc.property(roster, fc.nat(), change, (rows, pick, wanted) => {
        const row = rows[pick % rows.length];
        fc.pre(accessChangeProblem(rows, row, false, wanted) === null);
        const after = rows.map((r) =>
          r === row
            ? {
                ...r,
                is_admin: wanted.isAdmin ?? r.is_admin,
                pages: wanted.pages ?? r.pages,
                email: wanted.email === undefined ? r.email : wanted.email,
              }
            : r
        );
        expect(after.some((r) => r.is_admin)).toBe(true);
        expect(after.some(holdsPeople)).toBe(true);
      })
    );
  });

  it('no allowed removal does either', () => {
    fc.assert(
      fc.property(roster, fc.nat(), (rows, pick) => {
        const row = rows[pick % rows.length];
        fc.pre(removalProblem(rows, row, false) === null);
        const after = rows.filter((r) => r !== row);
        expect(after.some((r) => r.is_admin)).toBe(true);
        expect(after.some(holdsPeople)).toBe(true);
      })
    );
  });

  // Two of everything, so only "it is you" can be the reason.
  const me = { id: '1', email: 'me@example.com', is_admin: true, pages: [USERS_HREF] };
  const rows = [me, { ...me, id: '2', email: 'other@example.com' }];

  it.each([
    ['their own admin access', { isAdmin: false }],
    ['their own access to People', { pages: ['/admin/water'] }],
    ['their own login email', { email: 'new@example.com' }],
  ])('nobody takes away %s', (_, wanted) => {
    expect(accessChangeProblem(rows, me, true, wanted)).toMatch(/your own/);
    expect(accessChangeProblem(rows, me, false, wanted)).toBeNull();
  });

  it('nobody removes themselves', () => {
    expect(removalProblem(rows, me, true)).toMatch(/your own/);
    expect(removalProblem(rows, me, false)).toBeNull();
  });
});
