// Render a coded email's words as they would send, with the template's sample
// props (the ones `yarn email` uses). Takes the words from the request so
// unsaved edits preview immediately; problems that would stop a save come
// back alongside. Side-effect free.

import { render } from '@react-email/components';
import type { APIRoute } from 'astro';
import { EMAIL_PREVIEW_PROPS } from '@/emails/preview-props';
import type { TemplatePreviewResponse } from '@/lib/email/templates/api-types';
import { isEditableTemplateKey } from '@/lib/email/templates/catalog';
import { buildTemplateEmail } from '@/lib/email/templates/render';
import { parseTemplateDoc, templateDocSchema } from '@/lib/email/templates/schema';
import { gateMutation, json, readJsonBody } from '@/lib/http/route';

export const prerender = false;

export const POST: APIRoute = async ({ cookies, params, request }) => {
  const gate = await gateMutation(cookies, request, '/admin/email-templates');
  if (gate instanceof Response) return gate;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  const key = params.key ?? '';
  if (!isEditableTemplateKey(key)) return json({ error: 'No such email template' }, 404);

  // The bare shape first: without it there is nothing to draw.
  const shape = templateDocSchema.safeParse(body.doc);
  if (!shape.success) {
    return json({ error: shape.error.issues.map((i) => i.message).join('; ') }, 400);
  }
  const checked = parseTemplateDoc(key, body.doc);
  try {
    const built = buildTemplateEmail(key, EMAIL_PREVIEW_PROPS[key] as never, shape.data);
    const response: TemplatePreviewResponse = {
      subject: built.subject,
      html: await render(built.element),
      issues: checked.ok ? [] : checked.issues,
    };
    return json(response);
  } catch (e) {
    return json({ error: `Render failed: ${e instanceof Error ? e.message : String(e)}` }, 400);
  }
};
