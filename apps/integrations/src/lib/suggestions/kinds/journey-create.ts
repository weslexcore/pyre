// journey.create: a new journey, created by the approver the way "New
// journey" creates one — switched off and in test mode, so approving never
// emails a customer; turning it on stays a deliberate switch on its page —
// and linked to an evergreen campaign of its own when the definition names
// none, as the page does.

import { ensureJourneyCampaign } from '@/lib/email/journeys/campaign';
import { createJourney, definitionProblems, getJourneyRow } from '@/lib/email/journeys/store';
import { journeyHref } from '../email-kinds';
import { PAYLOAD_PARSERS } from '../types';
import { assertCanApply } from './email-access';
import { withJourneyEventDetails } from './email-events';
import type { KindHandler } from './handler';

export const journeyCreate: KindHandler<'journey.create'> = {
  parse: PAYLOAD_PARSERS['journey.create'],

  async validate(_db, payload) {
    const problems = definitionProblems(payload.definition, null);
    if (problems.length > 0) return { ok: false, status: 422, error: problems.join('; ') };
    const existing = await getJourneyRow(payload.id);
    if (existing) {
      return {
        ok: false,
        status: 409,
        error: `A journey with the id "${payload.id}" already exists; pick another id, or suggest an edit to that one`,
      };
    }
    const definition = await withJourneyEventDetails(payload.definition);
    if (!definition.ok) return definition;
    return { ok: true, payload: { ...payload, definition: definition.value }, target: null };
  },

  async apply(_db, payload, context) {
    const actor = await assertCanApply('journey.create', context.actor);
    const result = {
      resultType: 'journey' as const,
      resultId: payload.id,
      label: payload.name,
      href: journeyHref(payload.id),
    };
    // A retry after a crash finds the journey the first attempt created.
    const existing = await getJourneyRow(payload.id);
    if (existing) {
      if (existing.updated_by === actor && existing.name === payload.name) return result;
      throw new Error(`A journey with the id "${payload.id}" already exists`);
    }

    let definition = payload.definition;
    if (!definition.campaign) {
      const linked = await ensureJourneyCampaign({ id: payload.id, name: payload.name }, actor);
      if (linked.ok) definition = { ...definition, campaign: linked.campaign.slug };
    }
    const created = await createJourney({ id: payload.id, name: payload.name, definition }, actor);
    if (!created.ok) {
      throw new Error(
        created.issues?.length ? `${created.error}: ${created.issues.join('; ')}` : created.error
      );
    }
    return result;
  },
};
