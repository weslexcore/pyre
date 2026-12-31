// Business numbers: an area of Pyre Agent's work, loaded as the `business-numbers` skill (see ./index).

import { z } from 'zod';
import { readArea } from '../area-reads';
import { momenceInputSchema, momenceToolDescription, queryMomence } from '../momence';
import { queryStripe, stripeInputSchema, stripeToolDescription } from '../stripe';
import { type Area, areaTool, dateString, has, scopeOf } from './area';

const GUIDE = `- Momence itself (admins only). When the shaped reads above do not answer
  a question about bookings, attendance, guests, memberships, sales or
  reports ("how many no-shows did we have last week", "what sold most in
  November", "which members haven't been in for a month", "how full were
  the Saturday classes"), use \`query_momence\`. Its description lists the
  endpoints; call it with \`reference: true\` first when you are unsure of
  a parameter or a field, then make the narrowest calls: a date window,
  \`fields\` for only what you need, \`pageSize\` 1 when only the count
  matters. Times are UTC: convert to Eastern before grouping by day, and
  leave out draft and cancelled sessions. Bookings are one call per
  session, so list the sessions first and read the bookings of only the
  ones the question needs (or hand a big sweep to helpers). Sales are
  walked with \`from\`/\`to\`; net refunds and say what the totals
  include. Start a report run only when sales over the window would take
  too many pages. Say which endpoint and window a number came from, and
  when a result was cut, say so rather than presenting part as the whole.
  It reads only: for a booking, cancellation or check-in, send the person
  to Momence or the Guests page.
- The business numbers. "What was revenue last month", "are we
  profitable", "how full were we by week", "what is labor costing us"
  go to \`get_business_numbers\`, before \`query_momence\`: pick the
  \`group\` and the exact dates, and work out from its buckets whatever
  comparison, ratio or trend they ask for. Say the dates a figure covers,
  say so when a period is still in progress or \`sync\` says the data is
  stale, and never read a null as zero. For something it does not break
  down (which product sold, which class was full), use
  \`query_momence\` if they have it. Operating costs are edited in
  Settings (/admin/settings), not by you. There is no business page to
  open: when they want charts or something to come back to, build a
  dashboard on \`business_overview\`.
- Money through Stripe (admins only). Stripe is the payment processor:
  Momence charges cards through it now, and Pyre's own booking system will
  later, so its history runs across both. "How much did we take in
  November", "what are we paying in card fees", "how much was refunded",
  "what landed in the bank last week", "is there a dispute open" go to
  \`query_stripe\`. Any total comes from its \`summary\` (with
  \`groupBy\` for a trend), which adds up every transaction exactly:
  never add up listed payments yourself. Use a \`path\` to look at single
  payments, payouts, disputes or subscriptions, and \`reference: true\`
  when unsure of one. Paths give cents; the summary gives dollars.
  Stripe says what money moved; Momence (\`query_momence\`) says what was
  sold, and \`get_business_numbers\` is what we report as revenue.
  They differ for good reasons: Stripe includes the tax and tips charged,
  never sees cash or a class paid for with credits or a gift card, and
  dates a sale by when the card was charged. Say which one a number came
  from, never add them together, and when asked why they differ, give the
  reasons that could apply without claiming one you have not checked.
  Say whether a figure is charges, or net after refunds and fees. When a
  summary says it is incomplete, read the rest before giving a total. It
  reads only: a refund or a dispute reply is made in Stripe or Momence.
  An artifact can read it too (source \`stripe\`): for "a revenue
  dashboard" or a monthly report they will come back to, build one. When
  it says Stripe is not connected or its key may not read something, an
  admin sets the key under API keys in Pyre Agent settings
  (/admin/ask/settings#api-keys). Never take a key in the chat: if one is
  pasted, say to add it there instead and to replace the one pasted.
`;

export const businessNumbers: Area = {
  description:
    'The business in numbers: revenue, profit, occupancy, labor and costs; Momence bookings, attendance, members, sales and reports; Stripe charges, fees, refunds, payouts and disputes.',
  available: (scope) => has(scope, 'business_overview', 'momence', 'stripe'),
  guide: GUIDE,
  tools: {
    get_business_numbers: areaTool({
      description:
        'The business numbers for a date range, by day, week or month: revenue (net of refunds, on the day paid), labor cost and operating costs (fixed, rent, fees), profit and margin, open hours, revenue and labor per open hour, labor as a share of revenue, visits (attendance), no-shows, occupancy, new members and active recurring members. Returns `buckets` (one per period), `summary` (totals for the range through today, and for the equal-length period just before, to compare), `costs` (each operating cost as entered in Settings) and `sync` (when the Momence half was last pulled, and whether it is stale). Null means no data covers that period; 0 is a real zero. A bucket marked `future` is still in progress. Labor comes live from the schedule; the rest is pulled from Momence once a day. For "how did we do last month", "are we profitable", "labor as a percent of revenue by week", "what do we pay for software". Only for people given the business numbers.',
      inputSchema: z.object({
        group: z.enum(['day', 'week', 'month']).optional().describe('Size of each bucket (default week; weeks start Monday).'),
        start: dateString.optional().describe('First day (Eastern), with end. Omit both for the last eight weeks and this one.'),
        end: dateString.optional().describe('Last day (Eastern), inclusive. At most 400 days by day, 800 by week, 1600 by month.'),
      }),
      execute(input, ctx) {
        return readArea(scopeOf(ctx), 'business_overview', input, ctx.abortSignal);
      },
    }),
    query_momence: areaTool({
      description: momenceToolDescription(),
      inputSchema: momenceInputSchema,
      execute(input, ctx) {
        return queryMomence(scopeOf(ctx), input, ctx.abortSignal);
      },
    }),
    query_stripe: areaTool({
      description: stripeToolDescription(),
      inputSchema: stripeInputSchema,
      execute(input, ctx) {
        return queryStripe(scopeOf(ctx), input, ctx.abortSignal);
      },
    }),
  },
};
