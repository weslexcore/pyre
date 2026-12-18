// The links a knowledge session may open with read_web_page (see ./web):
// search results and the links on pages already read are kept in the
// session's durable state, and the links the person typed are read from the
// audit log's record of their questions when a link is not already known.
//
// The state slot is the durable store. A per-process copy is kept beside it
// so a state read or write that fails (it needs an active eve context)
// degrades to "known for as long as this instance lives" rather than to a
// reader that refuses every search result.

import { defineState } from 'eve/context';
import { getDb } from '../db';
import { type KnownUrls, urlKey, urlsIn } from './web';

/** Newest kept; a session that has seen more than this forgets its oldest links. */
const MAX_KNOWN = 600;
const MAX_SESSIONS_IN_MEMORY = 200;

const knownState = defineState('pyre.knowledge.web-links', () => ({ keys: [] as string[] }));

const inMemory = new Map<string, Set<string>>();

function memoryFor(sessionId: string): Set<string> {
  let set = inMemory.get(sessionId);
  if (!set) {
    if (inMemory.size >= MAX_SESSIONS_IN_MEMORY) {
      const oldest = inMemory.keys().next().value;
      if (oldest !== undefined) inMemory.delete(oldest);
    }
    set = new Set();
    inMemory.set(sessionId, set);
  }
  return set;
}

export function sessionKnownUrls(sessionId: string | null): KnownUrls {
  // Without a session id there is nothing to key the copy on, and one shared
  // set would let sessions open each other's links.
  const memory = sessionId ? memoryFor(sessionId) : new Set<string>();
  return {
    has(url) {
      const key = urlKey(url);
      if (!key) return false;
      if (memory.has(key)) return true;
      try {
        return knownState.get().keys.includes(key);
      } catch (error) {
        console.warn('[web] could not read the session links:', error);
        return false;
      }
    },
    add(urls) {
      const keys = urls.map(urlKey).filter((k): k is string => k !== null);
      if (keys.length === 0) return;
      for (const key of keys) memory.add(key);
      try {
        knownState.update((state) => ({
          keys: [...new Set([...state.keys, ...keys])].slice(-MAX_KNOWN),
        }));
      } catch (error) {
        console.warn('[web] could not save the session links:', error);
      }
    },
  };
}

/**
 * The links the person wrote in this conversation: every question (and
 * "Send now" addition) the audit log holds for the session. The log stores
 * only what they typed, so a link in a document or an earlier answer never
 * counts.
 */
export async function askedUrls(sessionId: string | null): Promise<string[]> {
  if (!sessionId) return [];
  const { data, error } = await getDb()
    .from('knowledge_queries')
    .select('question, steers')
    .eq('session_id', sessionId);
  if (error) {
    console.warn('[web] could not read the questions of the session:', error.message);
    return [];
  }
  const text = ((data ?? []) as { question: string | null; steers: unknown }[])
    .map((row) => `${row.question ?? ''}\n${row.steers ? JSON.stringify(row.steers) : ''}`)
    .join('\n');
  // JSON escapes nothing a URL holds except the quote that ends it.
  return urlsIn(text);
}
