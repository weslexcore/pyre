// Newsletters (/admin/newsletters): GET lists every issue and the sections
// they are filed under; POST starts a new draft for this (or next) month,
// with its campaign in the Campaigns tool.

import type { APIRoute } from 'astro';
import { getEmailGate } from '@/lib/email/dev-mode';
import { createIssue, listIssues } from '@/lib/email/newsletter/admin';
import type { NewsletterListResponse } from '@/lib/email/newsletter/api-types';
import { NEWSLETTER_TEMPLATE } from '@/lib/email/newsletter/batch';
import { ensureNewsletterCampaign } from '@/lib/email/newsletter/campaign';
import { loadNewsletterSections } from '@/lib/email/newsletter/sections';
import { loadSegmentNames } from '@/lib/email/newsletter/segments';
import { beginMutation, beginRead, json, storeError } from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/newsletters';

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  try {
    const [issues, sections, segmentNames, gate] = await Promise.all([
      listIssues(ready.db),
      loadNewsletterSections(ready.db),
      loadSegmentNames(ready.db),
      getEmailGate(),
    ]);
    const body: NewsletterListResponse = {
      issues,
      sections,
      segmentNames,
      templateLive: gate.isLive(NEWSLETTER_TEMPLATE),
    };
    return json(body);
  } catch (e) {
    return storeError('Newsletters', e);
  }
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const result = await createIssue(ready.db, ready.email);
  if (!result.ok) return json({ error: result.error }, result.status);
  await ensureNewsletterCampaign(result.issue, ready.email);
  return json({ issue: result.issue }, 201);
};
