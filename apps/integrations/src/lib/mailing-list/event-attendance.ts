// Which tagged events people on the mailing list came to, for segments that go
// by it. Each hour the past week's sessions are listed from Momence with their
// tags (momence_events), and the people checked in to the ones that are over
// are kept (event_attendance). The first run lists every session there has been,
// and their check-ins are read over the next few ticks, newest first.
//
// Check-ins are read twice: soon after the end, and again a day later for the
// ones staff put right afterwards. An event that can't be read is tried again on
// the next tick. Tags changed on an event more than a week old are picked up by
// running the job with force=1, which lists everything again.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { CronJobContext } from '@/lib/cron/jobs';
import { getDb } from '@/lib/db';
import {
  bookingMember,
  fetchHostSessions,
  fetchSessionBookings,
  type HostSession,
  MomenceApiError,
  type SessionBooking,
} from '@/lib/momence/host-api';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Before Pyre opened. */
const HISTORY_START = '2025-01-01T00:00:00.000Z';
/** How far back sessions are listed again, for tags put on late. */
const RELIST_DAYS = 7;
/** Time to leave for a batch of events to finish in. */
const BATCH_MS = 12_000;
const AT_ONCE = 4;
/** Events looked at in one run; the rest wait for the next tick. */
const PER_RUN = 200;

interface EventRow {
  session_id: number;
  tags: string[];
  ends_at: string;
}

/** What is kept of each session; one nobody booked is left out. */
export function eventRows(
  sessions: Pick<HostSession, 'id' | 'endsAt' | 'bookingCount' | 'tags'>[]
): EventRow[] {
  const rows = new Map<number, EventRow>();
  for (const { id, endsAt, bookingCount, tags } of sessions) {
    if (bookingCount === 0) continue;
    const names = (tags ?? []).map((tag) => tag.name.trim().toLowerCase()).filter(Boolean);
    rows.set(id, { session_id: id, tags: [...new Set(names)].sort(), ends_at: endsAt });
  }
  return [...rows.values()];
}

/** The addresses of everyone who was checked in, each once. */
export function checkedInEmails(bookings: SessionBooking[]): string[] {
  const emails = bookings
    .filter((booking) => booking.checkedIn && !booking.cancelledAt)
    .map((booking) => bookingMember(booking)?.email ?? '');
  return [...new Set(emails.filter(Boolean))];
}

/** Lists sessions that have started, from the week before or, the first time, from the start. */
async function listEvents(
  db: SupabaseClient,
  now: number,
  everything: boolean
): Promise<EventRow[]> {
  const { data, error } = await db.from('momence_events').select('session_id').limit(1);
  if (error) throw new Error(`Could not read the events: ${error.message}`);
  const first = everything || (data ?? []).length === 0;
  return eventRows(
    await fetchHostSessions({
      startAfter: first ? HISTORY_START : new Date(now - RELIST_DAYS * DAY_MS).toISOString(),
      startBefore: new Date(now).toISOString(),
    })
  );
}

/** Over, tagged, and not read since: the first time, or the second a day on. Newest first. */
async function eventsToRead(
  db: SupabaseClient,
  now: number
): Promise<{ due: EventRow[]; total: number }> {
  const { data, count, error } = await db
    .from('momence_events')
    .select('session_id, tags, ends_at', { count: 'exact' })
    .eq('settled', false)
    .neq('tags', '{}')
    .lt('ends_at', new Date(now).toISOString())
    .or(`attendance_read_at.is.null,ends_at.lt.${new Date(now - DAY_MS).toISOString()}`)
    .order('ends_at', { ascending: false })
    .limit(PER_RUN);
  if (error) throw new Error(`Could not read the events: ${error.message}`);
  const due = (data ?? []) as EventRow[];
  return { due, total: count ?? due.length };
}

async function readEvent(db: SupabaseClient, event: EventRow, now: number): Promise<void> {
  const bookings = await fetchSessionBookings(event.session_id).catch((e) => {
    // Taken off the calendar: nobody came.
    if (e instanceof MomenceApiError && e.status === 404) return [];
    throw e;
  });
  const { error } = await db.rpc('set_event_attendance', {
    p_session: event.session_id,
    p_emails: checkedInEmails(bookings),
    p_settled: Date.parse(event.ends_at) < now - DAY_MS,
  });
  if (error) throw new Error(error.message);
}

/** The hourly cron job. A dry run says how many events it would keep and read. */
export async function syncEventAttendance(ctx: CronJobContext): Promise<Record<string, unknown>> {
  const db = getDb();
  if (!db) return { skipped: 'no-db' };
  if (ctx.timeRemainingMs() < BATCH_MS) return { skipped: 'out-of-time' };
  const now = Date.now();

  // Without the list, the events already kept can still be read.
  let events: number | null = null;
  try {
    const rows = await listEvents(db, now, ctx.force ?? false);
    if (!ctx.dryRun && rows.length > 0) {
      const { error } = await db.from('momence_events').upsert(rows, { onConflict: 'session_id' });
      if (error) throw new Error(error.message);
    }
    events = rows.length;
  } catch (e) {
    console.error('[Event attendance] Could not list the events:', e);
  }

  const { due, total } = await eventsToRead(db, now);
  if (ctx.dryRun) return { events, due: total };

  let read = 0;
  let failed = 0;
  for (let at = 0; at < due.length && ctx.timeRemainingMs() >= BATCH_MS; at += AT_ONCE) {
    const batch = due.slice(at, at + AT_ONCE);
    const results = await Promise.allSettled(batch.map((event) => readEvent(db, event, now)));
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        read += 1;
        return;
      }
      failed += 1;
      console.error(`[Event attendance] Session ${batch[i].session_id}:`, result.reason);
    });
  }
  return { events, read, failed, left: total - read - failed };
}
