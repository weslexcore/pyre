// What some staff may see and others may not, on pages both of them hold:
// pay, why someone wants a sub, draft shifts, and other people's incident reports. The
// server leaves it out of the answer, so it is read from the answer: a
// screen that only hides it would still have sent it.

import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { ADMIN, EVERY_PAGE, MANAGER, type Role, STAFF, STAFF_2 } from './roles';
import { expect, test } from './schedule-helpers';

test.describe('private data', { tag: DESKTOP_ONLY_TAG }, () => {
  test('pay rates reach payroll and the person paid, nobody else', async ({
    as,
    seedShift,
    staffId,
  }) => {
    const shift = await seedShift({ staff: [STAFF] });
    const samId = await staffId(STAFF);
    const samsPayAsSeenBy = async (role: Role) => {
      const response = await (await as(role)).get(
        `/api/admin/schedule-board?start=${shift.date}&end=${shift.date}`
      );
      expect(response.status(), role.email).toBe(200);
      const { staff } = (await response.json()) as {
        staff: { id: string; pay_rate: number | null }[];
      };
      const sam = staff.find((person) => person.id === samId);
      expect(sam, `${role.email} sees Sam on the board`).toBeDefined();
      return sam?.pay_rate ?? null;
    };

    // Everyone on the roster has a rate (the column's default), so a null is a redaction.
    expect(await samsPayAsSeenBy(ADMIN)).not.toBeNull();
    expect(await samsPayAsSeenBy(STAFF)).not.toBeNull();
    expect(await samsPayAsSeenBy(STAFF_2)).toBeNull();
    // Managing the schedule shows hours, not pay.
    expect(await samsPayAsSeenBy(MANAGER)).toBeNull();
  });

  test('why someone wants a sub reaches them and the managers, not the team', async ({
    as,
    seedShift,
  }) => {
    const shift = await seedShift({ staff: [STAFF] });
    const reason = `Medical appointment ${shift.label}`;
    const asked = await (await as(STAFF)).post('/api/admin/shift-sub', {
      data: { shiftId: shift.id, reason },
    });
    expect(asked.ok(), await asked.text()).toBe(true);

    const reasonAsSeenBy = async (role: Role) => {
      const response = await (await as(role)).get(
        `/api/admin/schedule-board?start=${shift.date}&end=${shift.date}`
      );
      const { subRequests } = (await response.json()) as {
        subRequests: { shift_id: string; reason: string | null }[];
      };
      const sub = subRequests.find((request) => request.shift_id === shift.id);
      expect(sub, `${role.email} sees the open sub`).toBeDefined();
      return sub?.reason;
    };
    expect(await reasonAsSeenBy(STAFF)).toBe(reason);
    expect(await reasonAsSeenBy(MANAGER)).toBe(reason);
    expect(await reasonAsSeenBy(STAFF_2)).toBeNull();
  });

  test('a draft shift reaches the managers, not the team', async ({ as, seedShift, db }) => {
    const shift = await seedShift({ staff: [STAFF] });
    const seenBy = async (role: Role) => {
      // Asked for by name: the team asking for drafts does not get them.
      const response = await (await as(role)).get(
        `/api/admin/schedule-board?start=${shift.date}&end=${shift.date}&includeDrafts=1`
      );
      expect(response.status(), role.email).toBe(200);
      const { shifts } = (await response.json()) as { shifts: { id: string }[] };
      return shifts.some(({ id }) => id === shift.id);
    };
    expect(await seenBy(STAFF), 'published').toBe(true);
    await db.from('shifts').update({ is_draft: true }).eq('id', shift.id).throwOnError();
    expect(await seenBy(STAFF)).toBe(false);
    expect(await seenBy(MANAGER)).toBe(true);
  });

  test('an incident report reaches its reporter and the managers, not everyone on the page', async ({
    as,
    db,
  }, testInfo) => {
    const description = uniqueTag(testInfo, 'Guest fainted by the plunge');
    const admin = await as(ADMIN);
    const filed = await admin.post('/api/admin/incidents', {
      data: {
        category: 'other',
        severity: 'minor',
        occurredAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        area: 'other',
        areaDetail: 'Plunge deck',
        description,
        immediateActions: 'Sat them down with water.',
      },
    });
    expect(filed.status(), await filed.text()).toBe(201);
    const { id } = ((await filed.json()) as { incident: { id: string } }).incident;

    try {
      expect((await admin.get(`/api/admin/incidents?id=${id}`)).status()).toBe(200);

      const other = await as(EVERY_PAGE);
      const list = await other.get('/api/admin/incidents');
      expect(list.status()).toBe(200);
      expect(await list.text()).not.toContain(description);
      // Not found, whether or not it exists: they can't probe for reports.
      expect((await other.get(`/api/admin/incidents?id=${id}`)).status()).toBe(404);
      const changed = await other.patch('/api/admin/incidents', {
        data: { id, description: 'Nothing happened.' },
      });
      expect(changed.status()).toBe(404);
    } finally {
      await db.from('incidents').delete().eq('id', id);
    }
  });
});
