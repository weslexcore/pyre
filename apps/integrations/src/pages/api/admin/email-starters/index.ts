// Templates people made (lib/email/templates/starters). GET lists them, for
// the newsletter and journey editors to start an email from; POST makes a
// new one: blank, to be written in its editor, or with a { name, content,
// description } it already has (Pyre Agent's).

import type { StarterListResponse } from '@/lib/email/templates/api-types';
import { describeTemplate, readDescription } from '@/lib/email/templates/list';
import { createStarter, deleteStarter, listStarters } from '@/lib/email/templates/starters';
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
  const { db, body } = ready;
  const wanted = readDescription(body.description ?? '');
  if (!wanted.ok) return json({ error: wanted.error }, 400);
  try {
    const result = await createStarter(db, body, ready.email);
    if (!result.ok) return json({ error: result.error }, result.status);
    if (wanted.description) {
      const described = await describeTemplate(db, result.starter.id, wanted.description);
      if (!described.ok) {
        // All or nothing, so trying again doesn't make a second one.
        await deleteStarter(db, result.starter.id);
        return json({ error: described.error }, described.status);
      }
    }
    return json({ starter: result.starter }, 201);
  } catch (e) {
    return storeError('EmailStarters', e);
  }
};
