// Typing indicators in a shared Pyre Agent conversation. Each person in it
// announces on the conversation's Realtime channel (Presence) whether they
// are typing, with a stamp that moves every time they do. A reader never
// trusts "typing" on its own: an announcement counts only while it is the
// newest from that person and was seen to change in the last few seconds, so
// one that was never taken back (a closed tab, a dropped socket, an entry
// Presence still holds from an older connection) goes out by itself.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PresenceState } from '@/lib/client/realtime';

/** A draft untouched for this long no longer counts as typing (the sender's side). */
export const TYPING_IDLE_MS = 4000;
/** While typing goes on, the announcement is refreshed this often. */
export const TYPING_REFRESH_MS = 2500;
/** An announcement not refreshed for this long is dropped (the reader's side). */
export const TYPING_STALE_MS = 6000;

/** What each person in a shared conversation announces on its channel. */
export interface TypingPresence {
  email: string;
  typing: boolean;
  /** The sender's clock when this was announced; only ever compared with itself. */
  at: number;
}

/** Each other person's newest announcement. */
export function latestAnnouncements(
  presence: PresenceState<TypingPresence>,
  me: string
): Map<string, { typing: boolean; at: number }> {
  const latest = new Map<string, { typing: boolean; at: number }>();
  for (const entries of Object.values(presence)) {
    for (const entry of entries) {
      if (!entry.email || entry.email === me) continue;
      const at = typeof entry.at === 'number' ? entry.at : 0;
      const have = latest.get(entry.email);
      if (!have || at >= have.at) latest.set(entry.email, { typing: entry.typing === true, at });
    }
  }
  return latest;
}

/** When this browser saw each person's newest announcement arrive. */
export type SeenTyping = Map<string, { at: number; seenAt: number }>;

/**
 * The other people typing right now: their newest announcement says so and
 * it arrived (or was refreshed) within TYPING_STALE_MS of `now`. `seen` is
 * updated in place with the arrivals, on this browser's clock.
 */
export function typingNow(
  presence: PresenceState<TypingPresence>,
  me: string,
  seen: SeenTyping,
  now: number
): string[] {
  const latest = latestAnnouncements(presence, me);
  for (const email of [...seen.keys()]) if (!latest.has(email)) seen.delete(email);
  const typing: string[] = [];
  for (const [email, { typing: on, at }] of latest) {
    const was = seen.get(email);
    if (!was || was.at !== at) seen.set(email, { at, seenAt: now });
    const seenAt = seen.get(email)?.seenAt ?? now;
    if (on && now - seenAt < TYPING_STALE_MS) typing.push(email);
  }
  return typing.sort();
}

/** The other people typing, kept current: an indicator left on goes out on its own. */
export function useOthersTyping(presence: PresenceState<TypingPresence>, me: string): string[] {
  const seen = useRef<SeenTyping>(new Map());
  const [now, setNow] = useState(() => Date.now());
  // biome-ignore lint/correctness/useExhaustiveDependencies: now is the clock tick that re-reads it
  const typing = useMemo(
    () => typingNow(presence, me, seen.current, Date.now()),
    [presence, me, now]
  );
  const any = typing.length > 0;
  useEffect(() => {
    if (!any) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [any]);
  return typing;
}

/** "Sam is typing", "Sam and Ana are typing", "3 people are typing". */
export function typingLabel(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} is typing`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing`;
  return `${names.length} people are typing`;
}
