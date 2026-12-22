// The Subscribers view of Emails (/admin/subscribers): everyone on the mailing
// list, who left it and how, and segments of it to send a newsletter to. The
// list is a table, sorted, searched and paged by the server; people are ticked
// here to be put in a segment by hand, and added to the list one at a time.

import { type ReactNode, useEffect, useState } from 'react';
import { BanIcon, EditIcon, PlusIcon, TrashIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { FilterMenu } from '@/components/admin/FilterMenu';
import { IconTip } from '@/components/admin/IconTip';
import { badgeClass, pillClass, sectionHeading } from '@/components/admin/journeys/journeyUi';
import {
  buttonClass,
  cardClass,
  compactSelectClass,
  iconButtonClass,
  inputClass,
} from '@/components/admin/ui';
import { formatPhone, phoneOf } from '@/lib/boards/validate';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import type {
  PeopleResponse,
  PeopleSort,
  PersonDto,
  PersonStatus,
  SegmentDto,
} from '@/lib/email/newsletter/api-types';
import { describeSegmentRules, sourceLabel } from '@/lib/email/newsletter/segment-rules';
import { AddPersonDialog } from './AddPersonDialog';
import { SegmentDialog } from './SegmentDialog';

const API = '/api/admin/subscribers';

const STATUS_LABELS: Record<PersonStatus, string> = {
  subscribed: 'Subscribed',
  unsubscribed: 'Unsubscribed',
  bounced: 'Bounced',
  complained: 'Marked as spam',
};
const STATUSES = Object.keys(STATUS_LABELS) as PersonStatus[];
type Showing = PersonStatus | 'everyone';

interface View {
  status: PersonStatus | '';
  segment: string;
  search: string;
  sort: PeopleSort;
  descending: boolean;
}
/** Whoever joined (or left) last comes first. */
const NEWEST = { sort: 'joined', descending: true } as const;
const LAST_TO_LEAVE = { sort: 'status', descending: false } as const;
const START: View = { status: 'subscribed', segment: '', search: '', ...NEWEST };

function urlOf(view: View, page: number): string {
  const params = new URLSearchParams();
  if (view.status) params.set('status', view.status);
  if (view.segment) params.set('segment', view.segment);
  if (view.search.trim()) params.set('q', view.search.trim());
  params.set('sort', view.sort);
  if (view.descending) params.set('desc', '1');
  if (page > 0) params.set('page', String(page));
  return `${API}?${params}`;
}

const COLUMNS: { key: PeopleSort; label: string; width: string }[] = [
  { key: 'firstName', label: 'First name', width: 'w-32' },
  { key: 'lastName', label: 'Last name', width: 'w-32' },
  { key: 'email', label: 'Email', width: 'w-60' },
  { key: 'phone', label: 'Phone', width: 'w-36' },
  { key: 'joined', label: 'Joined', width: 'w-36' },
  { key: 'source', label: 'Source', width: 'w-36' },
  { key: 'status', label: 'Status', width: 'w-48' },
];

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const count = (n: number) => n.toLocaleString('en-US');
const people = (n: number) => `${count(n)} ${n === 1 ? 'person' : 'people'}`;

export function SubscribersView() {
  const [filters, setFilters] = useState<View>(START);
  const [typed, setTyped] = useState('');
  const [page, setPage] = useState(0);
  const { data, error, refreshing, reload } = useCachedJson<PeopleResponse>(urlOf(filters, page));
  /** Ticked people, by subscriber id; kept across pages and filters. */
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<{ segment: SegmentDto | null } | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const filter = (change: Partial<View>) => {
    // With what was typed a moment ago, too.
    setFilters((now) => ({ ...now, search: typed, ...change }));
    setPage(0);
  };

  // Search once typing pauses.
  useEffect(() => {
    if (typed === filters.search) return;
    const timer = setTimeout(() => {
      setFilters((now) => ({ ...now, search: typed }));
      setPage(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed, filters.search]);

  /** Runs a change, then shows the list and the newsletters' audiences afresh. */
  const act = async (change: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      await change();
      setNotice(done);
      invalidateJson(API);
      invalidateJson('/api/admin/newsletters');
      await reload();
      return true;
    } catch (e) {
      setActionError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (error && !data) return <ErrorBanner>{error}</ErrorBanner>;
  if (!data) return <p className="text-sm text-white/50">Loading...</p>;

  const segment = data.segments.find((s) => s.id === filters.segment) ?? null;
  const showing = filters.status ? STATUS_LABELS[filters.status] : 'Everyone';
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));

  const addToSegment = async (target: SegmentDto) => {
    const added = await act(
      () => sendJson(`${API}/segment-people`, 'PATCH', { segmentId: target.id, add: [...picked] }),
      `Added ${people(picked.size)} to ${target.name}.`
    );
    if (added) setPicked(new Set());
  };

  const removeSegment = async (target: SegmentDto) => {
    if (!window.confirm(`Delete the segment "${target.name}"? Nobody is unsubscribed.`)) return;
    const removed = await act(
      () => sendJson(`${API}/segments?id=${target.id}`, 'DELETE'),
      `Deleted ${target.name}.`
    );
    if (removed) filter({ segment: '', status: 'subscribed', ...NEWEST });
  };

  const unsubscribe = async (person: PersonDto) => {
    const sure = window.confirm(
      `Unsubscribe ${person.email}? They stop getting newsletters and journeys, and this can't be undone here.`
    );
    if (!sure) return;
    await act(
      () => sendJson(`${API}/unsubscribe`, 'POST', { email: person.email }),
      `Unsubscribed ${person.email}.`
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3" aria-labelledby="segments-heading">
        <div className="flex items-center justify-between gap-3">
          <h2 id="segments-heading" className={sectionHeading}>
            Segments
          </h2>
          <IconTip label="New segment">
            <button
              type="button"
              className={`${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`}
              aria-label="New segment"
              onClick={() => setDialog({ segment: null })}
            >
              <PlusIcon />
            </button>
          </IconTip>
        </div>
        {data.segments.length === 0 ? (
          <p className="text-sm text-white/50">
            No segments yet. Make one to send a newsletter to part of the list.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {data.segments.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={s.id === filters.segment}
                className={pillClass(s.id === filters.segment)}
                onClick={() =>
                  filter(
                    s.id === filters.segment
                      ? { segment: '', status: 'subscribed', ...NEWEST }
                      : { segment: s.id, status: '', ...NEWEST }
                  )
                }
              >
                {s.name} <span className="text-white/45">{count(s.subscribers)}</span>
              </button>
            ))}
          </div>
        )}
        {segment && (
          <div className={`${cardClass} flex flex-wrap items-start justify-between gap-3`}>
            <div className="min-w-0 text-sm">
              <p className="font-medium">{segment.name}</p>
              <ul className="text-white/60">
                {describeSegmentRules(segment.rules).map((line) => (
                  <li key={line}>{line}</li>
                ))}
                {segment.addedByHand > 0 && <li>{people(segment.addedByHand)} added by hand</li>}
              </ul>
              <p className="mt-1 text-xs text-white/45">
                A newsletter to it would reach {people(segment.reachable)}.
              </p>
            </div>
            <div className="flex gap-2">
              <IconTip label="Edit segment">
                <button
                  type="button"
                  className={iconButtonClass}
                  aria-label={`Edit ${segment.name}`}
                  disabled={busy}
                  onClick={() => setDialog({ segment })}
                >
                  <EditIcon />
                </button>
              </IconTip>
              <IconTip label="Delete segment">
                <button
                  type="button"
                  className={iconButtonClass}
                  aria-label={`Delete ${segment.name}`}
                  disabled={busy}
                  onClick={() => void removeSegment(segment)}
                >
                  <TrashIcon />
                </button>
              </IconTip>
            </div>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="people-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="people-heading" className={sectionHeading}>
            People
          </h2>
          <div className="flex w-full items-center gap-2 sm:w-[28rem]">
            <FilterMenu<Showing>
              options={[
                {
                  value: 'everyone',
                  label: 'Everyone',
                  count: STATUSES.reduce((sum, status) => sum + data.counts[status], 0),
                },
                ...STATUSES.map((status) => ({
                  value: status,
                  label: STATUS_LABELS[status],
                  count: data.counts[status],
                })),
              ]}
              value={filters.status || 'everyone'}
              usual="subscribed"
              onChange={(next) =>
                filter({
                  status: next === 'everyone' ? '' : next,
                  ...(next === 'everyone' || next === 'subscribed' ? NEWEST : LAST_TO_LEAVE),
                })
              }
            />
            <input
              type="search"
              className={`${inputClass} min-w-0 flex-1 self-stretch !py-0`}
              placeholder="Search people"
              aria-label="Search people"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
            <IconTip label="Add a person">
              <button
                type="button"
                className={`${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`}
                aria-label="Add a person"
                onClick={() => setAdding(true)}
              >
                <PlusIcon />
              </button>
            </IconTip>
          </div>
        </div>
        {picked.size > 0 && (
          <div className="sticky top-16 z-10 flex flex-wrap items-center gap-2 rounded border border-[var(--pyre-gold)]/40 bg-[var(--pyre-black)] px-3 py-2 text-sm">
            <span>{people(picked.size)} ticked</span>
            {data.segments.length > 0 && (
              <select
                className={compactSelectClass}
                aria-label="Add to segment"
                value=""
                disabled={busy}
                onChange={(e) => {
                  const target = data.segments.find((s) => s.id === e.target.value);
                  if (target) void addToSegment(target);
                }}
              >
                <option value="">Add to segment</option>
                {data.segments.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => setDialog({ segment: null })}
            >
              New segment
            </button>
            <button type="button" className={buttonClass} onClick={() => setPicked(new Set())}>
              Clear
            </button>
          </div>
        )}
        {error && <ErrorBanner>{error}</ErrorBanner>}
        {actionError && <ErrorBanner>{actionError}</ErrorBanner>}
        <p role="status" className="text-xs text-white/45">
          {notice ? `${notice} ` : ''}
          {showing}: {people(data.total)}
        </p>

        <div className="relative overflow-x-auto rounded border border-white/10">
          <table
            aria-label="People"
            aria-busy={refreshing}
            className="w-full min-w-[74rem] table-fixed text-left text-sm"
          >
            <colgroup>
              <col className="w-10" />
              {COLUMNS.map((c) => (
                <col key={c.key} className={c.width} />
              ))}
              <col className="w-12" />
            </colgroup>
            <thead className="border-b border-white/10 bg-white/[0.03]">
              <tr className="font-mono text-[10px] uppercase tracking-wide text-white/50">
                <th scope="col">
                  <span className="sr-only">Ticked</span>
                </th>
                {COLUMNS.map((c) => (
                  <th
                    key={c.key}
                    scope="col"
                    className="px-2 py-2 font-normal"
                    aria-sort={
                      filters.sort === c.key
                        ? filters.descending
                          ? 'descending'
                          : 'ascending'
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      className="uppercase tracking-wide hover:text-white"
                      onClick={() =>
                        filter({
                          sort: c.key,
                          // The newest first, to start with; names from A.
                          descending:
                            filters.sort === c.key ? !filters.descending : c.key === 'joined',
                        })
                      }
                    >
                      {c.label}
                      {filters.sort === c.key ? (filters.descending ? ' ↓' : ' ↑') : ''}
                    </button>
                  </th>
                ))}
                <th scope="col">
                  <span className="sr-only">Unsubscribe</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {data.people.map((person) => (
                <PersonRow
                  key={person.email}
                  person={person}
                  picked={!!person.subscriberId && picked.has(person.subscriberId)}
                  busy={busy}
                  onPick={(on) => {
                    const id = person.subscriberId;
                    if (!id) return;
                    setPicked((now) => {
                      const next = new Set(now);
                      if (on) next.add(id);
                      else next.delete(id);
                      return next;
                    });
                  }}
                  onUnsubscribe={() => void unsubscribe(person)}
                />
              ))}
              {data.people.length === 0 && (
                <tr>
                  <td className="p-4 text-white/50" colSpan={COLUMNS.length + 2}>
                    Nobody matches.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {pages > 1 && (
          <div className="flex items-center justify-end gap-3 text-xs text-white/55">
            <button
              type="button"
              className={buttonClass}
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </button>
            <span>
              Page {page + 1} of {pages}
            </span>
            <button
              type="button"
              className={buttonClass}
              disabled={page + 1 >= pages}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </div>
        )}
      </section>

      {adding && (
        <AddPersonDialog
          onClose={() => setAdding(false)}
          onAdded={(email) => {
            setAdding(false);
            setActionError(null);
            setNotice(`Added ${email}.`);
            invalidateJson(API);
            invalidateJson('/api/admin/newsletters');
            // The newest first, so they are at the top.
            setTyped('');
            if (urlOf(filters, page) === urlOf(START, 0)) void reload();
            else filter(START);
          }}
        />
      )}
      {dialog && (
        <SegmentDialog
          segment={dialog.segment}
          sources={data.sources}
          subscriberIds={dialog.segment ? [] : [...picked]}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            setDialog(null);
            if (!dialog.segment) setPicked(new Set());
            invalidateJson(API);
            invalidateJson('/api/admin/newsletters');
            // Already looking at it: the address doesn't change, so read it again.
            setTyped('');
            const next = { ...START, segment: id, status: '' as const };
            if (urlOf(filters, page) === urlOf(next, 0)) void reload();
            else filter(next);
          }}
        />
      )}
    </div>
  );
}

function PersonRow({
  person,
  picked,
  busy,
  onPick,
  onUnsubscribe,
}: {
  person: PersonDto;
  picked: boolean;
  busy: boolean;
  onPick: (on: boolean) => void;
  onUnsubscribe: () => void;
}) {
  const subscribed = person.status === 'subscribed';
  return (
    <tr className="hover:bg-white/[0.03]">
      <td className="py-2 text-center">
        <input
          type="checkbox"
          aria-label={`Tick ${person.email}`}
          checked={picked}
          disabled={!person.subscriberId}
          onChange={(e) => onPick(e.target.checked)}
        />
      </td>
      <Cell>{person.firstName}</Cell>
      <Cell>{person.lastName}</Cell>
      <Cell>{person.email}</Cell>
      <Cell>{person.phone && formatPhone(phoneOf(person.phone) ?? person.phone)}</Cell>
      <Cell>{person.joinedAt && fmtDay(person.joinedAt)}</Cell>
      <Cell>{person.source && sourceLabel(person.source)}</Cell>
      <td className="px-2 py-2">
        <span className={badgeClass(subscribed ? 'on' : 'warn')}>
          {STATUS_LABELS[person.status]}
        </span>
        {!subscribed && (
          <p className="mt-1 break-words text-xs text-white/45">{howTheyLeft(person)}</p>
        )}
      </td>
      <td className="py-1 pr-2 text-right">
        {subscribed && (
          <IconTip label="Unsubscribe">
            <button
              type="button"
              className={iconButtonClass}
              aria-label={`Unsubscribe ${person.email}`}
              disabled={busy}
              onClick={onUnsubscribe}
            >
              <BanIcon />
            </button>
          </IconTip>
        )}
      </td>
    </tr>
  );
}

function Cell({ children }: { children: ReactNode }) {
  return (
    <td
      className="truncate px-2 py-2"
      title={typeof children === 'string' && children ? children : undefined}
    >
      {children}
    </td>
  );
}

function fmtDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function howTheyLeft({ leftReason, leftVia, leftAt }: PersonDto): string {
  const by = leftVia?.startsWith('staff:') ? ` by ${leftVia.slice('staff:'.length)}` : '';
  const how = {
    unsubscribe: 'Unsubscribed',
    manual: `Unsubscribed${by || ' by staff'}`,
    momence: 'Opted out in Momence',
    bounce: 'Their address bounced',
    complaint: 'Marked an email as spam',
  }[leftReason ?? 'unsubscribe'];
  return leftAt ? `${how}, ${fmtDay(leftAt)}` : how;
}
