// Emails is one tool with three views, each still a grant of its own.

import { describe, expect, it } from 'vitest';
import {
  canOpenPath,
  canViewPage,
  canViewPath,
  EMAIL_VIEWS,
  EMAILS_HREF,
  menuPath,
  searchablePages,
  toolsForAccess,
} from './adminTools';

const VIEWS = EMAIL_VIEWS.map((view) => view.href as string);
const holding = (...pages: string[]) => ({ isAdmin: false, pages });

describe('Emails access', () => {
  it('opens all three views for whoever holds the tool', () => {
    const access = holding(EMAILS_HREF);
    expect(VIEWS.filter((view) => canViewPage(access, view))).toEqual(VIEWS);
    expect(VIEWS.filter((view) => canOpenPath(access, `${view}/some-id`))).toEqual(VIEWS);
  });

  it.each(VIEWS)('opens only %s for a grant of that view', (view) => {
    const access = holding(view);
    expect(toolsForAccess(access).map((tool) => tool.href)).toEqual([EMAILS_HREF]);
    expect(VIEWS.filter((v) => canViewPage(access, v))).toEqual([view]);
    expect(VIEWS.filter((v) => canViewPath(access, v))).toEqual([view]);
    const found = searchablePages(toolsForAccess(access), access).map((page) => page.href);
    expect(found.filter((href) => VIEWS.includes(href))).toEqual([view]);
  });

  it('shows the subscriber list to an admin with Newsletters, and to no other admin', () => {
    const admin = (...pages: string[]) => ({ isAdmin: true, pages });
    expect(canViewPage(admin('/admin/newsletters'), '/admin/subscribers')).toBe(true);
    expect(canViewPage(admin('/admin/journeys'), '/admin/subscribers')).toBe(false);
    expect(canViewPage(admin(), '/admin/subscribers')).toBe(false);
  });

  it('is what the menu highlights on each view, and not on Email Performance', () => {
    expect(menuPath('/admin/journeys/welcome')).toBe(EMAILS_HREF);
    expect(menuPath('/admin/email')).toBe('/admin/email');
  });
});
