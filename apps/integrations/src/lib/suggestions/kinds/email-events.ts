// The event blocks in an email Pyre Agent suggests. It names an event by id;
// the details the block shows come from Momence here, never from the model.
// Server-only.

import { detailsOf } from '@/lib/email/events/fill';
import { refreshEvents } from '@/lib/email/events/source';
import type { BlockContent, JourneyDefinition } from '@/lib/email/journeys/schema';

type Filled<T> = { ok: true; value: T } | { ok: false; status: 422; error: string };

/**
 * The content with its events' details filled in. Refuses an event it can't
 * promote, unless the block already had that event's details: one that was in
 * the email before must not block a change to something else.
 */
export async function withEventDetails(content: BlockContent): Promise<Filled<BlockContent>> {
  const fresh = await refreshEvents(content);
  const refused = fresh.problems.filter(({ index }) => {
    const block = content.blocks[index];
    return block.type === 'event' && !detailsOf(block);
  });
  if (refused.length > 0) {
    return {
      ok: false,
      status: 422,
      error: `${refused.map((p) => p.message).join(' ')} get_email_events lists the ones to choose from.`,
    };
  }
  return { ok: true, value: fresh.content };
}

/** The same for every step of a journey. */
export async function withJourneyEventDetails(
  definition: JourneyDefinition
): Promise<Filled<JourneyDefinition>> {
  const steps: JourneyDefinition['steps'] = [];
  for (const step of definition.steps) {
    if (step.content.type !== 'blocks') {
      steps.push(step);
      continue;
    }
    const filled = await withEventDetails(step.content);
    if (!filled.ok) {
      return { ...filled, error: `Step "${step.name || step.key}": ${filled.error}` };
    }
    steps.push({ ...step, content: filled.value });
  }
  return { ok: true, value: { ...definition, steps } };
}
