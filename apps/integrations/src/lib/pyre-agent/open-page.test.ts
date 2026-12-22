import { describe, expect, it } from 'vitest';
import { isDashboardAddress, openedPageOf } from './open-page';

describe('openedPageOf', () => {
  it('reads the page out of an open_page result', () => {
    const output = JSON.stringify(
      { open: { url: '/admin/schedule?view=week&date=2026-12-21', title: 'Staff Schedule' } },
      null,
      2
    );
    expect(openedPageOf(output)).toEqual({
      url: '/admin/schedule?view=week&date=2026-12-21',
      title: 'Staff Schedule',
    });
  });

  it('opens nothing for a refusal, a cut result, or an address outside the dashboard', () => {
    expect(openedPageOf(undefined)).toBeNull();
    expect(openedPageOf(JSON.stringify({ error: 'does not hold that page' }))).toBeNull();
    expect(openedPageOf('{"open": {"url": "/admin/sch')).toBeNull();
    expect(openedPageOf(JSON.stringify({ open: { url: 'https://example.com/admin' } }))).toBeNull();
    expect(openedPageOf(JSON.stringify({ open: { url: '//example.com/admin' } }))).toBeNull();
    expect(openedPageOf(JSON.stringify({ open: { url: '/api/admin/users' } }))).toBeNull();
  });
});

describe('isDashboardAddress', () => {
  it('is a path under /admin and nothing else', () => {
    expect(isDashboardAddress('/admin')).toBe(true);
    expect(isDashboardAddress('/admin/sops/closing#steps')).toBe(true);
    expect(isDashboardAddress('/admin?x=1')).toBe(true);
    expect(isDashboardAddress('/administrator')).toBe(false);
    expect(isDashboardAddress('/admin/a b')).toBe(false);
    expect(isDashboardAddress('javascript:alert(1)')).toBe(false);
    expect(isDashboardAddress(null)).toBe(false);
  });
});
