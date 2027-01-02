// Campaigns and email results: an area of Pyre Agent's work, loaded as the `campaigns` skill (see ./index).

import { z } from 'zod';
import { readArea } from '../area-reads';
import { suggest } from '../suggest';
import { type Area, areaTool, dateString, has, scopeOf } from './area';

const GUIDE = `- "What campaigns are running", "the short link for the gym
  flyer" go to \`get_campaigns\` (\`link\` for a flyer or placement);
  "how is the holiday campaign doing", "which placement drove the most
  bookings last month" to \`get_campaign_performance\` with only the
  \`metrics\` asked about (it has 7, 30, or 90 days: "last month" is
  30); "any email errors today", "which journey has the worst click
  rate", "how many people got the November newsletter" to
  \`get_email_stats\` (a newsletter is template \`newsletter\` under its
  issue's campaign slug; its visits and signups are on
  \`get_campaign_performance\`). Open tracking is off, so opens are
  undercounted: lead with delivered and clicked, never call an open rate
  low. Pass on any \`notes\` about stale or untracked
  numbers, never call an untracked goal "behind", and never try to name
  who an email went to from these numbers (one subscriber's own emails are
  in the mailing-list skill).
- Campaigns: \`suggest_new_campaign\` after checking \`get_campaigns\`
  that it does not exist; \`suggest_campaign_edit\` with only the fields
  that change and the campaign's \`updatedAt\`. A newsletter's or a
  journey's campaign slug is its UTM campaign, so suggest a campaign when a
  journey has none and its results should be tracked. A newsletter's is
  created when it is sent or scheduled.
`;

export const campaigns: Area = {
  description:
    'Marketing campaigns, short links and their results, and how emails performed (delivered, clicked, errors); suggest a new campaign or a change to one.',
  available: (scope) => has(scope, 'campaigns', 'campaign_performance', 'email_stats'),
  guide: GUIDE,
  tools: {
    get_campaigns: areaTool({
      description:
        'The Campaigns tool (/admin/campaigns): marketing campaigns (type, phase, run dates, goals) and the tagged links made for each placement, with short links, QR targets, and all-time clicks. No arguments lists the campaigns not archived, one line each; campaign gives one campaign\'s goals and every placement link; link (and/or placement) finds a link across campaigns and standalone short links. For "what campaigns are running?" (status live), "what placements does the holiday campaign have?", "what\'s the short link for the gym flyer?" (link: "gym flyer").',
      inputSchema: z.object({
        campaign: z.string().max(100).optional().describe('A campaign by name words, slug, or id.'),
        status: z
          .enum(['active', 'live', 'upcoming', 'ended', 'archived', 'all'])
          .optional()
          .describe('Default active (not archived) for a list, all when a campaign is named.'),
        type: z.enum(['event', 'sale', 'newsletter', 'launch', 'evergreen', 'other']).optional(),
        link: z.string().max(100).optional().describe('Words to find a link: placement, note, utm values, short code.'),
        placement: z.string().max(60).optional().describe('A placement or group (qr-print, print, social…).'),
        includeStandalone: z.boolean().optional().describe('Include standalone short links in a link search (default true).'),
        limit: z.number().int().min(1).max(150).optional().describe('Max campaigns (default 25) or links (default 40).'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'campaigns', input, ctx.abortSignal);
      },
    }),
    get_campaign_performance: areaTool({
      description:
        'The campaign performance report (/admin/campaigns/performance): short-link clicks, visits, mailing-list and intro-offer signups, bookings, and intro, pack and membership purchases, attributed by first-touch utm_campaign over the last 7, 30, or 90 days — per campaign (with progress against each campaign\'s own goals, judged against pace while it runs), per placement link, or per utm_source. Pick only the metrics the question needs. For "how is the holiday campaign doing against its goals?", "which placement drove the most bookings last month?" (groupBy placement, sortBy bookings), "which channel brings the most visitors?" (groupBy source). The newsletter\'s results are here, under its campaign.',
      inputSchema: z.object({
        campaign: z.string().max(100).optional().describe('Narrow to a campaign by name words, slug, or id.'),
        days: z.number().int().min(1).max(365).optional().describe('7, 30, or 90 (others snap up). Default 30, or the campaign\'s goal window when one is named.'),
        groupBy: z.enum(['campaign', 'placement', 'source']).optional().describe('Default campaign.'),
        metrics: z
          .array(
            z.enum([
              'clicks',
              'pageviews',
              'visitors',
              'mailingListSignups',
              'introOfferSignups',
              'bookings',
              'introPurchases',
              'creditPacks',
              'memberships',
            ])
          )
          .max(9)
          .optional()
          .describe('Only these numbers (default all).'),
        sortBy: z.string().max(30).optional().describe('A metric to sort by, descending (default visitors).'),
        status: z.enum(['active', 'live', 'upcoming', 'ended', 'archived', 'all']).optional(),
        hideEmpty: z.boolean().optional().describe('Leave out rows with nothing in the chosen metrics (default true).'),
        limit: z.number().int().min(1).max(100).optional().describe('Max rows (default 20).'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'campaign_performance', input, ctx.abortSignal);
      },
    }),
    get_email_stats: areaTool({
      description:
        'Email performance from the send log (/admin/email): sends, failures, suppressions, and delivery, open, click and bounce rates for a window up to 90 days, grouped by template, journey, journey step, kind, campaign, or day; plus recent failed sends (template and error — never the recipient) and new suppressions by reason. The newsletter is in this log too: each copy is template newsletter under the issue\'s campaign slug, so campaign: <slug> reads one issue\'s delivery; its visits and signups are on get_campaign_performance. Open tracking is off, so opens are undercounted: lead with delivered and clicked. For "any email errors today?" (days 1), "which journey has the worst click rate?" (groupBy journey, sortBy clickRate, order asc), "how did the November newsletter land?" (campaign: its slug, groupBy none), "how many emails went out this week?".',
      inputSchema: z.object({
        days: z.number().int().min(1).max(90).optional().describe('The last N days through today (default 14).'),
        from: dateString.optional().describe('First day (Eastern), instead of days.'),
        to: dateString.optional().describe('Last day (Eastern), inclusive.'),
        groupBy: z.enum(['template', 'journey', 'step', 'kind', 'campaign', 'day', 'none']).optional().describe('Default template.'),
        template: z.string().max(60).optional().describe('Part of a template key.'),
        journey: z.string().max(80).optional().describe('A journey by id or name words.'),
        kind: z.enum(['marketing', 'transactional']).optional(),
        campaign: z.string().max(60).optional().describe('Part of the send\'s campaign slug (a newsletter issue\'s, a journey\'s).'),
        sortBy: z
          .enum(['sent', 'failed', 'suppressed', 'failureRate', 'deliveryRate', 'openRate', 'clickRate', 'bounceRate'])
          .optional(),
        order: z.enum(['asc', 'desc']).optional(),
        minSent: z.number().int().min(0).max(100000).optional().describe('Leave out groups with fewer sends (default 0; 5 when sorting by a rate).'),
        limit: z.number().int().min(1).max(100).optional().describe('Max groups (default 15).'),
        errors: z.number().int().min(0).max(50).optional().describe('Recent failures to list (default 10; 0 for none).'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'email_stats', input, ctx.abortSignal);
      },
    }),
    suggest_new_campaign: areaTool({
      description:
        'Suggest a new campaign in the Campaigns tool, and optionally the placement links to generate on it. fields: { name, type (event | sale | newsletter | launch | evergreen | other), destination: { kind: home | events | linktree | event | blog | partner | custom, value }, startsAt, endsAt (YYYY-MM-DD or ""), notes, goals: [{ metric, target }] }. links: [{ placementKey, variant?, sourceOverride?, label? }] using placement keys get_campaigns shows on existing links. The slug comes from the name and never changes. Approving creates it; check get_campaigns first that a campaign like it does not already exist.',
      inputSchema: z.object({
        fields: z.record(z.string(), z.unknown()),
        links: z.array(z.record(z.string(), z.unknown())).max(12).optional(),
        rationale: z.string().min(1).max(600),
      }),
      execute(input, ctx) {
        return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'campaign.create', input);
      },
    }),
    suggest_campaign_edit: areaTool({
      description:
        'Suggest changes to a campaign: only the fields that change (name, type, destination, startsAt, endsAt, notes, goals, or status "archived"), and/or new placement links (addLinks). Read it with get_campaigns (campaign: its name) first and pass its updatedAt as baseUpdatedAt. The slug never changes. Filed for review; applied only when approved.',
      inputSchema: z.object({
        campaignId: z.string().min(1).max(80),
        baseUpdatedAt: z.number().int().optional().describe('The campaign updatedAt get_campaigns returned.'),
        changes: z.record(z.string(), z.unknown()).optional(),
        addLinks: z.array(z.record(z.string(), z.unknown())).max(12).optional(),
        rationale: z.string().min(1).max(600),
      }),
      execute(input, ctx) {
        return suggest(scopeOf(ctx), ctx.session?.id ?? null, 'campaign.edit', { changes: {}, addLinks: [], ...input });
      },
    }),
  },
};
