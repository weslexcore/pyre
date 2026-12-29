// Pyre Agent's read of the business numbers: revenue, labor and operating
// costs, profit, attendance, occupancy and members over a date range, by day,
// week or month (lib/business/overview), for whoever holds the grant. Momence
// is never called on this path. Server-only.

import { hasBusinessData } from '@/components/admin/adminTools';
import { businessOverview } from '@/lib/business/overview';
import type { AgentRead } from './types';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function date(value: unknown): string | null {
  return typeof value === 'string' && DATE_RE.test(value) ? value : null;
}

export const businessOverviewRead: AgentRead = {
  canRead: hasBusinessData,
  noAccess:
    'This person has not been given the business numbers, so revenue, costs and attendance are not theirs to see; an admin can tick them under Pyre Agent on /admin/users.',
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
