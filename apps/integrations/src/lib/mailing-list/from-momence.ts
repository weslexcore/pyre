// The phone numbers and tags on the mailing list. They are Momence's: a
// customer's arrive with them (the member webhook, lib/mailing-list/subscribe),
// and once a day everyone's are read again here, which picks up what changed and
// people who signed up on the website and became customers later. Segments go by
// the tags.
//
// Momence lists 100 members at a time. Each batch is saved as it is read, so a
// run that is cut short has still done its part; the next tick starts over.

import { utcToEastern } from '@pyre/schedule-core';
import { getRedis } from '@pyre/webhook-core';
import type { SupabaseClient } from '@supabase/supabase-js';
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

export interface MomenceDetails {
  phone: string | null;
  /** All of their tags: the ones on the list are replaced by these. */
  tags: string[];
}

/** What the list keeps of each member, by lower-case email. */
export function detailsByEmail(
  members: (Pick<HostMember, 'email' | 'phoneNumber'> & Partial<Pick<HostMember, 'customerTags'>>)[]
): Record<string, MomenceDetails> {
  const people: Record<string, MomenceDetails> = {};
  for (const member of members) {
    const email = member.email?.trim().toLowerCase();
    if (!email) continue;
    people[email] = {
      phone: storedPhone(member.phoneNumber),
      tags: (member.customerTags ?? []).map((tag) => tag.name),
    };
  }
  return people;
}

/** Saves them for whoever is on the list; how many people changed. */
export async function saveFromMomence(
  db: SupabaseClient,
  people: Record<string, MomenceDetails>
): Promise<number> {
  const { data, error } = await db.rpc('newsletter_set_from_momence', { p_people: people });
  if (error) throw new Error(`Could not save phone numbers and tags: ${error.message}`);
  return Number(data ?? 0);
}

/** The daily cron job. A dry run reads Momence and says how many people it found. */
export async function refreshFromMomence(ctx: CronJobContext): Promise<Record<string, unknown>> {
  const db = getDb();
  if (!db) return { skipped: 'no-db' };
  const redis = getRedis();
  const doneKey = `mailing-list-momence:done:${utcToEastern(new Date().toISOString()).date}`;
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

    const people = detailsByEmail(read.flatMap((result) => result.members));
    found += Object.keys(people).length;
    if (!ctx.dryRun) changed += await saveFromMomence(db, people);
  }

  if (!ctx.dryRun) {
    await redis?.set(doneKey, { finishedAt: new Date().toISOString() }, { ex: DONE_TTL_SECONDS });
  }
  return { found, changed, finished: true };
}
