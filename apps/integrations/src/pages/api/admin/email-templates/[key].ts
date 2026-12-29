// One coded email's words (lib/email/templates): GET returns them with
// their revision history and what the sample fills them with; PUT saves new
// words, compare-and-swap on `baseRevision` as a journey save is. Staff
// emails are saved by admins only (catalog canEditTemplate).

import type { APIRoute } from 'astro';
import { EMAIL_PREVIEW_PROPS } from '@/emails/preview-props';
import { EMAIL_TEMPLATES } from '@/emails/registry';
import { getEmailGate } from '@/lib/email/dev-mode';
import type { TemplateDetailResponse } from '@/lib/email/templates/api-types';
import { canEditTemplate, isEditableTemplateKey } from '@/lib/email/templates/catalog';
import { loadDescription } from '@/lib/email/templates/list';
import {
  getTemplateRow,
  listTemplateRevisions,
  saveTemplate,
  toTemplateRecord,
} from '@/lib/email/templates/store';
import { beginMutation, beginRead, json, sessionEmail, storeError } from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/email-templates';

export const GET: APIRoute = async ({ cookies, params }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  const key = params.key ?? '';
  if (!isEditableTemplateKey(key)) return json({ error: 'No such email template' }, 404);
  try {
    const [row, revisions, gate, description] = await Promise.all([
      getTemplateRow(key),
      listTemplateRevisions(key),
      getEmailGate(),
      loadDescription(ready.db, key),
    ]);
    const parsed = row ? toTemplateRecord(row) : { record: null, error: null };
    const editable = EMAIL_TEMPLATES[key].editable as unknown as {
      values: (p: unknown) => Record<string, string>;
    };
    const body: TemplateDetailResponse = {
      key,
      description,
      doc: parsed.record?.doc ?? null,
      docError: parsed.error,
      revision: row?.revision ?? 0,
      updatedAt: row?.updated_at ?? null,
      updatedBy: row?.updated_by ?? null,
      revisions: revisions.map((r) => ({
        revision: r.revision,
        doc: { subject: r.subject, preheader: r.preheader, content: r.content },
        editedBy: r.edited_by,
        note: r.note,
        createdAt: r.created_at,
      })),
      canEdit: canEditTemplate(ready.gate.access, key),
      sampleValues: editable.values(EMAIL_PREVIEW_PROPS[key]),
      live: gate.isLive(key),
      viewerEmail: sessionEmail(ready.gate),
    };
    return json(body);
  } catch (e) {
    return storeError('EmailTemplates', e);
  }
};

export const PUT: APIRoute = async ({ cookies, params, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const key = params.key ?? '';
  if (!isEditableTemplateKey(key)) return json({ error: 'No such email template' }, 404);
  if (!canEditTemplate(ready.gate.access, key)) {
    return json({ error: 'Staff emails are edited by admins only' }, 403);
  }
  const { doc, baseRevision, note } = ready.body as {
    doc?: unknown;
    baseRevision?: unknown;
    note?: unknown;
  };
  if (typeof baseRevision !== 'number') return json({ error: 'baseRevision is required' }, 400);

  const result = await saveTemplate(
    key,
    { doc, baseRevision, note: typeof note === 'string' ? note : undefined },
    ready.email
  );
  if (!result.ok) return json({ error: result.error, issues: result.issues }, result.status);
  return json({ revision: result.row.revision, updatedAt: result.row.updated_at });
};
