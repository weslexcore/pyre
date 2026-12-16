// Generate a link for a placement (lib/campaigns/create-link, the only place
// links are built): the client sends which placement (and, optionally, a
// variant, a partner name, custom utm values, or a different destination).

import type { APIRoute } from 'astro';
import { assertSameOrigin, requirePage } from '@/lib/auth/admin';
import { createCampaignLink } from '@/lib/campaigns/create-link';
import { json } from '@/lib/http/route';

export const POST: APIRoute = async ({ cookies, params, request }) => {
  const gate = await requirePage(cookies, '/admin/campaigns');
  if (gate instanceof Response) return gate;
  const csrf = assertSameOrigin(request);
  if (csrf) return csrf;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const result = await createCampaignLink(params.id ?? '', body, gate.user.email ?? '');
  if (result.ok) return json({ link: result.link }, 201);
  return json(
    { error: result.error, ...(result.existing ? { existing: result.existing } : {}) },
    result.status
  );
};
