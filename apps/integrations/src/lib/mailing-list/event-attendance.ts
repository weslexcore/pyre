// Which tagged events people on the mailing list came to, for segments that go
// by it. Momence's events feed has the tags but lists only what is still to
// come, so each hour the tags of everything in it are kept (momence_events), and
// once an event is over the people checked in to it are (event_attendance).
//
// Check-ins are read twice: soon after the end, and again a day later for the
// ones staff put right afterwards. An event that can't be read is tried again on
// the next tick.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { CronJobContext } from '@/lib/cron/jobs';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import {
  bookingMember,
  fetchHostMember,
  fetchSessionBookings,
  MomenceApiError,
} from '@/lib/momence/host-api';
import { fetchMomenceEvents, type MomenceEvent } from '@/lib/momence-events';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Time to leave for one event to finish in. */
const EVENT_MS = 12_000;
/** Events looked at in one run; the rest wait for the next tick. */
const EVENTS_AT_ONCE = 200;

interface EventRow {
  session_id: number;
  tags: string[];
  ends_at: string;
}

/** An event's tags as rules hold them: lower case, each once, in order. */
export function eventTagNames(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const names = tags
    .map((tag) => (typeof tag === 'string' ? tag : (tag as { name?: unknown } | null)?.name))
    .filter((name): name is string => typeof name === 'string')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(names)].sort();
}

/** What is kept of each event in the feed, once an id. */
export function eventRows(events: MomenceEvent[]): EventRow[] {
  const rows = new Map<number, EventRow>();
  for (const event of events) {
    const id = Number(event.id);
    const start = Date.parse(event.dateTime);
    if (!Number.isSafeInteger(id) || !Number.isFinite(start) || !(event.duration > 0)) continue;
    if (event.isCancelled || event.isDeleted) continue;
    rows.set(id, {
      session_id: id,
      tags: eventTagNames(event.tags),
      ends_at: new Date(start + event.duration * 60_000).toISOString(),
    });
  }
  return [...rows.values()];
}

const isGone = (e: unknown) => e instanceof MomenceApiError && e.status === 404;

/**
 * The addresses of everyone checked in to a session. `known` keeps addresses
 * looked up by member id, for bookings that come without one. Throws rather than
 * leave someone out because Momence didn't answer.
 */
export async function checkedInEmails(
  sessionId: number,
  known: Map<string, string>
): Promise<string[]> {
  const emails = new Set<string>();
  for (const booking of await fetchSessionBookings(sessionId)) {
    if (booking.cancelledAt || !booking.checkedIn) continue;
    const person = bookingMember(booking);
    if (!person) throw new Error(`Booking ${booking.id} doesn't say whose it is`);
    let { email } = person;
    if (!email) {
      const cached = known.get(person.memberId);
      email =
        cached ??
        (await fetchHostMember(Number(person.memberId)).then(
          (member) => normalizeEmail(member.email ?? ''),
          (e) => {
            // A member since deleted has no address to match.
            if (isGone(e)) return '';
            throw e;
          }
        ));
      known.set(person.memberId, email);
    }
    if (email) emails.add(email);
  }
  return [...emails];
}

/** Over, tagged, and not read since: the first time, or the second a day on. Newest first. */
async function eventsToRead(db: SupabaseClient, now: number): Promise<EventRow[]> {
  const { data, error } = await db
    .from('momence_events')
    .select('session_id, tags, ends_at')
    .eq('settled', false)
    .neq('tags', '{}')
    .lt('ends_at', new Date(now).toISOString())
    .or(`attendance_read_at.is.null,ends_at.lt.${new Date(now - DAY_MS).toISOString()}`)
    .order('ends_at', { ascending: false })
    .limit(EVENTS_AT_ONCE);
  if (error) throw new Error(`Could not read the events: ${error.message}`);
  return (data ?? []) as EventRow[];
}

/** The hourly cron job. A dry run says how many events it would keep and read. */
export async function syncEventAttendance(ctx: CronJobContext): Promise<Record<string, unknown>> {
  const db = getDb();
  if (!db) return { skipped: 'no-db' };

  // Without the feed, the events already kept can still be read.
  let events: number | null = null;
  try {
    const rows = eventRows(await fetchMomenceEvents(AbortSignal.timeout(10_000)));
    if (!ctx.dryRun && rows.length > 0) {
      const { error } = await db.from('momence_events').upsert(rows, { onConflict: 'session_id' });
      if (error) throw new Error(error.message);
    }
    events = rows.length;
  } catch (e) {
    console.error('[Event attendance] Could not keep the event tags:', e);
  }

  const now = Date.now();
  const due = await eventsToRead(db, now);
  if (ctx.dryRun) return { events, due: due.length };

  const known = new Map<string, string>();
  let read = 0;
  let failed = 0;
  for (const event of due) {
    if (ctx.timeRemainingMs() < EVENT_MS) break;
    try {
      const emails = await checkedInEmails(event.session_id, known).catch((e) => {
        // Taken off the calendar: nobody came.
        if (isGone(e)) return [];
        throw e;
      });
      const { error } = await db.rpc('set_event_attendance', {
        p_session: event.session_id,
        p_emails: emails,
        p_settled: Date.parse(event.ends_at) < now - DAY_MS,
      });
      if (error) throw new Error(error.message);
      read += 1;
    } catch (e) {
      failed += 1;
      console.error(`[Event attendance] Session ${event.session_id}:`, e);
    }
  }
  return { events, read, failed, left: due.length - read - failed };
}
