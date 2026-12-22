// /admin/newsletters: every issue under its section, with how far its send
// got, and the size of the mailing list. Sections are made here and issues
// dragged between them (SectionShelf). A new issue starts as a draft for this
// month (next month from the 20th), in no section, and opens in the editor.

import { type ReactNode, useMemo, useState } from 'react';
import { FolderPlusIcon, PlusIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import { badgeClass, cardClass } from '@/components/admin/journeys/journeyUi';
import { NewSectionForm, SectionShelf } from '@/components/admin/SectionShelf';
import { iconButtonClass } from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import type { NewsletterDto, NewsletterListResponse } from '@/lib/email/newsletter/api-types';
import {
  issuesInOrder,
  NEWSLETTER_ORDER_API,
  NEWSLETTER_SECTIONS_API,
} from '@/lib/email/newsletter/sections';
import { fmtWhen, scheduledFor, statusLabel } from './newsletterUi';

const LIST_URL = '/api/admin/newsletters';
const SHELF_API = {
  sections: NEWSLETTER_SECTIONS_API,
  order: NEWSLETTER_ORDER_API,
  itemIds: 'newsletterIds',
};

export function NewslettersIndex() {
  const { data, error, reload } = useCachedJson<NewsletterListResponse>(LIST_URL);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [addingSection, setAddingSection] = useState(false);
  const [savingSection, setSavingSection] = useState(false);

  // The same array until the list itself changes: the shelf takes a new one
  // as a new arrangement, which would undo a drag under way.
  const items = useMemo(
    () =>
      data
        ? issuesInOrder(data.issues, data.sections).map((issue) => ({
            id: issue.id,
            name: issue.content.subject,
            section_id: issue.sectionId,
            sort_order: issue.sortOrder,
            issue,
          }))
        : [],
    [data]
  );

  const addSection = async (name: string) => {
    setSavingSection(true);
    setCreateError(null);
    try {
      await sendJson(NEWSLETTER_SECTIONS_API, 'POST', { name });
      setAddingSection(false);
      await reload();
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingSection(false);
    }
  };

  const create = async () => {
    setCreating(true);
    setCreateError(null);
    try {
      const { issue } = await sendJson<{ issue: NewsletterDto }>(LIST_URL, 'POST', {});
      invalidateJson(LIST_URL);
      window.location.href = `/admin/newsletters/${issue.id}`;
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
      setCreating(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-end gap-2">
        <IconTip label="New section">
          <button
            type="button"
            className={iconButtonClass}
            aria-label="New section"
            aria-expanded={addingSection}
            onClick={() => setAddingSection((open) => !open)}
          >
            <FolderPlusIcon />
          </button>
        </IconTip>
        <IconTip label="New newsletter">
          <button
            type="button"
            className={`${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`}
            aria-label="New newsletter"
            aria-busy={creating}
            disabled={creating}
            onClick={() => void create()}
          >
            <PlusIcon />
          </button>
        </IconTip>
      </div>

      {addingSection && (
        <NewSectionForm
          busy={savingSection}
          onAdd={addSection}
          onCancel={() => setAddingSection(false)}
        />
      )}
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {createError && <ErrorBanner>{createError}</ErrorBanner>}

      {data && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className={cardClass}>
            <p className="font-mono text-[10px] uppercase tracking-wide text-white/40">
              Mailing list
            </p>
            <p className="text-2xl font-semibold">{data.audience.newsletter.subscribers}</p>
          </div>
          <div className={cardClass}>
            <p className="font-mono text-[10px] uppercase tracking-wide text-white/40">
              An issue reaches
            </p>
            <p className="text-2xl font-semibold">{data.audience.newsletter.reachable}</p>
            <p className="text-xs text-white/45">The rest have unsubscribed or bounced.</p>
          </div>
          <div className={cardClass}>
            <p className="font-mono text-[10px] uppercase tracking-wide text-white/40">
              Volunteers
            </p>
            <p className="text-2xl font-semibold">{data.audience.volunteer.subscribers}</p>
          </div>
        </div>
      )}

      {data && !data.templateLive && (
        <ErrorBanner>
          The newsletter template is not live here, so nothing can be sent yet. Turn on "newsletter"
          in{' '}
          <a href="/admin/email-templates" className="underline">
            Email Templates
          </a>{' '}
          when the first issue is ready.
        </ErrorBanner>
      )}

      {data && data.issues.length === 0 && (
        <p className="text-sm text-white/50">No newsletters yet.</p>
      )}

      {data && (data.issues.length > 0 || data.sections.length > 0) && (
        <SectionShelf
          sections={data.sections}
          items={items}
          api={SHELF_API}
          words={{
            loose: data.sections.length > 0 ? 'Not in a section' : null,
            empty: 'No newsletters here.',
          }}
          itemsClass="flex flex-col gap-2"
          canManage
          busy={false}
          looseFirst
          addButton={false}
          renderItem={({ issue }, handle) => (
            <IssueRow
              issue={issue}
              segment={(issue.segmentId && data.segmentNames[issue.segmentId]) || null}
              handle={handle}
            />
          )}
          onChanged={reload}
          onError={setCreateError}
        />
      )}
    </div>
  );
}

function IssueRow({
  issue,
  segment,
  handle,
}: {
  issue: NewsletterDto;
  /** The segment it goes to, if it isn't for a whole list. */
  segment: string | null;
  handle: ReactNode;
}) {
  const status = statusLabel(issue);
  const scheduled = scheduledFor(issue);
  return (
    <div className="flex items-center gap-1">
      {handle}
      <a
        href={`/admin/newsletters/${issue.id}`}
        className={`${cardClass} flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3 hover:border-white/30`}
      >
        <div className="min-w-0">
          <p className="truncate font-medium">{issue.content.subject}</p>
          <p className="font-mono text-xs text-white/45">
            {issue.campaign}
            {segment && ` · to ${segment}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-white/55">
          {scheduled ? (
            <span>Scheduled to send {scheduled}</span>
          ) : (
            issue.status !== 'draft' && <span>{issue.sentCount} sent</span>
          )}
          {issue.finishedAt && <span>{fmtWhen(issue.finishedAt)}</span>}
          <span className={badgeClass(status.tone)}>{status.text}</span>
        </div>
      </a>
    </div>
  );
}
