import { render } from '@react-email/components';
import { createElement } from 'react';
import { plainEmailPage } from '@/emails/plain';
import { EMAIL_TEMPLATES } from '@/emails/registry';
import { allRows } from '@/lib/all-rows';
import { isHtml } from '@/lib/email/custom-html';
import { eventBlocksIn, isUnpicked } from '@/lib/email/events/fill';
import { fillJourneyEvents } from '@/lib/email/events/source';
import type { Db } from '@/lib/http/route';
import {
  fetchHostMember,
  fetchTagMap,
  fetchTagMapFor,
  findMemberByEmail,
  type HostMember,
} from '@/lib/momence/host-api';
import { buildContext, mergeValues } from './context';
import { fillContent, type MergeValues, sampleMergeValues, usedFields } from './merge-fields';
import type { JourneyDefinition, StepContent } from './schema';

// Server-side pieces behind /admin/journeys: rendering a step as it would
// send (sample or live member data), the list page's numbers, and the tag
// check that warns about actions pointing at tags Momence doesn't have.

export interface RenderedStep {
  subject: string;
  /** What the preview shows; a plain text email's is only for looking at. */
  html: string;
  /** Whether it goes out as `text` alone. */
  plain: boolean;
  /** The plain-text part, for a plain text email or when asked for (Pyre Agent reads this, not the HTML). */
  text?: string;
  /** Merge fields with no value and no fallback — the step would be skipped. */
  missing: string[];
  /** Events the email would go out without now, and why. */
  eventProblems: string[];
  values: MergeValues;
}

const PREVIEW_UNSUBSCRIBE = 'https://pyre-integrations.vercel.app/api/unsubscribe?token=preview';

/**
 * Render step content. With `memberId` (or `memberEmail`), merge fields come
 * from that member's live Momence data; otherwise from the catalog's samples.
 */
export async function renderStep(
  /** utm_campaign for the email's links: the journey's campaign, or its id. */
  campaign: string,
  content: StepContent,
  {
    memberId,
    memberEmail,
    stepKey,
    plainText = false,
  }: { memberId?: number; memberEmail?: string; stepKey?: string; plainText?: boolean } = {}
): Promise<RenderedStep | { error: string }> {
  if (content.type === 'none') return { error: 'This step sends no email' };

  const events = await fillJourneyEvents(content, { samples: true });
  const unpicked = eventBlocksIn(content).flatMap(({ block: b, index }) => {
    if (!isUnpicked(b)) return [];
    const what = `has no ${b.tags ? 'tag' : 'event'} picked yet, so it is left out.`;
    return [isHtml(content) ? `The event ${what}` : `Block ${index + 1} (event) ${what}`];
  });

  let values: MergeValues = sampleMergeValues();
  if (memberId !== undefined || memberEmail) {
    let member: HostMember | null;
    try {
      member =
        memberId !== undefined
          ? await fetchHostMember(memberId)
          : await findMemberByEmail(memberEmail ?? '');
    } catch {
      member = null;
    }
    if (!member) return { error: 'That customer could not be found in Momence' };
    const ctx = buildContext(
      {
        memberId: member.id,
        email: member.email,
        firstName: member.firstName,
        lastName: member.lastName,
      },
      { member }
    );
    values = await mergeValues(ctx, usedFields(events.content));
  }

  const { content: filled, missing } = fillContent(events.content, values);
  const props = {
    firstName: values.firstName ?? '',
    format: filled.format,
    html: filled.html,
    subject: filled.subject,
    preview: filled.preview,
    background: filled.background,
    logo: filled.logo,
    blocks: filled.blocks,
    fills: events.fills,
    campaign,
    stepKey,
    unsubscribeUrl: PREVIEW_UNSUBSCRIBE,
  };
  const words = EMAIL_TEMPLATES.journey.plainText?.(props) ?? null;
  const custom = EMAIL_TEMPLATES.journey.customHtml?.(props);
  const element = createElement(EMAIL_TEMPLATES.journey.Component, props);
  const [html, text] =
    words !== null
      ? [plainEmailPage(words), words]
      : custom
        ? [custom.html, custom.text]
        : await Promise.all([
            render(element),
            plainText ? render(element, { plainText: true }) : undefined,
          ]);
  return {
    subject: EMAIL_TEMPLATES.journey.subject(props),
    html,
    plain: words !== null,
    ...(text !== undefined ? { text } : {}),
    missing,
    eventProblems: [...unpicked, ...events.problems.map((p) => p.message), ...events.empty],
    values,
  };
}

// --- List stats ---

export interface JourneyStats {
  active: number;
  completed: number;
  exited: number;
  /** Last 30 days. */
  sent30d: number;
  delivered30d: number;
  opened30d: number;
  clicked30d: number;
}

const emptyStats = (): JourneyStats => ({
  active: 0,
  completed: 0,
  exited: 0,
  sent30d: 0,
  delivered30d: 0,
  opened30d: 0,
  clicked30d: 0,
});

export async function journeyStats(db: Db): Promise<Record<string, JourneyStats>> {
  const since = new Date(Date.now() - 30 * 24 * 3_600_000).toISOString();
  const [enrollments, sends] = await Promise.all([
    allRows<{ journey_id: string; status: 'active' | 'completed' | 'exited' }>(() =>
      db.from('journey_enrollments').select('journey_id, status').order('id')
    ),
    allRows<{
      journey_id: string;
      delivered_at: string | null;
      opened_at: string | null;
      clicked_at: string | null;
    }>(() =>
      db
        .from('email_sends')
        .select('journey_id, delivered_at, opened_at, clicked_at')
        .not('journey_id', 'is', null)
        .eq('status', 'sent')
        .gte('sent_at', since)
        .order('id')
    ),
  ]);
  if (enrollments.error) throw new Error(enrollments.error.message);
  if (sends.error) throw new Error(sends.error.message);

  const stats: Record<string, JourneyStats> = {};
  for (const row of enrollments.data) {
    stats[row.journey_id] ??= emptyStats();
    stats[row.journey_id][row.status] += 1;
  }
  for (const row of sends.data) {
    stats[row.journey_id] ??= emptyStats();
    const s = stats[row.journey_id];
    s.sent30d += 1;
    if (row.delivered_at) s.delivered30d += 1;
    if (row.opened_at) s.opened30d += 1;
    if (row.clicked_at) s.clicked30d += 1;
  }
  return stats;
}

// --- Tags ---

/** Tags a definition names (actions, completion, conditions, sweep filters). */
export function tagsIn(definition: JourneyDefinition): string[] {
  const tags = new Set<string>();
  const trigger = definition.trigger;
  if (trigger.type === 'sweep') {
    for (const t of [...trigger.withTags, ...trigger.withoutTags]) tags.add(t);
  }
  for (const a of [...definition.onEnd, ...definition.steps.flatMap((s) => s.actions)])
    tags.add(a.tag);
  if (definition.completionTag) tags.add(definition.completionTag);
  for (const c of [
    ...definition.enrollIf,
    ...definition.exitIf,
    ...definition.steps.flatMap((s) => s.skipIf),
  ]) {
    if (c.type === 'has-tag' && c.tag) tags.add(c.tag);
  }
  return [...tags];
}

/** Which of these tags Momence doesn't have (null when Momence can't be asked). */
export async function missingTags(tags: string[]): Promise<string[] | null> {
  if (tags.length === 0) return [];
  try {
    const map = await fetchTagMapFor(tags);
    return tags.filter((t) => !(t.trim().toLowerCase() in map));
  } catch {
    return null;
  }
}

export async function allTagNames(): Promise<string[]> {
  try {
    return Object.keys(await fetchTagMap()).sort();
  } catch {
    return [];
  }
}
