// Pyre Agent's area reads: checklist runs, the asker's notifications, guests
// (who's coming, check-ins, profiles), lost & found, photos and the files people attached, the suggestions queue,
// schedule lint, find a time, campaigns and their performance, email stats,
// journeys, newsletters, the email templates, the events an email can feature,
// the mailing list and its segments, the business numbers, and the Social
// page's designs and brand guide (the design writes are in ./social).
// Each is one op on the
// integrations app's /api/agent/pyre, called as
// the person in the conversation; that side owns the grant check, the
// filters, and what each person may see (lib/pyre-agent/reads there). Every
// read takes filters, so a call brings in only the slice the question needs.
//
// The session's scope lists the reads this person may call (`reads`, from
// each read's own page grant); a read outside it is refused here, before the
// network, and the integrations app checks the live grant again anyway.

import { postAgentApi } from '../api';
import { groupOfRead, type KnowledgeScope, switchedOffError } from '../role';

/** Every area read, with the page a person needs for it (for the refusal). */
export const AREA_READS = {
  checklist_runs: 'the SOPs page (/admin/sops)',
  my_notifications: 'the dashboard',
  lost_found: 'the Lost & Found page (/admin/lost-found)',
  photos: 'any page that holds photos (SOPs, Shift Notes, Lost & Found or Boards)',
  media: 'the page that file is on (SOPs, Shift Notes, Lost & Found or Boards)',
  suggestions: 'Pyre Agent',
  schedule_lint: 'the Schedule Lint page (/admin/schedule-lint)',
  find_a_time: 'the manage side of the schedule (schedule:manage)',
  guest_sessions: 'the Guests page (/admin/guests)',
  guest_checkins: 'the Guests page (/admin/guests)',
  guest_profile: 'the Guests page (/admin/guests)',
  campaigns: 'the Campaigns or Journeys page',
  campaign_performance: 'the Campaigns or Journeys page',
  email_stats: 'the Performance view of Emails (/admin/email)',
  journeys: 'the Journeys view of Emails (/admin/journeys)',
  journey: 'the Journeys view of Emails (/admin/journeys)',
  newsletters: 'the Newsletters view of Emails (/admin/newsletters)',
  newsletter: 'the Newsletters view of Emails (/admin/newsletters)',
  email_templates: 'the Templates view of Emails (/admin/email-templates)',
  email_events: 'the Newsletters, Journeys or Templates view of Emails',
  subscribers: 'the Subscribers view of Emails (/admin/subscribers)',
  segments: 'the Subscribers view of Emails (/admin/subscribers)',
  business_overview: 'the business numbers (ticked under Pyre Agent)',
  momence: 'admin access (querying Momence directly is for admins)',
  stripe: 'admin access (querying Stripe is for admins)',
  social_designs: 'the Social & Print page (/admin/social)',
  social_design: 'the Social & Print page (/admin/social)',
  social_guide: 'the Social & Print page (/admin/social)',
} as const;

export type AreaRead = keyof typeof AREA_READS;

export function canRead(scope: KnowledgeScope, op: AreaRead): boolean {
  return scope.reads.includes(op);
}

/** One area read as the person. Refused before the network when their scope lacks it. */
export async function readArea(
  scope: KnowledgeScope,
  op: AreaRead,
  input: Record<string, unknown>,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  if (!canRead(scope, op)) {
    const off = switchedOffError(scope, groupOfRead(op));
    if (off) return { error: off };
    return {
      error: `This person does not have ${AREA_READS[op]}, so this is not available to them; an admin can grant it on /admin/users.`,
    };
  }
  if (!scope.email) return { error: 'This session has no asker email; this is unavailable.' };
  const { status, body } = await postAgentApi('/api/agent/pyre', {
    email: scope.email,
    sessionId: null,
    op,
    input,
  }, signal);
  if (status >= 400) {
    return { error: typeof body.error === 'string' ? body.error : `Request failed (HTTP ${status})` };
  }
  return body;
}
