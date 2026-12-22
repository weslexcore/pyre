// Everything /admin/email-templates lists: the emails the app sends, the
// templates people made, their sections, and who gets emails that aren't live.
// Switching one live, and the whitelist, is /api/admin/email-gate.
//
//   PATCH { id, description } → { description }   what a template is for, on its
//                                card: anyone with the page, as with its section.
//                                Blank goes back to what it ships with.

import { CONFIRMATION_SESSION_TYPES } from '@/lib/email/confirmation-content';
import { getEmailGate } from '@/lib/email/dev-mode';
import { loadSections, TEMPLATE_SHELF } from '@/lib/email/sections';
import type { TemplateListResponse } from '@/lib/email/templates/api-types';
import {
  describeTemplate,
  isBuiltInKey,
  listTemplates,
  loadPlaces,
} from '@/lib/email/templates/list';
import { listStarters } from '@/lib/email/templates/starters';
import {
  type APIRoute,
  beginMutation,
  beginRead,
  isUuidParam,
  json,
  sessionEmail,
  storeError,
} from '@/lib/http/route';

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

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, TEMPLATE_SHELF.page);
  if (ready instanceof Response) return ready;
  const { id, description } = ready.body;
  if (!isBuiltInKey(id) && !isUuidParam(id)) return json({ error: 'No such template' }, 404);
  try {
    const result = await describeTemplate(ready.db, id, description);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json({ description: result.description });
  } catch (e) {
    return storeError('EmailTemplates', e);
  }
};
