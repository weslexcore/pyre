// Pyre Agent's direct line to the Momence host API, for admins: reports,
// sessions and bookings, appointments, guests, memberships, sales and
// payments, when no shaped read (the guest reads, the business overview)
// answers the question.
//
// This app holds no Momence credentials (AGENTS.md). The tool names an
// endpoint and its query; the integrations app's `momence` read
// (lib/pyre-agent/reads/momence.ts there) checks the person is an admin,
// allows GET on the paths below alone (plus the member search), makes the
// call with the host token, withholds contact details and secrets, and caps
// what comes back. A total-sales report run goes through `report`, which
// has a daily budget there.
//
// MOMENCE_ENDPOINTS must match MOMENCE_ENDPOINTS there; tests/momence.test.ts
// here and momence.test.ts there pin both. MOMENCE_REFERENCE is what the
// model reads about each one: the tool's description carries the overview,
// and `reference: true` returns the payload notes without calling Momence.

import { z } from 'zod';
import type { KnowledgeScope } from '../role';
import { readArea } from './area-reads';

/** What the model needs to call one endpoint well. */
export interface MomenceEndpointDoc {
  method: 'GET' | 'POST';
  path: string;
  /** What it is for, its parameters, and what comes back. */
  doc: string;
}

export const MOMENCE_ENDPOINTS: readonly MomenceEndpointDoc[] = [
  {
    method: 'GET',
    path: '/host/sessions',
    doc: 'Classes (sessions) on the calendar. Query: startAfter, startBefore, endAfter, endBefore (ISO date-times, UTC), sortBy (startsAt | endsAt | name), sortOrder (ASC | DESC), includeCancelled (true), types, teacherId, locationId. Items: id, name, startsAt, endsAt, capacity, bookingCount (live bookings, net of cancellations; can exceed capacity with staff adds), isDraft, isCancelled, teacher { id, firstName, lastName }, and more. Drafts are included: skip isDraft for anything about real classes.',
  },
  {
    method: 'GET',
    path: '/host/sessions/{id}',
    doc: 'One session in full: the list fields and its settings.',
  },
  {
    method: 'GET',
    path: '/host/sessions/{id}/bookings',
    doc: 'Who is booked on one session, one row per booking. Items: id, checkedIn (attendance), ticketsBought, cancelledAt (set on withdrawn bookings, which stay in the list), createdAt (when booked), member { id, firstName, lastName } (some revisions say customer, or memberId with firstName/lastName on the row). No date filter: bookings over a range are one call per session, so list the sessions first and skip those with bookingCount 0.',
  },
  {
    method: 'GET',
    path: '/host/sessions/{id}/waitlist/bookings',
    doc: 'The waitlist of one session, same row shape as bookings.',
  },
  {
    method: 'GET',
    path: '/host/appointments/reservations',
    doc: 'Private appointments (e.g. private sauna bookings). Query: startAfter, startBefore, endAfter, endBefore (ISO, UTC), includeCancelled, includeCancelledAttendees, isPaid. Items: id, startsAt, endsAt, serviceName, isCancelled, and more.',
  },
  {
    method: 'GET',
    path: '/host/members',
    doc: 'Customers (Momence calls every customer a member). Query: query (name search), filterPreset (with-active-membership), staticSegmentId, sortBy (lastSeenAt | firstSeenAt | firstName | lastName), sortOrder. Items: id, firstName, lastName, firstSeen, lastSeen, visits { bookings, bookingsVisits, appointments, appointmentsVisits, openAreaVisits, total (booked), totalVisits (checked in) }, customerFields [{ label, value }], customerTags [{ id, name }]. pagination.totalCount answers "how many".',
  },
  {
    method: 'POST',
    path: '/host/members/list',
    doc: 'Member search with filters, the Momence customer list view; it changes nothing. body: { query?, filterPreset?, sortBy?, sortOrder?, page?, pageSize?, filter?: { type: "and" | "or", visits?: { count: { type: "moreThan" | "lessThan" | "exactly", value }, dateType?: "fixed" | "flexible", startDate?, endDate?, timeUnitNumber? }, memberships?: [{ membershipState: "active" | "not-active" | "cancelled" | "expired" | "none", membershipIds? }], customerTags?: { type: "and" | "or", tags: [tag ids], customerHaveTag: "have" | "not-have" }, futureBookings?: { count: { type, value } }, lastContacted?: { type, startDate?, endDate?, days? } } }. Same items as GET /host/members. "Members with an active membership and no visit in 30 days", "how many people are tagged X".',
  },
  {
    method: 'GET',
    path: '/host/members/{id}',
    doc: 'One customer: the list fields with membership state.',
  },
  {
    method: 'GET',
    path: '/host/members/{id}/sessions',
    doc: 'One customer\'s session history and upcoming bookings. Query: sortBy startsAt, sortOrder (may be ignored). Item shape varies: read one before relying on a field.',
  },
  {
    method: 'GET',
    path: '/host/members/{id}/bought-memberships',
    doc: 'Everything a customer has bought that gives access: id, type (subscription | on-demand-subscription | package-events | package-money | patron), startDate, endDate, isFrozen, eventCreditsLeft/eventCreditsTotal, moneyCreditsLeft/moneyCreditsTotal, membership { id, name }.',
  },
  {
    method: 'GET',
    path: '/host/members/{id}/bought-memberships/active',
    doc: 'The same, only what is active now: "is Sam a member", "how many credits are left on her pack".',
  },
  {
    method: 'GET',
    path: '/host/memberships',
    doc: 'Membership subscriptions across customers (instances, not the catalog of types). Query: includeDisabled.',
  },
  {
    method: 'GET',
    path: '/host/sales',
    doc: 'Sales, newest first. No date filter in Momence: give from/to (YYYY-MM-DD, Eastern) on the tool and it walks pages newest-first, keeping that window. Items: id, saleDate, items [{ id, saleItemId, itemType (membership | monthly-subscription | event-credit | money-credit | gift-card | session | appointment | product), itemName, quantity, unitPriceExcludingTaxInCurrency (decimal string), payingMember { id, firstName, lastName }, targetMember }]. Package and gift card sales are here (their own endpoints were removed). Refunds are negative amounts linked to the original: net them, never double-count. Memberships renew as new sales.',
  },
  {
    method: 'GET',
    path: '/host/payment-transactions/{id}',
    doc: 'One payment: paymentStatus (succeeded | failed | pending | voided | unpaid | incomplete), currency, paidInCurrency (tax included), priceExcludingVatInCurrency, paymentSource (checkout-pages, pos, scheduled-job-* / auto-* for renewals), purchaseType, payingMember, sales [the sale with its items, discountCode, descriptiveItemName], refunds [{ id, refundedInCurrency, createdAt }], createdAt.',
  },
  {
    method: 'GET',
    path: '/host/tags',
    doc: 'Customer tags: id, name. Their ids go in a member search filter.',
  },
  {
    method: 'GET',
    path: '/host/reports/{id}',
    doc: 'A report run started with `report`: { id, status: running | completed, data: { reportType, items } }. Item shapes are not documented by Momence: read the first items before summing anything.',
  },
];

/** The overview the tool's description carries: one line per endpoint. */
export function momenceOverview(): string {
  return MOMENCE_ENDPOINTS.map((e) => `${e.method} ${e.path}`).join('; ');
}

/** The full reference, returned by `reference: true` without calling Momence. */
export const MOMENCE_REFERENCE = {
  base: 'Momence host API v2, as the studio\'s staff account. Paths start at /host (the /api/v2 prefix is optional).',
  conventions: [
    'All times are UTC ISO date-times. Pyre is America/New_York: convert before grouping by day, and make a window\'s bounds Eastern midnight in UTC (e.g. startAfter 2026-12-01T05:00:00Z for Dec 1 in winter, 04:00Z in summer).',
    'List endpoints are paged: page from 0 and pageSize (default 25 here, at most 100). They answer { items, totalCount, nextPage }; pass pages (up to 10) to read several in one call.',
    'Pass fields (e.g. ["id", "name", "startsAt", "bookingCount", "teacher.firstName"]) to keep only what the question needs; long results are cut, and the result says so.',
    'Contact details (emails, phone numbers, addresses, birthdays) are withheld and never come back. Names, ids, visits and purchases do.',
    'Only these endpoints can be called, and only to read: nothing can book, cancel, check in, tag, charge or edit.',
    'Fields marked "and more", or not listed, vary by endpoint revision: read the first item before relying on one.',
  ],
  endpoints: MOMENCE_ENDPOINTS.map((e) => ({ endpoint: `${e.method} ${e.path}`, doc: e.doc })),
  report: 'report: { from, to } (YYYY-MM-DD) starts a total-sales report run (the only report type Momence offers this account) and waits a few seconds for it; if it is still running, fetch GET /host/reports/{runId} later. Report runs are limited per day, so prefer /host/sales with from/to for a short window, and the business overview for revenue the dashboard already tracks.',
  recipes: [
    'Bookings for a day or week: GET /host/sessions with startAfter/startBefore and fields [id, name, startsAt, capacity, bookingCount, isDraft]; occupancy is bookingCount / capacity over the non-draft sessions. Names of who came: /host/sessions/{id}/bookings for the few sessions asked about (checkedIn = attended, cancelledAt = withdrew).',
    'No-shows on a session: bookings with checkedIn false and no cancelledAt, after the session has ended.',
    'Revenue in a window: GET /host/sales with from/to, summing quantity x unitPriceExcludingTaxInCurrency by itemType or itemName, refunds netted.',
    'A guest: GET /host/members with query (their name), then /host/members/{id}, /sessions or /bought-memberships/active by id.',
    'Active members: GET /host/members with filterPreset with-active-membership and pageSize 1; totalCount is the answer.',
  ],
} as const;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

/** query_momence's input, shared by the agent's tool and the delegate helpers' copy. */
export const momenceInputSchema = z.object({
  reference: z
    .boolean()
    .optional()
    .describe('true: the endpoint notes (parameters, item fields, recipes); calls nothing.'),
  method: z.enum(['GET', 'POST']).optional().describe('GET (default); POST only for /host/members/list.'),
  path: z
    .string()
    .max(120)
    .optional()
    .describe('An endpoint from the list with ids filled in, e.g. /host/sessions/123/bookings.'),
  query: z
    .record(
      z.string().max(40),
      z.union([z.string().max(200), z.number(), z.boolean(), z.array(z.union([z.string().max(60), z.number()])).max(20)])
    )
    .optional()
    .describe('Query parameters, e.g. { startAfter: "2026-12-01T05:00:00Z", sortBy: "startsAt", pageSize: 50 }.'),
  body: z.record(z.string(), z.unknown()).optional().describe('The member search body, for POST /host/members/list.'),
  pages: z.number().int().min(1).max(10).optional().describe('Read this many pages in one call (default 1).'),
  fields: z
    .array(z.string().max(60))
    .min(1)
    .max(40)
    .optional()
    .describe('Keep only these fields of each item; dots for nested ones ("teacher.firstName").'),
  from: day.optional().describe('/host/sales only: first Eastern day to keep.'),
  to: day.optional().describe('/host/sales only: last Eastern day to keep.'),
  report: z
    .object({ from: day, to: day })
    .optional()
    .describe('Start a total-sales report run over these days instead of a path (limited per day).'),
});

export type MomenceToolInput = z.infer<typeof momenceInputSchema>;

/** The tool's description: when to use it, and the endpoint overview. */
export function momenceToolDescription(): string {
  return `Query the Momence API directly (read only, admins only) for what the shaped reads do not answer: bookings and attendance per class, appointments, guests and their visits and memberships, sales and payments, and report runs. Prefer get_guest_sessions / get_guest_profile for one day or one guest. Endpoints: ${momenceOverview()}. Times are UTC ISO (Pyre is Eastern); list endpoints are paged (page from 0, pageSize up to 100). Use fields to keep only what is needed. Call with reference: true first when unsure of a parameter or a field: it returns each endpoint's parameters and item fields, and recipes. Contact details never come back.`;
}

/** One Momence call as the person, through the integrations app; or the reference, locally. */
export async function queryMomence(
  scope: KnowledgeScope,
  input: MomenceToolInput,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  if (input.reference) return { ...MOMENCE_REFERENCE };
  if (!input.path && !input.report) {
    return { error: 'Give a path (see the reference) or a report, or reference: true for the endpoint notes.' };
  }
  const { reference: _reference, ...call } = input;
  return readArea(scope, 'momence', call as Record<string, unknown>, signal);
}
