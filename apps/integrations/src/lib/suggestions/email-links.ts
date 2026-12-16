// Names and links for what the customer-email suggestions act on and make:
// journeys (by id, from the journeys table), newsletter issues (by id) and
// campaigns (by id, from the Campaigns tool's store) and the coded email
// templates (by key, named in lib/email/templates/catalog). Read once per batch of
// rows for the review UI, like the rest of ./store's resolveLinks.
// Server-only.

import { getCampaign } from '@pyre/webhook-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AgentSuggestionRow } from '@/lib/db';
import { isEditableTemplateKey, TEMPLATE_CATALOG } from '@/lib/email/templates/catalog';
import { campaignHref, journeyHref, newsletterHref, templateHref } from './email-kinds';
import type { SuggestionResultLink } from './types';

type Kind = 'journey' | 'newsletter' | 'utm_campaign' | 'email_template';
type Row = Pick<AgentSuggestionRow, 'target_type' | 'target_id' | 'result_type' | 'result_id'>;

function idsOf(rows: readonly Row[], type: Kind): string[] {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.target_type === type && row.target_id) ids.add(row.target_id);
    if (row.result_type === type && row.result_id) ids.add(row.result_id);
  }
  return [...ids];
}

export async function resolveEmailLinks(db: SupabaseClient, rows: readonly Row[]) {
  const journeyIds = idsOf(rows, 'journey');
  const newsletterIds = idsOf(rows, 'newsletter');
  const campaignIds = idsOf(rows, 'utm_campaign');

  const [journeys, newsletters, campaigns] = await Promise.all([
    journeyIds.length > 0
      ? db.from('journeys').select('id, name').in('id', journeyIds)
      : Promise.resolve({ data: [] }),
    newsletterIds.length > 0
      ? db.from('newsletters').select('id, campaign, content, status').in('id', newsletterIds)
      : Promise.resolve({ data: [] }),
    Promise.all(campaignIds.map((id) => getCampaign(id).catch(() => null))),
  ]);

  const labels = new Map<string, SuggestionResultLink>();
  for (const j of (journeys.data ?? []) as { id: string; name: string }[]) {
    labels.set(`journey:${j.id}`, { label: j.name, href: journeyHref(j.id) });
  }
  for (const n of (newsletters.data ?? []) as {
    id: string;
    campaign: string;
    content: { subject?: unknown } | null;
    status: string;
  }[]) {
    const subject = typeof n.content?.subject === 'string' ? n.content.subject : '';
    labels.set(`newsletter:${n.id}`, {
      label: `${subject || n.campaign}${n.status === 'draft' ? ' (draft)' : ''}`,
      href: newsletterHref(n.id),
    });
  }
  for (const c of campaigns) {
    if (c) labels.set(`utm_campaign:${c.id}`, { label: c.name, href: campaignHref(c.id) });
  }
  // Templates are named in code (the catalog), not a table.
  for (const key of idsOf(rows, 'email_template')) {
    if (isEditableTemplateKey(key)) {
      labels.set(`email_template:${key}`, {
        label: TEMPLATE_CATALOG[key].label,
        href: templateHref(key),
      });
    }
  }

  const GONE: Record<Kind, string> = {
    journey: 'Journey (deleted)',
    newsletter: 'Newsletter (deleted)',
    utm_campaign: 'Campaign (deleted)',
    email_template: 'Email template (removed)',
  };
  const link = (type: string | null, id: string | null): SuggestionResultLink | null => {
    if (
      type !== 'journey' &&
      type !== 'newsletter' &&
      type !== 'utm_campaign' &&
      type !== 'email_template'
    ) {
      return null;
    }
    return (id && labels.get(`${type}:${id}`)) || { label: GONE[type], href: null };
  };

  return {
    target: (row: Row) => link(row.target_type, row.target_id),
    result: (row: Row & { status?: string }) => link(row.result_type, row.result_id),
  };
}
