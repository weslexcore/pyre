// Campaign performance report for /admin/campaigns/performance and each
// campaign's stats panel. The report itself (short-link clicks from the
// shared store, visits, signups, bookings and purchases attributed by
// first-touch utm_campaign in PostHog) is built and cached in
// lib/campaigns/performance-report, which Pyre Agent's campaign_performance
// read shares.
//
// `?campaign=<slug>` narrows a report to one campaign for the detail page. It
// is applied after the cache, so the detail page never costs a PostHog query
// of its own. `?fresh=1` skips the five-minute cache.

import type { APIRoute } from 'astro';
import { requireAnyPage } from '@/lib/auth/admin';
import {
  ALLOWED_DAYS,
  getPerformanceReport,
  onlyCampaign,
} from '@/lib/campaigns/performance-report';
import { json } from '@/lib/http/route';

export { buildRollupQuery } from '@/lib/campaigns/performance-report';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, url }) => {
  // Read-only, so the Journeys page can show a journey's linked campaign too.
  const gate = await requireAnyPage(cookies, ['/admin/campaigns', '/admin/journeys']);
  if (gate instanceof Response) return gate;

  const daysRaw = Number.parseInt(url.searchParams.get('days') ?? '', 10);
  const days = ALLOWED_DAYS.includes(daysRaw) ? daysRaw : 30;
  const campaignSlug = url.searchParams.get('campaign');

  try {
    const report = await getPerformanceReport(days, {
      fresh: url.searchParams.get('fresh') === '1',
    });
    return json(onlyCampaign(report, campaignSlug));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return json({ error: message }, 500);
  }
};
