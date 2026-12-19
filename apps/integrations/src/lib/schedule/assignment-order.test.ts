import { describe, expect, it } from 'vitest';
import { orderAssignments } from './assignment-order';

const names: Record<string, string> = { a: 'Avery', b: 'Blake', c: 'Casey' };
const nameOf = (id: string) => names[id] ?? '';
const row = (id: string, staff_id: string, created_at: string, starts_at = '09:00:00') => ({
  id,
  staff_id,
  created_at,
  starts_at,
});
const staff = (rows: Array<{ staff_id: string }>) => rows.map((r) => r.staff_id);

describe('orderAssignments', () => {
  it('lists people in the order they were put on the shift', () => {
    const rows = [
      row('1', 'c', '2026-12-01T10:00:02.000000+00:00'),
      row('2', 'a', '2026-12-01T10:00:03.000000+00:00'),
      row('3', 'b', '2026-12-01T10:00:01.000000+00:00'),
    ];
    expect(staff(orderAssignments(rows, nameOf))).toEqual(['b', 'c', 'a']);
  });

  it('keeps everyone in place whatever order the rows arrive in, and when hours change', () => {
    const rows = [
      row('1', 'c', '2026-12-01T10:00:01+00:00'),
      row('2', 'a', '2026-12-01T10:00:02+00:00'),
      row('3', 'b', '2026-12-01T10:00:03+00:00'),
    ];
    const edited = [rows[2], { ...rows[0], starts_at: '12:00:00' }, rows[1]];
    expect(staff(orderAssignments(edited, nameOf))).toEqual(['c', 'a', 'b']);
  });

  it('orders rows written together by name, then id', () => {
    const at = '2026-12-01T10:00:00+00:00';
    const rows = [row('9', 'c', at), row('5', 'a', at), row('7', 'b', at), row('1', 'b', at)];
    expect(orderAssignments(rows, nameOf).map((r) => r.id)).toEqual(['5', '1', '7', '9']);
  });

  it('does not change the list it is given', () => {
    const rows = [
      row('1', 'b', '2026-12-02T00:00:00+00:00'),
      row('2', 'a', '2026-12-01T00:00:00+00:00'),
    ];
    orderAssignments(rows, nameOf);
    expect(staff(rows)).toEqual(['b', 'a']);
  });
});
