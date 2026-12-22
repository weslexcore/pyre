// Everyone's phone number in Momence, by email, for the Subscribers table.
//
// Momence keeps the numbers and lists 100 members at a time, so all of them
// are read at once and cached for an hour (Redis, and this instance), never
// stored in Supabase. A number changed in Momence shows here within the hour.
// Server-only.

import { getRedis } from '@pyre/webhook-core';
import { fetchMembersFiltered } from './host-api';

export type Phones = Record<string, string>;

const CACHE_KEY = 'cache:momence:phones';
const TTL_SECONDS = 60 * 60;
/** How long this instance goes without asking Redis again. */
const LOCAL_MS = 5 * 60_000;
const PAGE_SIZE = 100;
const AT_ONCE = 5;

let local: { phones: Phones; at: number } | null = null;

/** The numbers if they have been read lately; null means loadPhones is needed. */
export async function cachedPhones(): Promise<Phones | null> {
  if (local && Date.now() - local.at < LOCAL_MS) return local.phones;
  const redis = getRedis();
  if (!redis) return local && Date.now() - local.at < TTL_SECONDS * 1000 ? local.phones : null;
  try {
    const phones = await redis.get<Phones>(CACHE_KEY);
    if (phones) local = { phones, at: Date.now() };
    return phones ?? null;
  } catch (error) {
    console.error('[Subscribers] could not read the cached phone numbers', error);
    return null;
  }
}

/** Reads every member from Momence and caches their numbers. Throws when Momence can't be read. */
export async function loadPhones(): Promise<Phones> {
  const phones: Phones = {};
  const readPage = async (page: number) => {
    const { members, totalCount } = await fetchMembersFiltered({
      page,
      pageSize: PAGE_SIZE,
      sortBy: 'firstSeenAt',
      sortOrder: 'ASC',
    });
    for (const member of members) {
      const email = member.email?.trim().toLowerCase();
      const phone = member.phoneNumber?.trim();
      if (email && phone) phones[email] = phone;
    }
    return totalCount;
  };
  const pages = Math.ceil((await readPage(0)) / PAGE_SIZE);
  for (let page = 1; page < pages; page += AT_ONCE) {
    const batch = Array.from({ length: Math.min(AT_ONCE, pages - page) }, (_, i) => page + i);
    await Promise.all(batch.map(readPage));
  }

  local = { phones, at: Date.now() };
  try {
    await getRedis()?.set(CACHE_KEY, phones, { ex: TTL_SECONDS });
  } catch (error) {
    console.error('[Subscribers] could not cache the phone numbers', error);
  }
  return phones;
}
