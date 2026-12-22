// The link between a newsletter and the Campaigns tool. An issue's links carry
// its campaign slug as utm_campaign; this makes sure a campaign by that slug
// exists, so its visits, bookings and purchases have a row to land on.
//
// Called when an issue is made and again when it is approved and as it starts
// sending, since the slug can be changed in between. Not on every save: the
// page saves as someone types, and half a slug is not a campaign.

import { createCampaign } from '@pyre/webhook-core';
import { resolveDestination } from '@/lib/campaigns/links';
import { newsletterDefaults } from '@/lib/campaigns/newsletter';
import { todayYmd } from '@/lib/campaigns/phase';
import { LANDING_ORIGIN } from '@/lib/campaigns/server';
import { slugToName } from '@/lib/campaigns/slug';

const MONTHLY_RE = /^newsletter-(\d{4})-(0[1-9]|1[0-2])$/;

/** The monthly issue runs its calendar month; any other starts the day it is made or sent. */
function nameAndDates(slug: string, at: Date) {
  const month = MONTHLY_RE.exec(slug);
  return month
    ? newsletterDefaults(new Date(Number(month[1]), Number(month[2]) - 1, 1))
    : { name: slugToName(slug), startsAt: todayYmd(at), endsAt: '' };
}

/**
 * Creates the issue's campaign unless one by that slug exists, which is left
 * as it is: two issues can share one. Never throws and never holds up a
 * newsletter; false when it could not be made.
 */
export async function ensureNewsletterCampaign(
  issue: { id: string; campaign: string },
  actor: string,
  at: Date = new Date()
): Promise<boolean> {
  try {
    const home = resolveDestination(LANDING_ORIGIN, 'home', '');
    const result = await createCampaign({
      ...nameAndDates(issue.campaign, at),
      type: 'newsletter',
      destinationKind: 'home',
      destinationValue: '',
      destinationUrl: home.ok ? home.url : `${LANDING_ORIGIN}/`,
      notes: `Newsletter - its links report here. See it at /admin/newsletters/${issue.id}.`,
      goals: [],
      createdBy: actor,
    });
    if (result.ok || result.reason === 'slug_taken') return true;
    console.warn(`[Newsletter] No campaign made for ${issue.campaign}: ${result.reason}`);
  } catch (e) {
    console.warn(
      `[Newsletter] No campaign made for ${issue.campaign}: ${e instanceof Error ? e.message : e}`
    );
  }
  return false;
}
