// What Pyre Agent reads of /admin/newsletters, on behalf of the person in the
// conversation: the issues (status, campaign slug, list, when they went out,
// how many were sent) with who each list reaches, and one issue in full —
// its content and updatedAt (what a suggest_newsletter_edit is made
// against), what would stop it being sent (newsletterProblems), its text as
// it renders, and for an issue that went out, how it was received: the send
// job's own counts (exact: recounted from email_sends) plus delivered,
// clicked and bounced from the same log.
//
// Gated like the page: /admin/newsletters. Never the subscriber list itself,
// only counts. Shaping is pure and split from the loading so
// newsletters.test.ts needs no database. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { audienceCounts, getIssue, listIssues } from '@/lib/email/newsletter/admin';
import type {
  AudienceCount,
  NewsletterDto,
  NewsletterList,
  SegmentDto,
} from '@/lib/email/newsletter/api-types';
import { NEWSLETTER_TEMPLATE } from '@/lib/email/newsletter/batch';
import { newsletterProblems } from '@/lib/email/newsletter/content';
import { renderNewsletter } from '@/lib/email/newsletter/render';
import { issuesInOrder, loadNewsletterSections } from '@/lib/email/newsletter/sections';
import { loadSegments } from '@/lib/email/newsletter/segments';
import type { EmailSection } from '@/lib/email/sections';
import { isUuid } from '@/lib/http/json';
import type { AgentRead, AgentReader, ReadError } from './types';

export const NEWSLETTERS_HREF = '/admin/newsletters';
export const newsletterHref = (id: string) => `${NEWSLETTERS_HREF}/${encodeURIComponent(id)}`;

const TEXT_CAP = 6000;
const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 50;

export function canReadNewsletters(access: PageAccess): boolean {
  return canViewPage(access, NEWSLETTERS_HREF);
}

/** Where an issue stands, in the words the page uses. */
export function issueState(issue: NewsletterDto): string {
  switch (issue.status) {
    case 'draft':
      return 'draft';
    case 'sending':
      return issue.startedAt
        ? 'sending now'
        : issue.sendAfter
          ? `scheduled for ${issue.sendAfter}`
          : 'approved, starting shortly';
    case 'sent':
      return 'sent';
    default:
      return 'cancelled part way';
  }
}

function summary(issue: NewsletterDto) {
  return {
    id: issue.id,
    subject: issue.content.subject,
    campaign: issue.campaign,
    list: issue.list,
    status: issue.status,
    state: issueState(issue),
    ...(issue.sendAfter ? { sendAfter: issue.sendAfter } : {}),
    ...(issue.startedAt ? { startedAt: issue.startedAt } : {}),
    ...(issue.finishedAt ? { finishedAt: issue.finishedAt } : {}),
    ...(issue.status !== 'draft'
      ? { sent: issue.sentCount, suppressed: issue.suppressedCount, failed: issue.failedCount }
      : {}),
    updatedAt: issue.updatedAt,
    url: newsletterHref(issue.id),
  };
}

/** The name of the segment an issue goes to, when it isn't for a whole list. */
function segmentOf(issue: NewsletterDto, segments: SegmentDto[]): { segment?: string } {
  if (issue.list !== 'segment') return {};
  return {
    segment: segments.find((s) => s.id === issue.segmentId)?.name ?? 'a segment since removed',
  };
}

export function shapeNewsletterList(
  issues: NewsletterDto[],
  sections: EmailSection[],
  audience: Record<NewsletterList, AudienceCount>,
  segments: SegmentDto[],
  input: { status: string; limit: number }
) {
  const filtered = input.status ? issues.filter((i) => i.status === input.status) : issues;
  const names = new Map(sections.map((s) => [s.id, s.name]));
  const sectionOf = (i: NewsletterDto) => (i.sectionId && names.get(i.sectionId)) || null;
  const ordered = issuesInOrder(issues, sections);
  return {
    count: filtered.length,
    issues: filtered.slice(0, input.limit).map((issue) => ({
      ...summary(issue),
      ...segmentOf(issue, segments),
      section: sectionOf(issue),
    })),
    // The page top to bottom, whatever the filters: what propose_newsletter_sections changes.
    arrangement: [null, ...sections.map((s) => s.name)].map((section) => ({
      section,
      newsletters: ordered
        .filter((i) => sectionOf(i) === section)
        .map((i) => ({ id: i.id, subject: i.content.subject })),
    })),
    audience,
    segments: segments.map(({ name, subscribers, reachable }) => ({
      name,
      subscribers,
      reachable,
    })),
    truncated: filtered.length > input.limit,
    notes: [
      'reachable is who an issue would go to now: everyone on the list less the suppression list.',
      'Only an admin sends an issue, from its page; Pyre Agent can only suggest a draft or a change to one.',
    ],
    url: NEWSLETTERS_HREF,
  };
}

export interface Reception {
  delivered: number;
  clicked: number;
  bounced: number;
}

export function shapeNewsletter(
  issue: NewsletterDto,
  extra: {
    rendered: { subject: string; text: string } | { error: string };
    reception: Reception | null;
    audience: AudienceCount | null;
    segments: SegmentDto[];
  }
) {
  const problems = newsletterProblems(issue.content);
  const pct = (n: number) =>
    issue.sentCount > 0 ? Math.round((n / issue.sentCount) * 1000) / 10 : null;
  return {
    ...summary(issue),
    ...segmentOf(issue, extra.segments),
    ...(issue.lastError ? { lastError: issue.lastError } : {}),
    ...(extra.audience ? { audience: extra.audience } : {}),
    ...(extra.reception
      ? {
          reception: {
            ...extra.reception,
            deliveryRate: pct(extra.reception.delivered),
            clickRate: pct(extra.reception.clicked),
            bounceRate: pct(extra.reception.bounced),
          },
        }
      : {}),
    readyToSend: problems.length === 0,
    ...(problems.length > 0 ? { problems } : {}),
    ...('error' in extra.rendered
      ? { renderError: extra.rendered.error }
      : {
          text:
            extra.rendered.text.length > TEXT_CAP
              ? `${extra.rendered.text.slice(0, TEXT_CAP)}…`
              : extra.rendered.text,
        }),
    content: issue.content,
    notes: [
      ...(issue.status === 'draft'
        ? [
            'To suggest a change, send the whole content back with this updatedAt (suggest_newsletter_edit). Only a draft can change.',
          ]
        : ['This issue has gone out (or is going out) and can no longer change.']),
      'A newsletter fills in only {{firstName}}, always with a fallback ({{firstName|there}}), and never inside a link, plus the {{event...}} fields when it has an event block. The unsubscribe link and postal address are added by the template.',
      'Opens are not tracked; delivered and clicked are. Site visits and signups are on get_campaign_performance under this campaign.',
    ],
  };
}

// --- The reads ---

export interface NewsletterReadDeps {
  list: (db: SupabaseClient) => Promise<NewsletterDto[]>;
  sections: (db: SupabaseClient) => Promise<EmailSection[]>;
  get: (db: SupabaseClient, id: string) => Promise<NewsletterDto | null>;
  audience: (db: SupabaseClient) => Promise<Record<NewsletterList, AudienceCount>>;
  segments: (db: SupabaseClient) => Promise<SegmentDto[]>;
  render: (issue: NewsletterDto) => Promise<{ subject: string; text: string } | { error: string }>;
  reception: (db: SupabaseClient, campaign: string) => Promise<Reception | null>;
}

const RECEPTION_LIMIT = 50_000;

const defaultDeps: NewsletterReadDeps = {
  list: listIssues,
  sections: loadNewsletterSections,
  get: getIssue,
  audience: audienceCounts,
  segments: loadSegments,
  async render(issue) {
    try {
      const r = await renderNewsletter(issue.content, issue.campaign, { allowProblems: true });
      return { subject: r.subject, text: r.text };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  },
  async reception(db, campaign) {
    const { data, error } = await db
      .from('email_sends')
      .select('delivered_at, clicked_at, bounced_at')
      .eq('template', NEWSLETTER_TEMPLATE)
      .eq('campaign', campaign)
      .eq('status', 'sent')
      .limit(RECEPTION_LIMIT);
    if (error) return null;
    const rows = (data ?? []) as Array<{
      delivered_at: string | null;
      clicked_at: string | null;
      bounced_at: string | null;
    }>;
    return {
      delivered: rows.filter((r) => r.delivered_at).length,
      clicked: rows.filter((r) => r.clicked_at).length,
      bounced: rows.filter((r) => r.bounced_at).length,
    };
  },
};

const STATUSES = ['draft', 'sending', 'sent', 'cancelled'];

function limitOf(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.trunc(n), MAX_LIMIT) : DEFAULT_LIMIT;
}

export async function readNewsletterList(
  db: SupabaseClient,
  _reader: AgentReader,
  input: Record<string, unknown>,
  deps: NewsletterReadDeps = defaultDeps
): Promise<Record<string, unknown> | ReadError> {
  const statusRaw = typeof input.status === 'string' ? input.status.trim().toLowerCase() : '';
  const status = STATUSES.includes(statusRaw) ? statusRaw : '';
  const [issues, sections, audience, segments] = await Promise.all([
    deps.list(db),
    deps.sections(db),
    deps.audience(db),
    deps.segments(db),
  ]);
  return shapeNewsletterList(issues, sections, audience, segments, {
    status,
    limit: limitOf(input.limit),
  });
}

export async function readNewsletter(
  db: SupabaseClient,
  _reader: AgentReader,
  input: Record<string, unknown>,
  deps: NewsletterReadDeps = defaultDeps
): Promise<Record<string, unknown> | ReadError> {
  const raw = typeof input.id === 'string' ? input.id.trim() : '';
  const campaign = typeof input.campaign === 'string' ? input.campaign.trim().toLowerCase() : '';
  let issue: NewsletterDto | null = null;
  if (raw && isUuid(raw)) {
    issue = await deps.get(db, raw);
  } else if (raw || campaign) {
    // By campaign slug: the newest issue under it.
    const slug = campaign || raw.toLowerCase();
    issue = (await deps.list(db)).find((i) => i.campaign === slug) ?? null;
  } else {
    return { error: 'Which issue? Give its id or campaign slug (get_newsletters lists them).' };
  }
  if (!issue)
    return { error: 'No such newsletter issue. get_newsletters lists them.', status: 404 };

  const went = issue.status !== 'draft';
  const [rendered, reception, audience, segments] = await Promise.all([
    deps.render(issue),
    went ? deps.reception(db, issue.campaign) : Promise.resolve(null),
    went || issue.list === 'segment' ? Promise.resolve(null) : deps.audience(db).catch(() => null),
    issue.list === 'segment' ? deps.segments(db).catch(() => []) : Promise.resolve([]),
  ]);
  const segment = segments.find((s) => s.id === issue.segmentId);
  return shapeNewsletter(issue, {
    rendered,
    reception,
    audience:
      issue.list !== 'segment'
        ? (audience?.[issue.list] ?? null)
        : segment && !went
          ? { subscribers: segment.subscribers, reachable: segment.reachable }
          : null,
    segments,
  });
}

export const newslettersRead: AgentRead = {
  canRead: canReadNewsletters,
  noAccess: 'Newsletters are on the Newsletters page, which this person does not hold.',
  read: (db, reader, input) => readNewsletterList(db, reader, input),
};

export const newsletterRead: AgentRead = {
  canRead: canReadNewsletters,
  noAccess: 'Newsletters are on the Newsletters page, which this person does not hold.',
  read: (db, reader, input) => readNewsletter(db, reader, input),
};
