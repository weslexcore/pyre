// newsletter.create: a new newsletter draft, saved by the approver as the
// Newsletters page would save one. Approving never sends it: sending stays an
// admin's press of Send on the issue's page, once the content passes its
// checks there.

import { createIssue, saveDraft } from '@/lib/email/newsletter/admin';
import { ensureNewsletterCampaign } from '@/lib/email/newsletter/campaign';
import { newsletterProblems } from '@/lib/email/newsletter/content';
import { newsletterHref } from '../email-kinds';
import { PAYLOAD_PARSERS } from '../types';
import { assertCanApply } from './email-access';
import { withEventDetails } from './email-events';
import type { KindHandler } from './handler';

export const newsletterCreate: KindHandler<'newsletter.create'> = {
  parse: PAYLOAD_PARSERS['newsletter.create'],

  async validate(_db, payload) {
    // A draft may be unfinished; what would block a send shows on the card
    // (newsletterProblems) and on the issue's page, not here. A field that
    // isn't a merge field at all is a mistake to fix before saving.
    const unknown = newsletterProblems(payload.content).filter((p) =>
      p.includes('is not a merge field')
    );
    if (unknown.length > 0) return { ok: false, status: 422, error: unknown.join(' ') };
    const content = await withEventDetails(payload.content);
    if (!content.ok) return content;
    return { ok: true, payload: { ...payload, content: content.value }, target: null };
  },

  async apply(db, payload, context) {
    const actor = await assertCanApply('newsletter.create', context.actor);
    // A retry after a crash finds the draft the first attempt made.
    const { data: existing } = await db
      .from('newsletters')
      .select('id')
      .eq('suggestion_id', context.suggestion.id)
      .maybeSingle();
    let id = (existing as { id: string } | null)?.id ?? null;
    if (!id) {
      const created = await createIssue(db, actor);
      if (!created.ok) throw new Error(created.error);
      id = created.issue.id;
      const { error } = await db
        .from('newsletters')
        .update({ suggestion_id: context.suggestion.id })
        .eq('id', id);
      if (error) throw new Error(error.message);
    }
    const saved = await saveDraft(db, id, {
      campaign: payload.campaign,
      audience: { list: payload.list, segmentId: null },
      content: payload.content,
    });
    if (!saved.ok) throw new Error(saved.error);
    await ensureNewsletterCampaign(saved.issue, actor);
    return {
      resultType: 'newsletter',
      resultId: id,
      label: payload.content.subject || payload.campaign,
      href: newsletterHref(id),
    };
  },
};
