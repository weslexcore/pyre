// campaign.create: a new campaign in the Campaigns tool, with any placement
// links the suggestion asked for, made by the approver as the page makes
// them: the same form checks (lib/campaigns/validate), the slug taken from
// the name and never changed after, and links from the same builder.

import { createCampaign, getCampaignBySlug, type UtmCampaign } from '@pyre/webhook-core';
import { LANDING_ORIGIN } from '@/lib/campaigns/server';
import { slugifyCampaign } from '@/lib/campaigns/slug';
import { normalizeCampaignInput, normalizeLinkRequest } from '@/lib/campaigns/validate';
import { campaignHref } from '../email-kinds';
import { PAYLOAD_PARSERS } from '../types';
import { addLinks, linkBody } from './campaign-links';
import { assertCanApply } from './email-access';
import type { KindHandler } from './handler';

export const campaignCreate: KindHandler<'campaign.create'> = {
  parse: PAYLOAD_PARSERS['campaign.create'],

  async validate(_db, payload) {
    const input = normalizeCampaignInput(
      payload.fields as unknown as Record<string, unknown>,
      LANDING_ORIGIN
    );
    if (!input.ok) return { ok: false, status: 422, error: input.error };
    for (const link of payload.links) {
      const checked = normalizeLinkRequest(linkBody(link), LANDING_ORIGIN);
      if (!checked.ok) {
        return { ok: false, status: 422, error: `Link ${link.placementKey}: ${checked.error}` };
      }
    }
    const taken = await getCampaignBySlug(slugifyCampaign(input.value.name));
    if (taken) {
      return {
        ok: false,
        status: 409,
        error: `A campaign called "${taken.name}" already uses that name; suggest an edit to it (id ${taken.id}) or pick another name`,
      };
    }
    return { ok: true, payload, target: null };
  },

  async apply(_db, payload, context) {
    const actor = await assertCanApply('campaign.create', context.actor);
    const input = normalizeCampaignInput(
      payload.fields as unknown as Record<string, unknown>,
      LANDING_ORIGIN
    );
    if (!input.ok) throw new Error(input.error);

    const made = await createCampaign({ ...input.value, createdBy: actor });
    let campaign: UtmCampaign;
    if (made.ok) {
      campaign = made.campaign;
    } else if (
      made.reason === 'slug_taken' &&
      made.existing.createdBy === actor &&
      made.existing.name === input.value.name
    ) {
      // A retry after a crash finds the campaign the first attempt created.
      campaign = made.existing;
    } else if (made.reason === 'slug_taken') {
      throw new Error(`A campaign called "${made.existing.name}" already uses that name`);
    } else {
      throw new Error(`The campaign could not be created: ${made.reason}`);
    }

    await addLinks(campaign.id, payload.links, actor);
    return {
      resultType: 'utm_campaign',
      resultId: campaign.id,
      label: campaign.name,
      href: campaignHref(campaign.id),
    };
  },
};
