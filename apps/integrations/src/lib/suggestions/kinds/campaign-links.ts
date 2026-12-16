// Placement links an approved campaign suggestion generates, through the same
// builder as the campaign page (lib/campaigns/create-link). A placement that
// already has its link (from the page, or from a first approval that crashed
// half way) is kept as it is, so approving twice never doubles a link.
// Server-only.

import { getCampaignWithLinks } from '@pyre/webhook-core';
import { createCampaignLink } from '@/lib/campaigns/create-link';
import type { CampaignLinkRequest } from '../email-kinds';

/** The link request as the page's route body. */
export function linkBody(link: CampaignLinkRequest): Record<string, unknown> {
  return {
    placementKey: link.placementKey,
    variant: link.variant,
    sourceOverride: link.sourceOverride,
    label: link.label,
    ...(link.custom ? { custom: link.custom } : {}),
  };
}

/** Make each link; throws on the first that fails for a reason other than already existing. */
export async function addLinks(
  campaignId: string,
  links: readonly CampaignLinkRequest[],
  actor: string
): Promise<number> {
  let made = 0;
  for (const link of links) {
    if (link.custom) {
      // The custom placement has no duplicate check of its own: skip one
      // whose label is already on the campaign (a retried approval).
      const found = await getCampaignWithLinks(campaignId);
      if (
        found?.links.some((l) => l.placementKey === link.placementKey && l.label === link.label)
      ) {
        continue;
      }
    }
    const result = await createCampaignLink(campaignId, linkBody(link), actor);
    if (result.ok) made += 1;
    else if (result.status !== 409) {
      throw new Error(
        `Link for ${link.placementKey}${link.variant ? ` (${link.variant})` : ''}: ${result.error}`
      );
    }
  }
  return made;
}
