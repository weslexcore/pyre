// /admin/newsletters: every issue under its section, with how far its send
// got, and a search over them. Sections are made here and issues dragged
// between them (SectionShelf). A new issue starts as a draft for this
// month (next month from the 20th), in no section, and opens in the editor.

import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { ChatAboutEmail } from '@/components/admin/ChatAboutEmail';
import { FolderPlusIcon, PlusIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { FilterMenu } from '@/components/admin/FilterMenu';
import { IconTip } from '@/components/admin/IconTip';
import { badgeClass, cardClass } from '@/components/admin/journeys/journeyUi';
import { SearchToolbar } from '@/components/admin/SearchToolbar';
import { NewSectionForm, SectionShelf } from '@/components/admin/SectionShelf';
import { iconButtonClass } from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import type { NewsletterDto, NewsletterListResponse } from '@/lib/email/newsletter/api-types';
import { issuesInOrder } from '@/lib/email/newsletter/sections';
import { NEWSLETTER_SHELF } from '@/lib/email/sections';
import { onSuggestionsChanged } from '@/lib/pyre-agent/open-chat';
import {
  fmtWhen,
  ISSUE_FILTERS,
  type IssueFilter,
  matchesFilter,
  scheduledFor,
  statusLabel,
} from './newsletterUi';

const LIST_URL = '/api/admin/newsletters';

/** Every word is in the subject, the campaign or the name of the segment it goes to. */
function matchesSearch(issue: NewsletterDto, segment: string | undefined, query: string): boolean {
  const text = [issue.content.subject, issue.campaign, segment ?? ''].join(' ').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export function NewslettersIndex() {
  const { data, error, reload } = useCachedJson<NewsletterListResponse>(LIST_URL);
  const [filter, setFilter] = useState<IssueFilter>('All');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [addingSection, setAddingSection] = useState(false);
  const [savingSection, setSavingSection] = useState(false);

  // The same arrays until the list or the filters change: the shelf takes new
  // ones as a new arrangement, which would undo a drag under way. A search or
  // filter shows only the sections with something in them; what it hides keeps its
  // place when the rest is dragged (lib/email/section-routes).
  const narrowed = filter !== 'All' || query.trim() !== '';
  const { items, sections } = useMemo(() => {
    if (!data) return { items: [], sections: [] };
    const shown = issuesInOrder(data.issues, data.sections)
      .filter(
        (issue) =>
          matchesFilter(issue, filter) &&
          matchesSearch(issue, data.segmentNames[issue.segmentId ?? ''], query)
      )
      .map((issue) => ({
        id: issue.id,
        name: issue.content.subject,
        section_id: issue.sectionId,
        sort_order: issue.sortOrder,
        issue,
      }));
    return {
      items: shown,
      sections: narrowed
        ? data.sections.filter((s) => shown.some((item) => item.section_id === s.id))
        : data.sections,
    };
  }, [data, filter, query, narrowed]);

  // A change approved in the chat may have given one a new subject.
  useEffect(() => onSuggestionsChanged(() => void reload()), [reload]);

  const addSection = async (name: string) => {
    setSavingSection(true);
    setCreateError(null);
    try {
      await sendJson(NEWSLETTER_SHELF.sections, 'POST', { name });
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
      <SearchToolbar
        label="Search newsletters"
        value={query}
        onChange={setQuery}
        filter={
          <FilterMenu
            options={ISSUE_FILTERS.map((value) => ({
              value,
              label: value,
              count: (data?.issues ?? []).filter((issue) => matchesFilter(issue, value)).length,
            }))}
            value={filter}
            usual="All"
            onChange={setFilter}
          />
        }
      >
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
      </SearchToolbar>

      {addingSection && (
        <NewSectionForm
          busy={savingSection}
          onAdd={addSection}
          onCancel={() => setAddingSection(false)}
        />
      )}
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {createError && <ErrorBanner>{createError}</ErrorBanner>}

      {data && !data.templateLive && (
        <ErrorBanner>
          The newsletter template is not live here, so nothing can be sent yet. Turn on "newsletter"
          in{' '}
          <a href="/admin/email-templates#newsletter" className="underline">
            Email Templates
          </a>{' '}
          when the first issue is ready.
        </ErrorBanner>
      )}

      {data && data.issues.length === 0 && (
        <p className="text-sm text-white/50">No newsletters yet.</p>
      )}
      {data && data.issues.length > 0 && narrowed && items.length === 0 && (
        <p className="rounded border border-dashed border-white/15 p-6 text-center text-sm text-white/50">
          No newsletters match. Try another search or filter.
        </p>
      )}

      {data && (items.length > 0 || sections.length > 0) && (
        <SectionShelf
          sections={sections}
          items={items}
          api={NEWSLETTER_SHELF}
          words={{
            loose: sections.length > 0 ? 'Not in a section' : null,
            empty: 'No newsletters here.',
          }}
          itemsClass="flex flex-col gap-2"
          canManage
          busy={false}
          looseFirst={!narrowed || items.some((item) => item.section_id === null)}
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
  const name = issue.content.subject || issue.campaign;
  return (
    <article
      className={`${cardClass} relative flex flex-col gap-3 focus-within:border-white/30 hover:border-white/30 sm:flex-row sm:items-center`}
    >
      <div className="relative z-10 self-start empty:hidden sm:self-center">{handle}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {/* The link's ::after covers the card, under the handle and the actions. */}
          <a
            href={`/admin/newsletters/${issue.id}`}
            className="min-w-0 break-words text-base font-semibold text-[var(--pyre-creme)] after:absolute after:inset-0 hover:underline"
          >
            {name}
          </a>
          <span className={badgeClass(status.tone)}>{status.text}</span>
        </div>
        <p className="mt-1 break-words font-mono text-xs text-white/50">
          {issue.campaign}
          {segment && ` · to ${segment}`}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs text-white/55 empty:hidden">
        {scheduled ? (
          <span>Scheduled to send {scheduled}</span>
        ) : (
          issue.status !== 'draft' && <span>{issue.sentCount} sent</span>
        )}
        {issue.finishedAt && <span>{fmtWhen(issue.finishedAt)}</span>}
      </div>
      <div className="relative z-10 flex items-center gap-2 self-start empty:hidden sm:self-center">
        <ChatAboutEmail
          about={{ newsletterId: issue.id }}
          label={`Newsletter: ${name}`}
          name={name}
          canChange={issue.status === 'draft'}
        />
      </div>
    </article>
  );
}
