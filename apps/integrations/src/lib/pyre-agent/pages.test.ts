import { describe, expect, it } from 'vitest';
import { SCHEDULE_MANAGE } from '@/components/admin/adminTools';
import { pagesForAgent, resolvePage } from './pages';

const employee = { isAdmin: false, pages: ['/admin/ask', '/admin/schedule'] };
const manager = { isAdmin: false, pages: ['/admin/ask', '/admin/schedule', SCHEDULE_MANAGE] };

describe('pagesForAgent', () => {
  it('lists the pages a person holds and their sub-pages, and no others', () => {
    const urls = pagesForAgent(employee).pages.map((page) => page.url);
    expect(urls).toContain('/admin/schedule');
    expect(urls).toContain('/admin/schedule/timesheet');
    expect(urls).toContain('/admin/notifications');
    expect(urls).not.toContain('/admin/inventory');
    // A sub-page that asks for the manage side.
    expect(urls).not.toContain('/admin/schedule/settings');
    expect(pagesForAgent(manager).pages.map((page) => page.url)).toContain(
      '/admin/schedule/settings'
    );
  });

  it('says how to open the schedule on a week, and the manage views only to a manager', () => {
    const views = (access: typeof employee) =>
      pagesForAgent(access).pages.find((page) => page.url === '/admin/schedule')?.views ?? '';
    expect(views(employee)).toContain('?view=week&date=YYYY-MM-DD');
    expect(views(employee)).not.toContain('uncovered');
    expect(views(manager)).toContain('?view=uncovered');
    // Whose shifts to show is the manage side's filter; My shifts is everyone's.
    expect(views(employee)).toContain('&mine=1');
    expect(views(employee)).not.toContain('&people=');
    expect(views(manager)).toContain('&people=');
  });
});

describe('resolvePage', () => {
  it('opens a page the person holds, keeping the view and the anchor', () => {
    expect(resolvePage(employee, '/admin/schedule?view=week&date=2026-12-21')).toEqual({
      ok: true,
      url: '/admin/schedule?view=week&date=2026-12-21',
      title: 'Staff Schedule',
    });
    expect(resolvePage(employee, ' /admin/schedule/timesheet/ ')).toMatchObject({
      ok: true,
      url: '/admin/schedule/timesheet',
      title: 'Timesheet (Staff Schedule)',
    });
    expect(resolvePage(employee, '/admin')).toMatchObject({ ok: true, url: '/admin' });
  });

  it('adds the words to highlight to the address', () => {
    expect(resolvePage(employee, '/admin/schedule/timesheet#top', '  Sam   Rivera ')).toMatchObject(
      { ok: true, url: '/admin/schedule/timesheet?mark=Sam+Rivera#top' }
    );
    expect(
      resolvePage(employee, '/admin/schedule?view=week&date=2026-12-21', 'Set Up A')
    ).toMatchObject({ ok: true, url: '/admin/schedule?view=week&date=2026-12-21&mark=Set+Up+A' });
    // Nothing worth finding adds nothing.
    expect(resolvePage(employee, '/admin/schedule', ' * ')).toMatchObject({
      ok: true,
      url: '/admin/schedule',
    });
  });

  it('refuses a page the person does not hold', () => {
    expect(resolvePage(employee, '/admin/inventory')).toMatchObject({ ok: false, status: 403 });
    expect(resolvePage(employee, '/admin/schedule/settings')).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(resolvePage(manager, '/admin/schedule/settings')).toMatchObject({ ok: true });
  });

  it('opens nothing outside the dashboard', () => {
    for (const url of [
      '',
      'https://example.com/admin/schedule',
      '//example.com/admin/schedule',
      '/api/admin/users',
      '/administrator',
      '/admin/../api/admin/users',
      '/admin/schedule\\..\\x',
      '/admin/sched ule',
      'javascript:alert(1)',
      42,
    ]) {
      expect(resolvePage(manager, url), String(url)).toMatchObject({ ok: false });
    }
  });
});
