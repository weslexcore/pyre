// How one journey is doing over the last 7 / 30 / 90 days (see
// lib/email/journeys/performance.ts, shared with Pyre Agent's journey read).
// The website side (visits, bookings, purchases) comes from the journey's
// linked campaign in the shared campaign performance report; the Performance
// tab shows both.

import type { APIRoute } from 'astro';
import { journeyPerformance, performanceDays } from '@/lib/email/journeys/performance';
import { beginRead, json, storeError } from '@/lib/http/route';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, params, url }) => {
  const ready = await beginRead(cookies, '/admin/journeys');
  if (ready instanceof Response) return ready;

  const days = performanceDays(url.searchParams.get('days') ?? '');
  try {
    const body = await journeyPerformance(ready.db, params.id ?? '', days);
    if (!body) return json({ error: 'Journey not found' }, 404);
    return json(body);
  } catch (e) {
    return storeError('Journeys', e);
  }
};
