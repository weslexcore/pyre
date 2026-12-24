// What a segment of the mailing list can ask of a subscriber. A segment is
// everyone who matches all of its rules, plus anyone added by hand; with no
// rules it is only the latter. Postgres does the matching
// (newsletter_subscribers_matching, which reads these same keys), so the
// count on the page and the people an issue goes to come from one place.
// Client-bundle-safe.

import { z } from 'zod';

export const SEGMENT_LIMITS = {
  name: 60,
  sources: 40,
  tags: 40,
  days: 3650,
  segments: 100,
  addAtOnce: 500,
};

const days = z
  .number({ error: 'Days must be a number' })
  .int('Days must be a whole number')
  .min(1, 'Days must be at least 1')
  .max(SEGMENT_LIMITS.days, `Days can be at most ${SEGMENT_LIMITS.days}`);

/** Tag names, in lower case as the mailing list keeps them. */
const tags = z
  .array(z.string().trim().toLowerCase().min(1, 'A tag needs a name').max(200, 'Unknown tag'))
  .min(1)
  .max(SEGMENT_LIMITS.tags, `Choose at most ${SEGMENT_LIMITS.tags} tags`);

// Strict: a key Postgres doesn't read would match more people than it says.
export const segmentRulesSchema = z.strictObject({
  /** On this list. */
  list: z.literal('volunteer').optional(),
  /** Joined through any of these. */
  sources: z
    .array(z.string().regex(/^[a-z0-9_-]{1,60}$/, 'Unknown sign-up source'))
    .min(1)
    .max(SEGMENT_LIMITS.sources)
    .optional(),
  /** Has any of these tags, Momence's or our own. */
  tags: tags.optional(),
  /** Has none of these. */
  withoutTags: tags.optional(),
  /** Was checked in to an event with any of these tags: the event's, not the person's. */
  attendedTags: tags.optional(),
  /** Was never checked in to an event with any of these. */
  notAttendedTags: tags.optional(),
  joinedWithinDays: days.optional(),
  joinedBeforeDays: days.optional(),
  /** Clicked a link in any of our emails. */
  clickedWithinDays: days.optional(),
  notClickedWithinDays: days.optional(),
});

export type SegmentRules = z.infer<typeof segmentRulesSchema>;

export function parseSegmentRules(
  value: unknown
): { ok: true; rules: SegmentRules } | { ok: false; error: string } {
  const parsed = segmentRulesSchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') };
  }
  return { ok: true, rules: parsed.data };
}

const dayCount = (n: number) => (n === 1 ? 'day' : `${n} days`);

/** A sign-up source as people read it: website_form → "website form". */
export function sourceLabel(source: string): string {
  return source.replace(/[_-]+/g, ' ');
}

/** The rules in words, one line each; empty when there are none. */
export function describeSegmentRules(rules: SegmentRules): string[] {
  const lines: string[] = [];
  if (rules.list) lines.push('On the volunteer list');
  if (rules.sources) lines.push(`Joined through ${rules.sources.map(sourceLabel).join(' or ')}`);
  if (rules.tags) lines.push(`Tagged ${rules.tags.join(' or ')}`);
  if (rules.withoutTags) lines.push(`Not tagged ${rules.withoutTags.join(' or ')}`);
  if (rules.attendedTags) {
    lines.push(`Came to an event tagged ${rules.attendedTags.join(' or ')}`);
  }
  if (rules.notAttendedTags) {
    lines.push(`Has not come to an event tagged ${rules.notAttendedTags.join(' or ')}`);
  }
  if (rules.joinedWithinDays) lines.push(`Joined in the last ${dayCount(rules.joinedWithinDays)}`);
  if (rules.joinedBeforeDays) {
    lines.push(
      `Joined more than ${rules.joinedBeforeDays} day${rules.joinedBeforeDays === 1 ? '' : 's'} ago`
    );
  }
  if (rules.clickedWithinDays) {
    lines.push(`Clicked an email in the last ${dayCount(rules.clickedWithinDays)}`);
  }
  if (rules.notClickedWithinDays) {
    lines.push(`Has not clicked an email in the last ${dayCount(rules.notClickedWithinDays)}`);
  }
  return lines;
}
