// Every Pyre Agent read in this folder, by the op name pyre-agents calls on
// /api/agent/pyre. One entry per slice of the dashboard, each with its own
// grant check and its own filters (see ./types). runAgentRead is the whole
// dispatch: refuse when the person lacks the page's grant, otherwise read
// with their input. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { businessOverviewRead } from './business';
import { campaignPerformanceRead, campaignsRead } from './campaigns';
import { checklistRunsRead } from './checklists';
import { emailEventsRead } from './email-events';
import { emailStatsRead } from './email-stats';
import { emailTemplatesRead } from './email-templates';
import { findATimeRead } from './find-a-time';
import { guestCheckinsRead, guestProfileRead, guestSessionsRead } from './guests';
import { journeyRead, journeysRead } from './journeys';
import { LOST_FOUND_READ } from './lost-found';
import { mediaRead } from './media';
import { momenceRead } from './momence';
import { newsletterRead, newslettersRead } from './newsletters';
import { myNotificationsRead } from './notifications';
import { photosRead } from './photos';
import { scheduleLintRead } from './schedule-lint';
import { socialDesignRead, socialDesignsRead, socialGuideRead } from './social';
import { stripeRead } from './stripe';
import { segmentsRead, subscribersRead } from './subscribers';
import { SUGGESTIONS_READ } from './suggestions';
import { type AgentRead, type AgentReader, isReadError } from './types';

export const AGENT_READS: Record<string, AgentRead> = {
  checklist_runs: checklistRunsRead,
  my_notifications: myNotificationsRead,
  lost_found: LOST_FOUND_READ,
  photos: photosRead,
  media: mediaRead,
  suggestions: SUGGESTIONS_READ,
  schedule_lint: scheduleLintRead,
  find_a_time: findATimeRead,
  guest_sessions: guestSessionsRead,
  guest_checkins: guestCheckinsRead,
  guest_profile: guestProfileRead,
  campaigns: campaignsRead,
  campaign_performance: campaignPerformanceRead,
  email_stats: emailStatsRead,
  journeys: journeysRead,
  journey: journeyRead,
  newsletters: newslettersRead,
  newsletter: newsletterRead,
  email_templates: emailTemplatesRead,
  email_events: emailEventsRead,
  subscribers: subscribersRead,
  segments: segmentsRead,
  business_overview: businessOverviewRead,
  momence: momenceRead,
  stripe: stripeRead,
  social_designs: socialDesignsRead,
  social_design: socialDesignRead,
  social_guide: socialGuideRead,
};

const READ_OPS = new Set(Object.keys(AGENT_READS));

export function isAgentReadOp(op: unknown): op is string {
  return typeof op === 'string' && READ_OPS.has(op);
}

/** The read's result and the HTTP status to answer with. */
export async function runAgentRead(
  db: SupabaseClient,
  reader: AgentReader,
  op: string,
  input: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const read = AGENT_READS[op];
  if (!read) return { status: 400, body: { error: `Unknown read ${op}` } };
  if (!read.canRead(reader.access)) return { status: 403, body: { error: read.noAccess } };
  const result = await read.read(db, reader, input);
  if (isReadError(result)) {
    return { status: result.status ?? 400, body: { error: result.error } };
  }
  return { status: 200, body: result };
}
