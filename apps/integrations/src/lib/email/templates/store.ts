import { createWebhookLogger } from '@pyre/webhook-core';
import { cachedQuery } from '@/lib/cached-query';
import { type EmailTemplateRevisionRow, type EmailTemplateRow, getDb } from '@/lib/db';
import type { EditableTemplateKey } from './catalog';
import { parseTemplateDoc, type TemplateDoc } from './schema';

const log = createWebhookLogger('EmailTemplates');

// The email_templates table: the words of the coded emails, what
// sendTemplate() renders and /admin/email-templates edits. Sends read through
// a ~30s in-process cache (as loadJourneys does); a save invalidates it. A row
// that is missing or no longer parses is reported as null, and the send falls
// back to the template's code component, so transactional email never stops.

export interface TemplateRecord {
  key: string;
  doc: TemplateDoc;
  revision: number;
  updatedAt: string;
  updatedBy: string | null;
}

/** A row's words, checked against its template's fields and slots. */
export function toTemplateRecord(row: EmailTemplateRow): {
  record: TemplateRecord | null;
  error: string | null;
} {
  const parsed = parseTemplateDoc(row.key as EditableTemplateKey, {
    subject: row.subject,
    preheader: row.preheader,
    content: row.content,
  });
  if (!parsed.ok) return { record: null, error: parsed.issues.join('; ') };
  return {
    record: {
      key: row.key,
      doc: parsed.doc,
      revision: row.revision,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by,
    },
    error: null,
  };
}

const templatesCache = cachedQuery(async (): Promise<Map<string, EmailTemplateRow> | null> => {
  const db = getDb();
  if (!db) return null;
  const { data, error } = await db.from('email_templates').select('*');
  if (error) {
    log.error(`Email templates fetch failed: ${error.message}`);
    return null;
  }
  return new Map((data as EmailTemplateRow[]).map((row) => [row.key, row]));
});

export function invalidateTemplatesCache(): void {
  templatesCache.invalidate();
}

/**
 * The words a send renders, or null for the code fallback: no storage, no
 * row, or a row that doesn't parse (logged — fix it on the page).
 */
export async function loadTemplateDoc(key: EditableTemplateKey): Promise<TemplateRecord | null> {
  const rows = await templatesCache.get();
  const row = rows?.get(key);
  if (!row) return null;
  const { record, error } = toTemplateRecord(row);
  if (!record)
    log.error(`Email template ${key} does not parse — sending the code version: ${error}`);
  return record;
}

export async function getTemplateRow(key: string): Promise<EmailTemplateRow | null> {
  const db = getDb();
  if (!db) return null;
  const { data, error } = await db.from('email_templates').select('*').eq('key', key).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as EmailTemplateRow | null) ?? null;
}

export async function listTemplateRows(): Promise<EmailTemplateRow[]> {
  const db = getDb();
  if (!db) return [];
  const { data, error } = await db.from('email_templates').select('*');
  if (error) throw new Error(error.message);
  return data as EmailTemplateRow[];
}

export async function listTemplateRevisions(key: string): Promise<EmailTemplateRevisionRow[]> {
  const db = getDb();
  if (!db) return [];
  const { data, error } = await db
    .from('email_template_revisions')
    .select('*')
    .eq('template_key', key)
    .order('revision', { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return data as EmailTemplateRevisionRow[];
}

export type TemplateSaveResult =
  | { ok: true; row: EmailTemplateRow }
  | { ok: false; status: number; error: string; issues?: string[] };

const CONFLICT = 'Someone else saved this email since you opened it. Reload to see their changes.';

/**
 * Save new words for a template. Compare-and-swap on `revision`, as journeys
 * do: a save made on a stale copy fails with 409 instead of overwriting. With
 * no row yet (never seeded, or removed by hand) `baseRevision` 0 creates it.
 * Who may save is the caller's check (canEditTemplate).
 */
export async function saveTemplate(
  key: EditableTemplateKey,
  input: { doc: unknown; baseRevision: number; note?: string },
  actor: string | null
): Promise<TemplateSaveResult> {
  const db = getDb();
  if (!db) return { ok: false, status: 503, error: 'Storage unavailable' };

  const parsed = parseTemplateDoc(key, input.doc);
  if (!parsed.ok) {
    return { ok: false, status: 400, error: 'The email is not valid', issues: parsed.issues };
  }
  const { subject, preheader, content } = parsed.doc;

  const current = await getTemplateRow(key);
  const currentRevision = current?.revision ?? 0;
  if (currentRevision !== input.baseRevision) return { ok: false, status: 409, error: CONFLICT };

  const nextRevision = currentRevision + 1;
  const write = current
    ? db
        .from('email_templates')
        .update({ subject, preheader, content, revision: nextRevision, updated_by: actor })
        .eq('key', key)
        .eq('revision', currentRevision)
        .select('*')
        .maybeSingle()
    : db
        .from('email_templates')
        .insert({ key, subject, preheader, content, revision: nextRevision, updated_by: actor })
        .select('*')
        .maybeSingle();
  const { data, error } = await write;
  if (error) {
    if (error.code === '23505') return { ok: false, status: 409, error: CONFLICT };
    return { ok: false, status: 503, error: error.message };
  }
  if (!data) return { ok: false, status: 409, error: CONFLICT };

  const row = data as EmailTemplateRow;
  const { error: revisionError } = await db.from('email_template_revisions').insert({
    template_key: key,
    revision: nextRevision,
    subject,
    preheader,
    content,
    edited_by: actor,
    note: input.note?.trim().slice(0, 500) || null,
  });
  if (revisionError)
    log.error(`Revision ${nextRevision} of ${key} not recorded: ${revisionError.message}`);
  invalidateTemplatesCache();
  return { ok: true, row };
}
