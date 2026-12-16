// Renders a registered email template to HTML for the admin template browser
// (/admin/email-templates). Admin-gated and side-effect free: it composes the
// email exactly as sendTemplate() does — the saved words from email_templates
// where the template has them, else its code component — but never touches
// Resend or the send log.

import { render } from '@react-email/components';
import type { APIRoute } from 'astro';
import { EMAIL_TEMPLATES } from '@/emails/registry';
import type { EmailPropsByTemplate, EmailTemplateKey } from '@/emails/types';
import { composeEmail } from '@/lib/email/templates/render';
import { gateMutation, json, readJsonBody } from '@/lib/http/route';

function isTemplateKey(value: unknown): value is EmailTemplateKey {
  return typeof value === 'string' && value in EMAIL_TEMPLATES;
}

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await gateMutation(cookies, request, '/admin/email-templates');
  if (gate instanceof Response) return gate;

  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  const { template, props } = body as { template?: unknown; props?: unknown };

  if (!isTemplateKey(template)) {
    return json({ error: `Unknown template: ${String(template)}` }, 400);
  }
  if (typeof props !== 'object' || props === null || Array.isArray(props)) {
    return json({ error: 'props must be a JSON object' }, 400);
  }

  // The admin editor sends free-form JSON, so the per-template prop typing is
  // erased here; the render try/catch below is the shape check (a bad prop
  // surfaces as a 400 with the render error message). Props the saved words
  // can't be filled from fall back to the code version, as a send would;
  // `source` says which it was.
  try {
    const composed = await composeEmail(template, props as EmailPropsByTemplate[typeof template]);
    const html = composed.html ?? (await render(composed.react));
    return json({
      html,
      subject: composed.subject,
      source: composed.source,
      revision: composed.revision ?? null,
    });
  } catch (error) {
    return json(
      {
        error: `Render failed: ${error instanceof Error ? error.message : String(error)}`,
      },
      400
    );
  }
};
