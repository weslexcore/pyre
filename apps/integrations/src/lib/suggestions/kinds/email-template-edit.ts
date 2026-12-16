// email_template.edit: new words for one of the coded emails, saved by the
// approver the way /admin/email-templates saves them: against the revision
// the edit was made on, so a newer save is never overwritten, with the same
// checks (the template's fields, its required slots). Staff emails are
// applied by admins only, as they are edited. Sends pick the new words up
// within the template cache's 30 seconds; the live/whitelist gate is
// untouched.

import { getAccess } from '@/lib/auth/access';
import { canEditTemplate, TEMPLATE_CATALOG, templateHref } from '@/lib/email/templates/catalog';
import { parseTemplateDoc } from '@/lib/email/templates/schema';
import { getTemplateRow, saveTemplate, toTemplateRecord } from '@/lib/email/templates/store';
import { PAYLOAD_PARSERS } from '../types';
import { assertCanApply } from './email-access';
import type { KindHandler } from './handler';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const emailTemplateEdit: KindHandler<'email_template.edit'> = {
  parse: PAYLOAD_PARSERS['email_template.edit'],

  async validate(_db, payload) {
    const row = await getTemplateRow(payload.key);
    if (!row) {
      return {
        ok: false,
        status: 404,
        error: 'That email has no saved words yet; it still sends from code',
      };
    }
    if (row.revision !== payload.baseRevision) {
      return {
        ok: false,
        status: 409,
        error: `Someone saved this email since the edit was made (it is now at revision ${row.revision}, the edit was made on ${payload.baseRevision}). Read it again and make the edit against the new version.`,
      };
    }
    const checked = parseTemplateDoc(payload.key, payload.doc);
    if (!checked.ok) return { ok: false, status: 422, error: checked.issues.join('; ') };
    const current = toTemplateRecord(row).record?.doc ?? null;
    if (current && same(checked.doc, current)) {
      return { ok: false, status: 422, error: 'The edit changes nothing' };
    }
    return {
      ok: true,
      payload: { ...payload, doc: checked.doc, previousDoc: current },
      target: { type: 'email_template', id: payload.key },
    };
  },

  async apply(_db, payload, context) {
    const actor = await assertCanApply('email_template.edit', context.actor);
    const access = await getAccess(actor);
    if (!access || !canEditTemplate(access, payload.key)) {
      throw new Error('Staff emails are changed by admins only; ask an admin to approve this');
    }
    const result = {
      resultType: 'email_template' as const,
      resultId: payload.key,
      label: TEMPLATE_CATALOG[payload.key].label,
      href: templateHref(payload.key),
    };
    const row = await getTemplateRow(payload.key);
    // A retry after a crash finds the words the first attempt saved.
    if (row && row.revision > payload.baseRevision) {
      const saved = toTemplateRecord(row).record?.doc;
      if (saved && same(saved, payload.doc)) return result;
    }
    const saved = await saveTemplate(
      payload.key,
      {
        doc: payload.doc,
        baseRevision: payload.baseRevision,
        note: `Pyre Agent suggestion${payload.note ? `: ${payload.note}` : ''}`.slice(0, 300),
      },
      actor
    );
    if (!saved.ok) {
      throw new Error(
        saved.issues?.length ? `${saved.error}: ${saved.issues.join('; ')}` : saved.error
      );
    }
    return result;
  },
};
