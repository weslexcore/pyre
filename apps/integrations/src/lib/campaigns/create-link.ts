// Generating a placement link on a campaign: the server composes
// utm_source/medium/content from the placement catalog and utm_campaign from
// the campaign slug, mints a /s/<code> short link, and stores both together.
// This is the only place links are built: the detail page's route
// (api/admin/campaigns/[id]/links) and an approved Pyre Agent campaign
// suggestion (lib/suggestions/kinds/campaign-*) both call it. Server-only.

import {
  createShortLink,
  deleteShortLinks,
  getCampaignWithLinks,
  ShortLinkError,
  saveLink,
  type UtmLink,
} from '@pyre/webhook-core';
import { buildPlacementLink } from './links';
import { LANDING_ORIGIN, shortUrlFor } from './server';
import { slugifyPart } from './slug';
import type { LinkRow } from './types';
import { normalizeLinkRequest } from './validate';

export type CreateLinkResult =
  | { ok: true; link: LinkRow }
  | { ok: false; status: number; error: string; existing?: { id: string } };

/**
 * One link for a placement (+ variant, + partner for partner share) on a
 * campaign. A placement already linked is a 409 naming the existing link;
 * the custom placement is exempt, its values being free-form.
 */
export async function createCampaignLink(
  campaignId: string,
  body: Record<string, unknown>,
  actor: string
): Promise<CreateLinkResult> {
  const req = normalizeLinkRequest(body, LANDING_ORIGIN);
  if (!req.ok) return { ok: false, status: 400, error: req.error };
  const { placement, sourceOverride, custom, label } = req.value;
  // Stored slugified so two spellings of the same variant cannot both exist.
  const variant = slugifyPart(req.value.variant);

  try {
    const found = await getCampaignWithLinks(campaignId);
    if (!found) return { ok: false, status: 404, error: 'not_found' };
    const { campaign, links } = found;

    const destinationUrl = req.value.destination?.url ?? campaign.destinationUrl;
    if (!destinationUrl) {
      return {
        ok: false,
        status: 400,
        error: 'Set where this campaign points before generating links',
      };
    }

    const built = buildPlacementLink({
      destinationUrl,
      slug: campaign.slug,
      placement,
      variant,
      sourceOverride,
      custom: custom ?? undefined,
    });

    const existing = placement.custom
      ? undefined
      : links.find(
          (l) =>
            l.placementKey === placement.key &&
            l.variant === variant &&
            (!placement.askSource || l.source === built.source)
        );
    if (existing) {
      return {
        ok: false,
        status: 409,
        error: 'duplicate_placement',
        existing: { id: existing.id },
      };
    }

    const short = await createShortLink({
      url: built.url,
      label: label || `${campaign.name} / ${placement.label}${variant ? ` (${variant})` : ''}`,
      createdBy: actor,
    });

    const link: UtmLink | null = await saveLink({
      campaignId: campaign.id,
      label,
      url: built.url,
      destination: req.value.destination
        ? `${req.value.destination.kind}:${req.value.destination.value}`
        : `${campaign.destinationKind}:${campaign.destinationValue}`,
      source: built.source,
      medium: built.medium,
      campaign: campaign.slug,
      term: built.term,
      content: built.content,
      placementKey: placement.key,
      variant,
      shortCode: short.code,
      qrStyle: '',
      createdBy: actor,
    });
    if (!link) {
      // The campaign vanished between the read and the write; do not leave a
      // short link pointing at a campaign nobody can see.
      await deleteShortLinks([short.code]);
      return { ok: false, status: 404, error: 'not_found' };
    }
    return { ok: true, link: { ...link, shortUrl: shortUrlFor(short.code), clicks: 0 } };
  } catch (err) {
    if (err instanceof ShortLinkError) {
      return {
        ok: false,
        status: err.code === 'storage_unavailable' ? 503 : 400,
        error: err.code,
      };
    }
    return { ok: false, status: 500, error: err instanceof Error ? err.message : 'Unknown error' };
  }
}
