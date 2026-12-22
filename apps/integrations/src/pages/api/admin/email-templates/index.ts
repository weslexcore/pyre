// Everything /admin/email-templates lists: the emails the app sends, the
// templates people made, their sections, and who gets emails that aren't live.
// Switching one live, and the whitelist, is /api/admin/email-gate.

import { CONFIRMATION_SESSION_TYPES } from '@/lib/email/confirmation-content';
import { getEmailGate } from '@/lib/email/dev-mode';
import { loadSections, TEMPLATE_SHELF } from '@/lib/email/sections';
import type { TemplateListResponse } from '@/lib/email/templates/api-types';
import { listTemplates, loadPlaces } from '@/lib/email/templates/list';
import { listStarters } from '@/lib/email/templates/starters';
import { type APIRoute, beginRead, json, sessionEmail, storeError } from '@/lib/http/route';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, TEMPLATE_SHELF.page);
  if (ready instanceof Response) return ready;
  try {
    const [gate, sections, starters, places] = await Promise.all([
      getEmailGate(),
      loadSections(ready.db, TEMPLATE_SHELF),
      listStarters(ready.db),
      loadPlaces(ready.db),
    ]);
    const body: TemplateListResponse = {
      templates: listTemplates(ready.gate.access, gate, starters, places),
      sections,
      whitelist: gate.whitelist,
      gateAvailable: gate.dbAvailable,
      sessionTypes: CONFIRMATION_SESSION_TYPES,
      viewerEmail: sessionEmail(ready.gate),
    };
    return json(body);
  } catch (e) {
    return storeError('EmailTemplates', e);
  }
};
