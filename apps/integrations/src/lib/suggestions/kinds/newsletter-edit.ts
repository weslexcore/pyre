// newsletter.edit: new content for a draft, saved by the approver as the
// Newsletters page saves it — only while the issue is still a draft, and only
// on the version the edit was made against, so a newer save is never
// overwritten. Approving never sends it.

import { getIssue, saveDraft } from '@/lib/email/newsletter/admin';
import type { NewsletterAudience, NewsletterDto } from '@/lib/email/newsletter/api-types';
import { ensureNewsletterCampaign } from '@/lib/email/newsletter/campaign';
import { newsletterProblems } from '@/lib/email/newsletter/content';
import { type NewsletterEditPayload, newsletterHref } from '../email-kinds';
import { PAYLOAD_PARSERS } from '../types';
import { assertCanApply } from './email-access';
import { withEventDetails } from './email-events';
import type { KindHandler } from './handler';

/**
 * The list the edit leaves the draft on. A segment is only ever chosen on the
 * draft's own page: an edit that names a list for a draft going to a segment
 * must not send it to everyone.
 */
function listAfter(issue: NewsletterDto, payload: NewsletterEditPayload): NewsletterAudience {
  return issue.list === 'segment' || payload.list === 'segment' ? issue.list : payload.list;
}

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
    const list = listAfter(issue, payload);
    if (
      payload.campaign === issue.campaign &&
      list === issue.list &&
      same(payload.content, issue.content)
    ) {
      return { ok: false, status: 422, error: 'The edit changes nothing' };
    }
    const content = await withEventDetails(payload.content);
    if (!content.ok) return content;
    return {
      ok: true,
      payload: {
        ...payload,
        content: content.value,
        list,
        baseUpdatedAt: base,
        previousCampaign: issue.campaign,
        previousList: issue.list,
        previousContent: issue.content,
      },
      target: { type: 'newsletter', id: issue.id },
    };
  },

  async apply(db, payload, context) {
    const actor = await assertCanApply('newsletter.edit', context.actor);
    const issue = await getIssue(db, payload.newsletterId);
    if (!issue) throw new Error('That newsletter no longer exists');
    const result = {
      resultType: 'newsletter' as const,
      resultId: issue.id,
      label: payload.content.subject || payload.campaign,
      href: newsletterHref(issue.id),
    };
    const list = listAfter(issue, payload);
    // A retry after a crash finds the content the first attempt saved.
    if (
      issue.campaign === payload.campaign &&
      issue.list === list &&
      same(issue.content, payload.content)
    ) {
      return result;
    }
    if (issue.updatedAt !== payload.baseUpdatedAt) {
      throw new Error('Someone saved this newsletter at the same time; read it again and retry');
    }
    const saved = await saveDraft(db, issue.id, {
      campaign: payload.campaign,
      ...(list !== 'segment' && { audience: { list, segmentId: null } }),
      content: payload.content,
    });
    if (!saved.ok) throw new Error(saved.error);
    if (issue.campaign !== payload.campaign) await ensureNewsletterCampaign(saved.issue, actor);
    return result;
  },
};
