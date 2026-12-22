// The phone numbers on the mailing list. They are Momence's: a customer's
// arrives with them (the member webhook, lib/mailing-list/subscribe), and once
// a day everyone's are read again here, which picks up changed numbers and
// people who signed up on the website and became customers later.
//
// Momence lists 100 members at a time. Each batch is saved as it is read, so a
// run that is cut short has still done its part; the next tick starts over.

import { utcToEastern } from '@pyre/schedule-core';
import { getRedis } from '@pyre/webhook-core';
import { phoneOf } from '@/lib/boards/validate';
import type { CronJobContext } from '@/lib/cron/jobs';
import { getDb } from '@/lib/db';
import { fetchMembersFiltered, type HostMember } from '@/lib/momence/host-api';

const PAGE_SIZE = 100;
const AT_ONCE = 5;
/** Time to leave for a batch to finish in. */
const BATCH_MS = 15_000;
const DONE_TTL_SECONDS = 60 * 60 * 48;

/** A number as the list keeps it: +<digits> when it reads as one, else as given. Null when blank. */
export function storedPhone(raw: string | null | undefined): string | null {
  return phoneOf(raw) ?? (raw?.trim() || null);
}

/** { email: phone } for the members who have both. */
export function phonesByEmail(
  members: Pick<HostMember, 'email' | 'phoneNumber'>[]
): Record<string, string> {
  const phones: Record<string, string> = {};
  for (const member of members) {
    const email = member.email?.trim().toLowerCase();
    const phone = storedPhone(member.phoneNumber);
    if (email && phone) phones[email] = phone;
  }
  return phones;
}

/** The daily cron job. A dry run reads Momence and says how many numbers it found. */
export async function refreshPhones(ctx: CronJobContext): Promise<Record<string, unknown>> {
  const db = getDb();
  if (!db) return { skipped: 'no-db' };
  const redis = getRedis();
  const doneKey = `mailing-list-phones:done:${utcToEastern(new Date().toISOString()).date}`;
  if (!ctx.dryRun && !ctx.force) {
    if (!redis) return { skipped: 'redis-unavailable' };
    if (await redis.get(doneKey)) return { skipped: 'already-done' };
  }

  let found = 0;
  let changed = 0;
  let pages = 1;
  for (let page = 0; page < pages; ) {
    if (ctx.timeRemainingMs() < BATCH_MS) return { found, changed, finished: false };
    // The first page alone says how many there are.
    const batch = page === 0 ? [0] : [];
    for (let next = page; page > 0 && next < pages && batch.length < AT_ONCE; next++) {
      batch.push(next);
    }
    const read = await Promise.all(
      batch.map((at) =>
        // Oldest first, so someone joining meanwhile doesn't move the pages.
        fetchMembersFiltered({
          page: at,
          pageSize: PAGE_SIZE,
          sortBy: 'firstSeenAt',
          sortOrder: 'ASC',
        })
      )
    );
    pages = Math.ceil(read[0].totalCount / PAGE_SIZE);
    page += batch.length;

    const phones = phonesByEmail(read.flatMap((result) => result.members));
    found += Object.keys(phones).length;
    if (ctx.dryRun) continue;
    const { data, error } = await db.rpc('newsletter_set_phones', { p_phones: phones });
    if (error) throw new Error(`Could not save phone numbers: ${error.message}`);
    changed += Number(data ?? 0);
  }

  if (!ctx.dryRun) {
    await redis?.set(doneKey, { finishedAt: new Date().toISOString() }, { ex: DONE_TTL_SECONDS });
  }
  return { found, changed, finished: true };
}
