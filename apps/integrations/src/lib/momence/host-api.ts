import { createWebhookLogger, getRedis } from '@pyre/webhook-core';
import { getSetting } from '@/lib/settings/store';
import { getHostAccessToken, MOMENCE_API_V2 } from './host-token';

const log = createWebhookLogger('Momence Host API');

// Host-token API surface used by the journey engine's sweeps. Momence is the
// source of truth — none of this data is mirrored; sweeps read it live at
// decision time. Only two short-TTL caches exist (per-member packs, the tag
// name->id map) to keep hourly sweeps from re-fetching what barely changes.

// --- Shared plumbing ---

interface Paginated<T> {
  payload: T[];
  pagination?: { totalCount?: number; total?: number };
}

/** Non-2xx from Momence, with the status kept so callers can branch on it. */
export class MomenceApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'MomenceApiError';
  }
}

const RATE_LIMIT_RETRIES = 2;
const RATE_LIMIT_MAX_WAIT_MS = 5_000;
// Momence normally answers in well under a second. When it's struggling it can
// hold a request open until its gateway gives up with a 502, which once kept
// the hourly cron tick waiting until Vercel killed it at 60s. Give up sooner,
// so the caller's per-member error handling and time budget take over.
const REQUEST_TIMEOUT_MS = 10_000;

export async function momenceRequest<T>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  options: { query?: Record<string, string>; body?: unknown } = {}
): Promise<T> {
  const accessToken = await getHostAccessToken();
  const qs = options.query ? `?${new URLSearchParams(options.query)}` : '';
  const url = `${MOMENCE_API_V2}${path}${qs}`;

  const send = () =>
    fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(options.body != null && { 'Content-Type': 'application/json' }),
      },
      ...(options.body != null && { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }).catch((error: unknown) => {
      if (error instanceof Error && error.name === 'TimeoutError') {
        log.error(`${method} ${path} timed out after ${REQUEST_TIMEOUT_MS}ms`);
        throw new MomenceApiError(
          `Momence API timed out after ${REQUEST_TIMEOUT_MS}ms for ${method} ${path}`,
          504
        );
      }
      throw error;
    });

  // Rate limited (journey sweeps page the member list hourly): wait as long
  // as Momence asks — capped, so a cron tick's time budget survives — and try
  // again, twice at most.
  let response = await send();
  for (let attempt = 0; response.status === 429 && attempt < RATE_LIMIT_RETRIES; attempt += 1) {
    const retryAfter = Number(response.headers.get('retry-after'));
    const waitMs = Math.min(
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt,
      RATE_LIMIT_MAX_WAIT_MS
    );
    log.warn(`${method} ${path} rate limited — retrying in ${waitMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    response = await send();
  }

  const text = await response.text();
  if (!response.ok) {
    log.error(`${method} ${path} failed: status=${response.status} body=${text.slice(0, 500)}`);
    throw new MomenceApiError(
      `Momence API returned ${response.status} for ${method} ${path}`,
      response.status
    );
  }

  return text ? (JSON.parse(text) as T) : (undefined as T);
}

// --- Member list with server-side include/exclude filters ---

export interface MemberVisits {
  appointments: number;
  appointmentsVisits: number;
  bookings: number;
  bookingsVisits: number;
  openAreaVisits: number;
  /** appointments + bookings (booked, whether or not attended) */
  total: number;
  /** checked-in visits only — use this for "has actually come N times" */
  totalVisits: number;
}

export interface HostMember {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
  phoneNumber: string | null;
  firstSeen: string;
  lastSeen: string;
  visits: MemberVisits;
  customerFields: { id: number; label: string; type: string; value: string }[];
  customerTags: { id: number; name: string }[];
}

// Subset of Momence's HostCustomersListFilterDto that journeys use. All
// criteria combine with the top-level `type` ('and'/'or'); customerTags
// supports exclusion via customerHaveTag: 'not-have'.
export interface MemberListFilter {
  type: 'and' | 'or';
  visits?: {
    count: { type: 'moreThan' | 'lessThan' | 'exactly'; value: number };
    dateType?: 'fixed' | 'flexible';
    startDate?: string | null;
    endDate?: string | null;
    timeUnitNumber?: number;
  };
  memberships?: {
    membershipState: 'active' | 'not-active' | 'cancelled' | 'expired' | 'none';
    membershipId?: number | null;
    membershipIds?: number[];
  }[];
  customerTags?: {
    type: 'and' | 'or';
    tags: number[];
    customerHaveTag: 'have' | 'not-have';
  };
  futureBookings?: {
    count: { type: 'moreThan' | 'lessThan' | 'exactly'; value: number };
  };
  lastContacted?: {
    type: 'fixed' | 'flexible';
    startDate?: string | null;
    endDate?: string | null;
    days?: number;
  };
}

export interface FetchMembersFilteredParams {
  page: number;
  pageSize?: number;
  /** Fuzzy name/email search (Momence's list-view search box). */
  query?: string;
  filter?: MemberListFilter;
  filterPreset?: 'with-active-membership';
  sortBy?: 'lastSeenAt' | 'firstSeenAt' | 'firstName' | 'lastName' | 'email';
  sortOrder?: 'ASC' | 'DESC';
}

export interface FetchMembersFilteredResult {
  members: HostMember[];
  totalCount: number;
}

export async function fetchMembersFiltered({
  page,
  pageSize = 100,
  query,
  filter,
  filterPreset,
  sortBy = 'lastSeenAt',
  sortOrder = 'DESC',
}: FetchMembersFilteredParams): Promise<FetchMembersFilteredResult> {
  const data = await momenceRequest<Paginated<HostMember>>('POST', '/host/members/list', {
    body: {
      page,
      pageSize,
      sortBy,
      sortOrder,
      ...(query && { query }),
      ...(filterPreset && { filterPreset }),
      ...(filter && { filter }),
    },
  });

  return {
    members: data.payload ?? [],
    totalCount: data.pagination?.totalCount ?? data.pagination?.total ?? 0,
  };
}

export async function fetchHostMember(memberId: number): Promise<HostMember> {
  return momenceRequest<HostMember>('GET', `/host/members/${memberId}`);
}

/**
 * Exact-match lookup by email. The `query` search is fuzzy (name OR email
 * substring), so filter the first page down to a case-insensitive exact hit.
 */
export async function findMemberByEmail(email: string): Promise<HostMember | null> {
  const target = email.trim().toLowerCase();
  const { members } = await fetchMembersFiltered({ page: 0, pageSize: 25, query: target });
  return members.find((m) => m.email?.toLowerCase() === target) ?? null;
}

/** Create a bare member record so it can be tagged before any purchase exists. */
export async function createMember(params: {
  email: string;
  firstName: string;
  lastName: string;
  phoneNumber?: string;
}): Promise<number> {
  const data = await momenceRequest<{ memberId: number }>('POST', '/host/members', {
    body: {
      email: params.email.trim().toLowerCase(),
      firstName: params.firstName,
      lastName: params.lastName,
      ...(params.phoneNumber && { phoneNumber: params.phoneNumber }),
    },
  });
  return data.memberId;
}

export async function updateMemberPhoneNumber(
  memberId: number,
  phoneNumber: string
): Promise<void> {
  await momenceRequest<void>('PUT', `/host/members/${memberId}/phone-number`, {
    body: { phoneNumber },
  });
}

// --- Bought memberships (subscriptions + credit packs) ---

export interface BoughtMembership {
  /** the purchased instance id (unique per purchase) */
  id: number;
  type: 'subscription' | 'on-demand-subscription' | 'package-events' | 'package-money' | 'patron';
  startDate: string | null;
  /** expiration; null = no expiry pressure */
  endDate: string | null;
  isFrozen: boolean;
  eventCreditsLeft: number | null;
  eventCreditsTotal: number | null;
  moneyCreditsLeft: number | null;
  moneyCreditsTotal: number | null;
  /** origin catalog membership (id/name) — match intro-offer ids against this */
  membership: { id: number; name: string } | null;
}

const PACKS_CACHE_PREFIX = 'cache:memberships:';
const PACKS_CACHE_TTL_SECONDS = 60 * 60 * 20; // 20h — refreshed at most once per daily sweep cycle

export async function fetchMemberActivePacks(
  memberId: number,
  { fresh = false }: { fresh?: boolean } = {}
): Promise<BoughtMembership[]> {
  const redis = getRedis();
  const cacheKey = `${PACKS_CACHE_PREFIX}${memberId}`;

  if (redis && !fresh) {
    const cached = await redis.get<BoughtMembership[]>(cacheKey);
    if (cached) return cached;
  }

  const data = await momenceRequest<Paginated<BoughtMembership>>(
    'GET',
    `/host/members/${memberId}/bought-memberships/active`,
    { query: { page: '0', pageSize: '100' } }
  );
  const packs = data.payload ?? [];

  if (redis) {
    await redis.set(cacheKey, packs, { ex: PACKS_CACHE_TTL_SECONDS });
  }

  return packs;
}

/** Drop a member's cached packs so the next read sees a purchase made since. */
export async function invalidateMemberPacks(memberId: number): Promise<void> {
  const redis = getRedis();
  if (redis) await redis.del(`${PACKS_CACHE_PREFIX}${memberId}`);
}

/**
 * Every bought membership on a member's record, expired and used-up ones
 * included — the purchase history the guest profile shows. Undocumented
 * sibling of the /active endpoint above; returns null (rather than throwing)
 * when this Momence revision does not serve it, so callers fall back to the
 * active list.
 */
export async function fetchMemberBoughtMemberships(
  memberId: number
): Promise<BoughtMembership[] | null> {
  try {
    const data = await momenceRequest<Paginated<BoughtMembership>>(
      'GET',
      `/host/members/${memberId}/bought-memberships`,
      { query: { page: '0', pageSize: '100' } }
    );
    return data.payload ?? [];
  } catch (e) {
    if (e instanceof MomenceApiError && (e.status === 404 || e.status === 400)) return null;
    throw e;
  }
}

/**
 * One member's session history (past and upcoming bookings). The row shape
 * is undocumented and has moved between revisions, so this returns the raw
 * rows and lib/guests/insights.ts normalises them defensively. Newest first;
 * capped at a few pages — a regular with hundreds of visits does not need
 * every one of them read to describe their habits.
 */
export async function fetchMemberSessions(
  memberId: number,
  { maxPages = 3 }: { maxPages?: number } = {}
): Promise<unknown[]> {
  const path = `/host/members/${memberId}/sessions`;
  // Newest-first is what we want, but whether this endpoint accepts sort
  // parameters is undocumented; a 400 on the first page means it doesn't,
  // and we take the rows in whatever order it serves them.
  let sort: Record<string, string> = { sortBy: 'startsAt', sortOrder: 'DESC' };
  const items: unknown[] = [];
  for (let page = 0; page < maxPages; page += 1) {
    let data: Paginated<unknown>;
    try {
      data = await momenceRequest<Paginated<unknown>>('GET', path, {
        query: { page: String(page), pageSize: '100', ...sort },
      });
    } catch (e) {
      if (
        page === 0 &&
        Object.keys(sort).length > 0 &&
        e instanceof MomenceApiError &&
        e.status === 400
      ) {
        sort = {};
        data = await momenceRequest<Paginated<unknown>>('GET', path, {
          query: { page: '0', pageSize: '100' },
        });
      } else {
        throw e;
      }
    }
    const batch = data.payload ?? [];
    items.push(...batch);
    if (batch.length < 100) break;
  }
  return items;
}

// --- Sales and payment transactions ---
//
// Momence has no purchase webhook as such; it sends payment-transaction-*
// events carrying only a transaction id, and this lookup turns the id into
// the sale line items (what was bought, by whom, for whom, at what price).

export type SaleItemType =
  | 'membership'
  | 'monthly-subscription'
  | 'event-credit'
  | 'money-credit'
  | 'gift-card'
  | 'session'
  | 'appointment'
  | 'product'
  | (string & {});

export interface SaleMember {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
}

export interface HostSaleItem {
  id: number;
  /** catalog item id (e.g. the membership id for membership sales) */
  saleItemId: number;
  itemType: SaleItemType;
  itemName: string;
  payingMember: SaleMember | null;
  targetMember: SaleMember | null;
  quantity: number;
  unitPriceExcludingTaxInCurrency: string;
  /** Present on payment-transaction lookups; null when no code was applied. */
  discountCode?: { code: string; type: string } | null;
  /** Present on payment-transaction lookups: item name plus its date/variant. */
  descriptiveItemName?: string;
}

export interface HostSale {
  id: number;
  saleDate: string;
  items: HostSaleItem[];
}

export interface HostPaymentTransaction {
  id: number;
  paymentStatus: 'succeeded' | 'failed' | 'pending' | 'voided' | 'unpaid' | 'incomplete';
  currency: string;
  /** What the customer actually paid, tax included, as a decimal string. */
  paidInCurrency: string;
  priceExcludingVatInCurrency: string;
  /** Where the charge came from — 'checkout-pages', 'pos', and the
   * 'scheduled-job-*' / 'auto-*' sources Momence uses for renewals. */
  paymentSource: string;
  purchaseType: string;
  payingMember: (SaleMember & { phoneNumber?: string | null }) | null;
  sales: HostSale[];
  refunds: Array<{ id: number; refundedInCurrency: string; createdAt: string }>;
  createdAt: string;
}

/** Everything about one payment: GET /host/payment-transactions/{id}. */
export async function fetchPaymentTransaction(
  paymentTransactionId: number
): Promise<HostPaymentTransaction> {
  return momenceRequest<HostPaymentTransaction>(
    'GET',
    `/host/payment-transactions/${paymentTransactionId}`
  );
}

// --- Tags (name -> id map, plus write-back so staff see journey status) ---

export interface HostTag {
  id: number;
  name: string;
}

const TAGS_CACHE_KEY = 'cache:momence:tags';
const TAGS_CACHE_TTL_SECONDS = 60 * 60 * 24;

export async function fetchTagMap({
  fresh = false,
}: {
  fresh?: boolean;
} = {}): Promise<Record<string, number>> {
  const redis = getRedis();

  if (redis && !fresh) {
    const cached = await redis.get<Record<string, number>>(TAGS_CACHE_KEY);
    if (cached) return cached;
  }

  const map: Record<string, number> = {};
  let page = 0;
  for (;;) {
    const data = await momenceRequest<Paginated<HostTag>>('GET', '/host/tags', {
      query: { page: String(page), pageSize: '100' },
    });
    const tags = data.payload ?? [];
    for (const tag of tags) map[tag.name.trim().toLowerCase()] = tag.id;
    if (tags.length < 100) break;
    page += 1;
  }

  if (redis) {
    await redis.set(TAGS_CACHE_KEY, map, { ex: TAGS_CACHE_TTL_SECONDS });
  }

  return map;
}

// A tag made in the Momence dashboard after the map was cached would stay
// invisible for up to a day. So a lookup that misses re-reads the list from
// Momence — at most once a minute, so a tag that really doesn't exist (a
// typo in a journey) can't turn every lookup into a full tag scan.
const TAGS_REFRESH_LOCK_KEY = 'cache:momence:tags:refreshed';
const TAGS_REFRESH_MIN_INTERVAL_SECONDS = 60;

/** The tag map, re-read from Momence first if any of `names` is missing from the cache. */
export async function fetchTagMapFor(names: string[]): Promise<Record<string, number>> {
  const map = await fetchTagMap();
  const missing = names.some((n) => !(n.trim().toLowerCase() in map));
  if (!missing) return map;

  const redis = getRedis();
  if (redis) {
    const acquired = await redis.set(TAGS_REFRESH_LOCK_KEY, 1, {
      nx: true,
      ex: TAGS_REFRESH_MIN_INTERVAL_SECONDS,
    });
    if (!acquired) return map;
  }
  return fetchTagMap({ fresh: true });
}

export async function getTagIdByName(name: string): Promise<number | null> {
  const map = await fetchTagMapFor([name]);
  return map[name.trim().toLowerCase()] ?? null;
}

export async function assignMemberTag(memberId: number, tagId: number): Promise<void> {
  await momenceRequest<void>('POST', `/host/members/${memberId}/tags/${tagId}`);
}

export async function removeMemberTag(memberId: number, tagId: number): Promise<void> {
  await momenceRequest<void>('DELETE', `/host/members/${memberId}/tags/${tagId}`);
}

/**
 * Drop the cached name->id map. A tag created in the Momence dashboard is
 * otherwise invisible here for up to 24h, which makes every partner confirm
 * throw "tag not found" — so /admin/partners clears it whenever a partner's
 * tag name changes, and offers a manual refresh.
 */
export async function invalidateTagCache(): Promise<void> {
  const redis = getRedis();
  if (redis) await redis.del(TAGS_CACHE_KEY);
}

// --- Intro-offer identification ---

/**
 * The Momence catalog memberships that count as the intro offer. Set on
 * /admin/settings (Momence → Intro offer products); falls back to the
 * MOMENCE_INTRO_OFFER_MEMBERSHIP_IDS env var when nothing is saved there.
 */
export async function getIntroOfferMembershipIds(): Promise<number[]> {
  return getSetting('momence.introOfferIds');
}

// --- Schedule feed for the staff-scheduling sync (sessions + appointments) ---

export interface HostSession {
  id: number;
  name: string;
  startsAt: string;
  endsAt: string;
  isDraft: boolean;
  isCancelled?: boolean;
  /** Spots offered. Feeds occupancy in the business numbers. */
  capacity?: number;
  /** Live bookings, already net of cancellations — verified against the
   * bookings list, which returns the same count once cancelled rows are
   * dropped. */
  bookingCount?: number;
  tags?: { id: number; name: string }[];
}

/** One seat in a session. `cancelledAt` is set on withdrawn bookings, which
 * stay in the list; `checkedIn` is the attendance signal.
 *
 * The identity fields are optional and deliberately over-broad. Attendance
 * reporting (lib/reports/activity.ts) only ever needed the four counters
 * above, so who the seat belongs to was never modelled; Lost & Found needs it
 * to ask "was this yours?". Momence's booking rows have carried the customer
 * under more than one shape across API revisions, so every known spelling is
 * declared optional and `bookingMember()` below picks whichever is present
 * rather than any single one being load-bearing. */
export interface SessionBooking {
  id: number;
  checkedIn: boolean;
  ticketsBought: number;
  cancelledAt: string | null;
  /** When the booking was made — a walk-in booked at the desk is booked late. */
  createdAt?: string;
  member?: MomenceBookingPerson | null;
  customer?: MomenceBookingPerson | null;
  memberId?: number | string | null;
  customerId?: number | string | null;
  memberEmail?: string | null;
  customerEmail?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}

/** The customer on a booking, however Momence spells it on a given endpoint. */
export interface MomenceBookingPerson {
  id?: number | string | null;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
}

/** Who a seat belongs to, normalised across the shapes above. */
export interface BookingPerson {
  memberId: string;
  name: string;
  email: string;
}

function personName(source: MomenceBookingPerson): string {
  const joined = [source.firstName, source.lastName].filter(Boolean).join(' ').trim();
  return joined || (source.name ?? '').trim();
}

/**
 * Pull the customer off a booking row, or null when this endpoint revision
 * carries no identity at all — in which case the caller degrades rather than
 * guessing (see lib/lost-found/attendees.ts).
 */
export function bookingMember(booking: SessionBooking): BookingPerson | null {
  const nested = booking.member ?? booking.customer ?? null;
  const memberId = String(nested?.id ?? booking.memberId ?? booking.customerId ?? '').trim();
  const email = (nested?.email ?? booking.memberEmail ?? booking.customerEmail ?? '')
    .trim()
    .toLowerCase();
  const name = nested
    ? personName(nested)
    : [booking.firstName, booking.lastName].filter(Boolean).join(' ').trim();

  if (!memberId && !email) return null;
  return { memberId, name, email };
}

export interface AppointmentReservation {
  id: number;
  startsAt: string;
  endsAt: string | null;
  serviceName?: string;
  isCancelled?: boolean;
}

async function fetchAllPages<T>(path: string, query: Record<string, string>): Promise<T[]> {
  const items: T[] = [];
  let page = 0;
  for (;;) {
    const data = await momenceRequest<Paginated<T>>('GET', path, {
      query: { ...query, page: String(page), pageSize: '100' },
    });
    const batch = data.payload ?? [];
    items.push(...batch);
    if (batch.length < 100) break;
    page += 1;
  }
  return items;
}

/** Upcoming classes in a UTC window, drafts and cancellations filtered out. */
export async function fetchHostSessions(params: {
  startAfter: string;
  startBefore: string;
}): Promise<HostSession[]> {
  const sessions = await fetchAllPages<HostSession>('/host/sessions', {
    startAfter: params.startAfter,
    startBefore: params.startBefore,
    sortBy: 'startsAt',
    sortOrder: 'ASC',
  });
  return sessions.filter((s) => !s.isDraft && !s.isCancelled);
}

/**
 * Every booking on one session, cancelled rows included.
 *
 * One request per session, so callers sweeping a date range should skip
 * sessions whose bookingCount is already 0 and respect a time budget.
 */
export async function fetchSessionBookings(sessionId: number): Promise<SessionBooking[]> {
  return fetchAllPages<SessionBooking>(`/host/sessions/${sessionId}/bookings`, {});
}

/**
 * Mark one booking checked in, or (`checkedIn: false`) not checked in.
 * Momence keeps only the flag, not the time — /admin/guests/check-ins records
 * that itself (lib/guests/floor.ts).
 */
export async function setSessionBookingCheckIn(
  bookingId: number,
  checkedIn: boolean
): Promise<void> {
  await momenceRequest<unknown>(
    checkedIn ? 'POST' : 'DELETE',
    `/host/session-bookings/${bookingId}/check-in`
  );
}

/** Upcoming private appointment reservations in a UTC window. */
export async function fetchAppointmentReservations(params: {
  startAfter: string;
  startBefore: string;
}): Promise<AppointmentReservation[]> {
  const reservations = await fetchAllPages<AppointmentReservation>(
    '/host/appointments/reservations',
    {
      startAfter: params.startAfter,
      startBefore: params.startBefore,
    }
  );
  return reservations.filter((r) => !r.isCancelled);
}
