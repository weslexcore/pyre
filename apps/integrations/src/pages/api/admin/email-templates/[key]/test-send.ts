// Send a coded email's words (unsaved edits included), filled with the
// template's sample props, to one address. Like /api/admin/email-test-send:
// it bypasses sendTemplate() and the delivery gate, logs nothing, and marks
// the subject [TEST]; the Resend dashboard (kind=test) is the record.

import { render } from '@react-email/components';
import type { APIRoute } from 'astro';
import { EMAIL_PREVIEW_PROPS } from '@/emails/preview-props';
import { getResend } from '@/lib/email/resend';
import { isEditableTemplateKey } from '@/lib/email/templates/catalog';
import { buildTemplateEmail } from '@/lib/email/templates/render';
import { parseTemplateDoc } from '@/lib/email/templates/schema';
import { gateMutation, json, readJsonBody } from '@/lib/http/route';

export const prerender = false;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const POST: APIRoute = async ({ cookies, params, request }) => {
  const gate = await gateMutation(cookies, request, '/admin/email-templates');
  if (gate instanceof Response) return gate;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  const key = params.key ?? '';
  if (!isEditableTemplateKey(key)) return json({ error: 'No such email template' }, 404);

  const to = typeof body.to === 'string' ? body.to.trim() : '';
  if (!EMAIL_RE.test(to)) return json({ error: 'to must be a valid email address' }, 400);
  const parsed = parseTemplateDoc(key, body.doc);
  if (!parsed.ok) return json({ error: 'The email is not valid', issues: parsed.issues }, 400);

  const resend = getResend();
  if (!resend) return json({ error: 'Resend not configured (RESEND_API_KEY unset)' }, 503);

  let html: string;
  let text: string;
  let subject: string;
  try {
    const built = buildTemplateEmail(key, EMAIL_PREVIEW_PROPS[key] as never, parsed.doc);
    [html, text] = await Promise.all([
      render(built.element),
      render(built.element, { plainText: true }),
    ]);
    subject = `[TEST] ${built.subject}`;
  } catch (e) {
    return json({ error: `Render failed: ${e instanceof Error ? e.message : String(e)}` }, 400);
  }

  const from = import.meta.env.RESEND_FROM ?? 'Pyre <hello@pyresauna.com>';
  const { data, error } = await resend.emails.send({
    from,
    to,
    subject,
    html,
    text,
    tags: [
      { name: 'template', value: key },
      { name: 'kind', value: 'test' },
      { name: 'campaign', value: 'admin-test' },
    ],
  });
  if (error) return json({ error: `Resend error: ${error.message ?? String(error)}` }, 502);
  return json({ id: data?.id ?? null, to, subject });
};
