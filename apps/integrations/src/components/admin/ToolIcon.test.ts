import { describe, expect, it } from 'vitest';
import { ADMIN_TOOLS, STAFF_PAGES } from './adminTools';
import { hasToolIcon, toolIconHref } from './ToolIcon';

describe('tool icons', () => {
  it('has an icon for every page in the dashboard and the nav menu', () => {
    const hrefs = ['/admin', ...STAFF_PAGES, ...ADMIN_TOOLS].map((page) =>
      typeof page === 'string' ? page : page.href
    );
    expect(hrefs.filter((href) => !hasToolIcon(href))).toEqual([]);
  });

  it('gives a link under a tool that tool’s icon', () => {
    expect(toolIconHref('/admin')).toBe('/admin');
    expect(toolIconHref('/admin/schedule/timesheet')).toBe('/admin/schedule');
    expect(toolIconHref('/admin/schedule-lint')).toBe('/admin/schedule-lint');
    expect(toolIconHref('/admin/boards/rentals#card-1')).toBe('/admin/boards');
    expect(toolIconHref('/admin/shift-notes?q=a/b#note-1')).toBe('/admin/shift-notes');
    expect(toolIconHref('/admin/nothing-here')).toBeNull();
  });
});
