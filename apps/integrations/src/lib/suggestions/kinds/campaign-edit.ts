// campaign.edit: changes to a campaign (its name, kind, destination, dates,
// notes, goals, or archiving it) and new placement links on it, applied by
// the approver with the page's own checks. The slug never changes. Made
// against the campaign's updatedAt, so a newer save is never overwritten.

import { getCampaign, updateCampaign } from '@pyre/webhook-core';
import { LANDING_ORIGIN } from '@/lib/campaigns/server';
import { normalizeCampaignPatch, normalizeLinkRequest } from '@/lib/campaigns/validate';
import { campaignHref } from '../email-kinds';
import { PAYLOAD_PARSERS } from '../types';
import { addLinks, linkBody } from './campaign-links';
import { assertCanApply } from './email-access';
import type { KindHandler } from './handler';

export const campaignEdit: KindHandler<'campaign.edit'> = {
  parse: PAYLOAD_PARSERS['campaign.edit'],

  async validate(_db, payload) {
    const campaign = await getCampaign(payload.campaignId);
    if (!campaign) return { ok: false, status: 404, error: 'That campaign no longer exists' };
    const base = payload.baseUpdatedAt || campaign.updatedAt;
    if (base !== campaign.updatedAt) {
      return {
        ok: false,
        status: 409,
        error:
          'Someone saved this campaign since the edit was made. Read it again (get_campaigns) and make the edit against the new version.',
      };
    }
    const patch = normalizeCampaignPatch(
      payload.changes as unknown as Record<string, unknown>,
      LANDING_ORIGIN
    );
    if (!patch.ok) return { ok: false, status: 422, error: patch.error };
    // The dates as they would stand: moving one end past the other is wrong
    // even when the edit only names one of them.
    const startsAt = patch.value.startsAt ?? campaign.startsAt;
    const endsAt = patch.value.endsAt ?? campaign.endsAt;
    if (startsAt && endsAt && endsAt < startsAt) {
      return {
        ok: false,
        status: 422,
        error: `The campaign would end (${endsAt}) before it starts (${startsAt})`,
      };
    }
    for (const link of payload.addLinks) {
      const checked = normalizeLinkRequest(linkBody(link), LANDING_ORIGIN);
      if (!checked.ok) {
        return { ok: false, status: 422, error: `Link ${link.placementKey}: ${checked.error}` };
      }
    }
    return {
      ok: true,
      payload: {
        ...payload,
        baseUpdatedAt: base,
        previous: {
          slug: campaign.slug,
          status: campaign.status,
          name: campaign.name,
          type: campaign.type,
          destination: {
            kind: (campaign.destinationKind || 'home') as Exclude<
              typeof campaign.destinationKind,
              ''
            >,
            value: campaign.destinationValue,
          },
          startsAt: campaign.startsAt,
          endsAt: campaign.endsAt,
          notes: campaign.notes,
          goals: campaign.goals,
        },
      },
      target: { type: 'utm_campaign', id: campaign.id },
    };
  },

  async apply(_db, payload, context) {
    const actor = await assertCanApply('campaign.edit', context.actor);
    const campaign = await getCampaign(payload.campaignId);
    if (!campaign) throw new Error('That campaign no longer exists');
    const patch = normalizeCampaignPatch(
      payload.changes as unknown as Record<string, unknown>,
      LANDING_ORIGIN
    );
    if (!patch.ok) throw new Error(patch.error);

    // A retry after a crash: the first attempt already saved the fields (the
    // campaign moved on from the base), and only the links may be left.
    const fieldsSaved = campaign.updatedAt !== payload.baseUpdatedAt;
    if (!fieldsSaved && Object.keys(patch.value).length > 0) {
      const updated = await updateCampaign(campaign.id, patch.value);
      if (!updated) throw new Error('That campaign no longer exists');
    }
    await addLinks(campaign.id, payload.addLinks, actor);
    return {
      resultType: 'utm_campaign',
      resultId: campaign.id,
      label: patch.value.name ?? campaign.name,
      href: campaignHref(campaign.id),
    };
  },
};
