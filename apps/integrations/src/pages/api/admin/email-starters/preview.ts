// Render a template someone made, from its saved or unsaved content, the way a
// newsletter started from it would look. Side-effect free.

import { refreshEvents } from '@/lib/email/events/source';
import { blockContentSchema } from '@/lib/email/journeys/schema';
import { personalize, renderNewsletter } from '@/lib/email/newsletter/render';
import type { StarterPreviewResponse } from '@/lib/email/templates/api-types';
import { type APIRoute, gateMutation, json, readJsonBody } from '@/lib/http/route';

export const prerender = false;

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await gateMutation(cookies, request, '/admin/email-templates');
  if (gate instanceof Response) return gate;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  const content = blockContentSchema.safeParse(body.content);
  if (!content.success) {
    return json({ error: content.error.issues.map((issue) => issue.message).join('; ') }, 400);
  }
  try {
    const events = await refreshEvents(content.data);
    const template = await renderNewsletter(events.content, 'template', { allowProblems: true });
    const copy = personalize(template, { firstName: 'Julien', unsubscribeUrl: '#unsubscribe' });
    const response: StarterPreviewResponse = { subject: copy.subject, html: copy.html };
    return json(response);
  } catch (e) {
    return json({ error: `Render failed: ${e instanceof Error ? e.message : String(e)}` }, 400);
  }
};
