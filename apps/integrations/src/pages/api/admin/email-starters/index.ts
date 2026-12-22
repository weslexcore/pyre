// Templates people made (lib/email/templates/starters). GET lists them, for
// the newsletter and journey editors to start an email from; POST makes a
// new one, to be written in its editor.

import type { StarterListResponse } from '@/lib/email/templates/api-types';
import { createStarter, listStarters } from '@/lib/email/templates/starters';
import { type APIRoute, beginMutation, beginRead, json, storeError } from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/email-templates';

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, [PAGE, '/admin/newsletters', '/admin/journeys']);
  if (ready instanceof Response) return ready;
  try {
    const body: StarterListResponse = { starters: await listStarters(ready.db) };
    return json(body);
  } catch (e) {
    return storeError('EmailStarters', e);
  }
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const result = await createStarter(ready.db, ready.email);
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ starter: result.starter }, 201);
};
