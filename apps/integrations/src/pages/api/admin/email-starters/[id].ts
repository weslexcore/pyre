// One template someone made: GET it, PATCH its name and email (against the
// version it was opened at), DELETE it. Emails started from it are copies.

import type { StarterDetailResponse } from '@/lib/email/templates/api-types';
import { loadDescription } from '@/lib/email/templates/list';
import { deleteStarter, getStarter, saveStarter } from '@/lib/email/templates/starters';
import {
  type APIRoute,
  beginDelete,
  beginMutation,
  beginRead,
  isUuid,
  json,
  storeError,
} from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/email-templates';

export const GET: APIRoute = async ({ cookies, params }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  if (!isUuid(params.id)) return json({ error: 'Not found' }, 404);
  try {
    const [starter, description] = await Promise.all([
      getStarter(ready.db, params.id),
      loadDescription(ready.db, params.id),
    ]);
    if (!starter) return json({ error: 'This template no longer exists.' }, 404);
    const body: StarterDetailResponse = { starter, description };
    return json(body);
  } catch (e) {
    return storeError('EmailStarters', e);
  }
};

export const PATCH: APIRoute = async ({ cookies, params, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  if (!isUuid(params.id)) return json({ error: 'Not found' }, 404);
  const result = await saveStarter(ready.db, params.id, ready.body, ready.email);
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ starter: result.starter });
};

export const DELETE: APIRoute = async ({ cookies, params, request }) => {
  const ready = await beginDelete(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  if (!isUuid(params.id)) return json({ error: 'Not found' }, 404);
  try {
    const deleted = await deleteStarter(ready.db, params.id);
    return deleted ? json({ ok: true }) : json({ error: 'This template no longer exists.' }, 404);
  } catch (e) {
    return storeError('EmailStarters', e);
  }
};
