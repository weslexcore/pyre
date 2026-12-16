// newsletter.edit: new content for a draft, saved by the approver as the
// Newsletters page saves it — only while the issue is still a draft, and only
// on the version the edit was made against, so a newer save is never
// overwritten. Approving never sends it.

import { getIssue, saveDraft } from '@/lib/email/newsletter/admin';
import { newsletterProblems } from '@/lib/email/newsletter/content';
import { newsletterHref } from '../email-kinds';
import { PAYLOAD_PARSERS } from '../types';
import { assertCanApply } from './email-access';
import type { KindHandler } from './handler';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const newsletterEdit: KindHandler<'newsletter.edit'> = {
  parse: PAYLOAD_PARSERS['newsletter.edit'],

  async validate(db, payload) {
    const issue = await getIssue(db, payload.newsletterId);
    if (!issue) return { ok: false, status: 404, error: 'That newsletter no longer exists' };
    if (issue.status !== 'draft') {
      return {
        ok: false,
        status: 409,
        error: `That newsletter is ${issue.status === 'sending' ? 'already sending or scheduled' : issue.status}, so it can no longer change`,
      };
    }
    const base = payload.baseUpdatedAt || issue.updatedAt;
    if (base !== issue.updatedAt) {
      return {
        ok: false,
        status: 409,
        error:
          'Someone saved this newsletter since the edit was made. Read it again and make the edit against the new version.',
      };
    }
    const unknown = newsletterProblems(payload.content).filter((p) =>
      p.includes('is not a merge field')
    );
    if (unknown.length > 0) return { ok: false, status: 422, error: unknown.join(' ') };
    if (
      payload.campaign === issue.campaign &&
      payload.list === issue.list &&
      same(payload.content, issue.content)
    ) {
      return { ok: false, status: 422, error: 'The edit changes nothing' };
    }
    return {
      ok: true,
      payload: {
        ...payload,
        baseUpdatedAt: base,
        previousCampaign: issue.campaign,
        previousList: issue.list,
        previousContent: issue.content,
      },
      target: { type: 'newsletter', id: issue.id },
    };
  },

  async apply(db, payload, context) {
    await assertCanApply('newsletter.edit', context.actor);
    const issue = await getIssue(db, payload.newsletterId);
    if (!issue) throw new Error('That newsletter no longer exists');
    const result = {
      resultType: 'newsletter' as const,
      resultId: issue.id,
      label: payload.content.subject || payload.campaign,
      href: newsletterHref(issue.id),
    };
    // A retry after a crash finds the content the first attempt saved.
    if (
      issue.campaign === payload.campaign &&
      issue.list === payload.list &&
      same(issue.content, payload.content)
    ) {
      return result;
    }
    if (issue.updatedAt !== payload.baseUpdatedAt) {
      throw new Error('Someone saved this newsletter at the same time; read it again and retry');
    }
    const saved = await saveDraft(db, issue.id, {
      campaign: payload.campaign,
      list: payload.list,
      content: payload.content,
    });
    if (!saved.ok) throw new Error(saved.error);
    return result;
  },
};
