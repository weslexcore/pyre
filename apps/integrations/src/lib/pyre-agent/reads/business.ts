// Pyre Agent's read of the Business page (/admin/business): revenue, labor
// and operating costs, profit, attendance, occupancy and members over a date
// range, by day, week or month. It is the page's own read
// (pages/api/admin/business-overview), so the numbers match what the page
// shows, behind the same grant. Momence is never called on this path.
// Server-only.

import { BUSINESS_TOOL, canViewPage } from '@/components/admin/adminTools';
import { businessOverview } from '@/pages/api/admin/business-overview';
import type { AgentRead } from './types';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function date(value: unknown): string | null {
  return typeof value === 'string' && DATE_RE.test(value) ? value : null;
}

export const businessOverviewRead: AgentRead = {
  canRead: (access) => canViewPage(access, BUSINESS_TOOL.href),
  noAccess:
    'This person does not hold the Business page (/admin/business), so revenue, costs and attendance are not theirs to see; an admin can grant it on /admin/users.',
  async read(db, _reader, input) {
    const params = new URLSearchParams();
    if (input.group === 'day' || input.group === 'week' || input.group === 'month') {
      params.set('group', input.group);
    }
    // from/to is what every other read calls the window.
    const start = date(input.start) ?? date(input.from);
    const end = date(input.end) ?? date(input.to);
    if (start && end) {
      params.set('start', start);
      params.set('end', end);
    } else if (start || end) {
      return { error: 'Give both start and end (YYYY-MM-DD), or neither for the last eight weeks' };
    }
    const response = await businessOverview(db, params);
    const body = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      return {
        error: typeof body.error === 'string' ? body.error : 'The business read failed',
        status: response.status,
      };
    }
    return body;
  },
};
