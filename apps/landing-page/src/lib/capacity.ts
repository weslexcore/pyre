// Pyre-owned occupancy model for pooled bookings (Open Hours, Social evenings).
//
// Momence cannot share a capacity pool across overlapping sessions and exposes
// no API to adjust a session's capacity, so the landing page shares it instead.
// Momence is the only source of the numbers: each session reports its own
// capacity + spotsRemaining, from which we derive how many people are already
// booked, then sum those across every pooled session that overlaps a given
// clock-hour. The hour's cap is the capacity its sessions were created with
// (10 when one person is working, 20 when two are). A bookable slot's
// availability is bounded by its tightest spanned hour — this works for any
// duration (a 3-hour social evening spans three clock-hours).
//
// All functions here are pure and side-effect free so they can be unit-tested
// in isolation (see scripts / dev verification).

import { SPECIAL_EVENT_TAG } from './events-config';

/** Momence tag that marks a session as shared "open hours" floor time. */
export const OPEN_HOURS_TAG = 'Open Hours';

/**
 * A Momence tag whose sessions share the occupancy pool and get grouped on the
 * schedule: hourly entry slots are shown, and every full-length session sharing
 * a slot's start + location (2hr, 3hr, 4hr, …) is hidden behind that slot's
 * booking modal as a longer duration option.
 */
export interface PooledTagConfig {
  tag: string;
  /**
   * Placeholder long option shown (sold out) on an entry slot that has no
   * full-length partner at all at its start. Omit to simply not offer a longer
   * duration on partner-less slots.
   */
  missingPartnerFallback?: { minutes: number; credits: number };
  /**
   * Own pool: sessions pair up on the schedule like any pooled tag, but share
   * capacity only among themselves, not with the floor pool the other tags
   * use. Sessions that overlap no other session of the tag keep their ordinary
   * schedule row and sell their own Momence capacity.
   */
  ownPool?: boolean;
}

export const POOLED_TAG_CONFIGS: PooledTagConfig[] = [
  // Open Hours always sells 1hr/2hr, so a missing 2-hour partner renders as a
  // sold-out placeholder rather than silently disappearing.
  { tag: OPEN_HOURS_TAG, missingPartnerFallback: { minutes: 120, credits: 2 } },
  // Social evenings: entry slots after the full evening has started (e.g. 7pm,
  // 8pm) have no full-length partner and just offer their single hour.
  { tag: 'Social' },
  // Special events sometimes sell 1hr entries alongside a longer session at the
  // same start (e.g. Blues // Tea // Sauna: 1hr or 2hr at 3pm). Fold the longer
  // session into the entry slot's modal, and share capacity among the special
  // sessions only.
  // Listed last so a special event also tagged Social/Open Hours keeps that
  // tag's rules.
  { tag: SPECIAL_EVENT_TAG, ownPool: true },
];

/** The pooled-tag config matching any of the event's tags, if one exists. */
export function pooledConfigForTags(tags: string[] | undefined): PooledTagConfig | undefined {
  if (!Array.isArray(tags)) return undefined;
  const lower = tags.map((t) => t.trim().toLowerCase());
  return POOLED_TAG_CONFIGS.find((config) => lower.includes(config.tag.toLowerCase()));
}

const MS_PER_HOUR = 60 * 60 * 1000;

/** Minimal shape needed to compute occupancy — decoupled from EventItem. */
export interface OccupancySession {
  isoDate?: string;
  durationMinutes?: number;
  location?: string;
  /** People already booked into this specific session. */
  booked: number;
  /** The session's own Momence capacity (sets the hourly cap). */
  totalSpots?: number;
}

/** People already booked into a session, derived from its capacity feed. */
export function bookedFromSpots(
  totalSpots: number | undefined,
  spotsRemaining: number | undefined
): number {
  if (typeof totalSpots !== 'number' || typeof spotsRemaining !== 'number') return 0;
  return Math.max(0, totalSpots - spotsRemaining);
}

/**
 * The clock-hour start timestamps (ms) a session occupies. A 4:00–6:00 session
 * occupies the hours starting 4:00 and 5:00. Sessions that don't sit exactly on
 * the hour are snapped down to the hour they fall within.
 */
export function hourStartsCovered(startMs: number, durationMinutes: number): number[] {
  if (!Number.isFinite(startMs) || !Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    return [];
  }
  const firstHour = Math.floor(startMs / MS_PER_HOUR) * MS_PER_HOUR;
  const endMs = startMs + durationMinutes * 60 * 1000;
  const hours: number[] = [];
  for (let h = firstHour; h < endMs; h += MS_PER_HOUR) {
    hours.push(h);
  }
  return hours;
}

function occupancyKey(location: string | undefined, hourStartMs: number): string {
  return `${(location ?? '').trim().toLowerCase()}\0${hourStartMs}`;
}

/**
 * Total people booked per (location, clock-hour) across the given sessions.
 * Pass only the sessions that share a pool.
 */
export function computeHourlyOccupancy(sessions: OccupancySession[]): Map<string, number> {
  const occupancy = new Map<string, number>();
  for (const session of sessions) {
    if (!session.isoDate || !session.durationMinutes) continue;
    const startMs = new Date(session.isoDate).getTime();
    if (!Number.isFinite(startMs)) continue;
    for (const hour of hourStartsCovered(startMs, session.durationMinutes)) {
      const key = occupancyKey(session.location, hour);
      occupancy.set(key, (occupancy.get(key) ?? 0) + session.booked);
    }
  }
  return occupancy;
}

/**
 * Per-(location, clock-hour) cap: the Momence capacity of the sessions covering
 * that hour that started last (the largest, when they differ). Capacity follows
 * who is working, so when it changes during the day the new sessions set the new
 * cap: a 12-2pm session created at 10 does not hold the 1pm sessions created at
 * 20 down to 10, and one created at 20 does not lift a 1pm hour created at 10.
 * An hour nothing starts in keeps the cap of the start before it.
 */
export function computeHourlyCaps(sessions: OccupancySession[]): Map<string, number> {
  const latest = new Map<string, { start: number; cap: number }>();
  for (const session of sessions) {
    if (!session.isoDate || !session.durationMinutes) continue;
    if (typeof session.totalSpots !== 'number') continue;
    const startMs = new Date(session.isoDate).getTime();
    if (!Number.isFinite(startMs)) continue;
    const hours = hourStartsCovered(startMs, session.durationMinutes);
    const [start] = hours;
    for (const hour of hours) {
      const key = occupancyKey(session.location, hour);
      const known = latest.get(key);
      if (!known || start > known.start) {
        latest.set(key, { start, cap: session.totalSpots });
      } else if (start === known.start) {
        known.cap = Math.max(known.cap, session.totalSpots);
      }
    }
  }
  return new Map([...latest].map(([key, { cap }]) => [key, cap]));
}

/** Number of sessions covering each (location, clock-hour). */
export function computeHourlySessionCounts(sessions: OccupancySession[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const session of sessions) {
    if (!session.isoDate || !session.durationMinutes) continue;
    const startMs = new Date(session.isoDate).getTime();
    if (!Number.isFinite(startMs)) continue;
    for (const hour of hourStartsCovered(startMs, session.durationMinutes)) {
      const key = occupancyKey(session.location, hour);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

/** Whether a slot shares any clock-hour with another session in `counts`. */
export function overlapsAnotherSession(
  slot: { isoDate?: string; durationMinutes?: number; location?: string },
  counts: Map<string, number>
): boolean {
  if (!slot.isoDate || !slot.durationMinutes) return false;
  const startMs = new Date(slot.isoDate).getTime();
  if (!Number.isFinite(startMs)) return false;
  return hourStartsCovered(startMs, slot.durationMinutes).some(
    (hour) => (counts.get(occupancyKey(slot.location, hour)) ?? 0) > 1
  );
}

/**
 * Seats left in a pool for a slot — the tightest headroom (hourly cap
 * minus people booked) across the clock-hours it spans. `occupancy` already
 * includes every session's existing bookings (including this slot's), so the
 * result is the headroom a new booking could take. Returns +Infinity when
 * no cap is known, leaving the session's own Momence capacity to limit it.
 */
export function poolSpotsLeftForSlot(
  slot: { isoDate?: string; durationMinutes?: number; location?: string },
  occupancy: Map<string, number>,
  caps: Map<string, number>
): number {
  if (!slot.isoDate || !slot.durationMinutes) return Number.POSITIVE_INFINITY;
  const startMs = new Date(slot.isoDate).getTime();
  if (!Number.isFinite(startMs)) return Number.POSITIVE_INFINITY;

  let left = Number.POSITIVE_INFINITY;
  for (const hour of hourStartsCovered(startMs, slot.durationMinutes)) {
    const key = occupancyKey(slot.location, hour);
    const cap = caps.get(key);
    if (typeof cap !== 'number') continue;
    left = Math.min(left, cap - (occupancy.get(key) ?? 0));
  }
  return Math.max(0, left);
}
