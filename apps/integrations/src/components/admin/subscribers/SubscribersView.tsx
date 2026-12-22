// The Subscribers view of Emails (/admin/subscribers): everyone on the mailing
// list, who left it and how, and segments of it to send a newsletter to. The
// list is filtered and paged by the server; people are ticked here to be put
// in a segment by hand.

import { useEffect, useState } from 'react';
import { BanIcon, EditIcon, PlusIcon, TrashIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import { badgeClass, pillClass, sectionHeading } from '@/components/admin/journeys/journeyUi';
import {
  buttonClass,
  cardClass,
  compactInputClass,
  compactSelectClass,
  iconButtonClass,
} from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import type {
  PeopleResponse,
  PersonDto,
  PersonStatus,
  SegmentDto,
} from '@/lib/email/newsletter/api-types';
import { describeSegmentRules, sourceLabel } from '@/lib/email/newsletter/segment-rules';
import { SegmentDialog } from './SegmentDialog';

const API = '/api/admin/subscribers';

const STATUS_LABELS: Record<PersonStatus, string> = {
  subscribed: 'Subscribed',
  unsubscribed: 'Unsubscribed',
  bounced: 'Bounced',
  complained: 'Marked as spam',
};
const STATUSES = Object.keys(STATUS_LABELS) as PersonStatus[];

interface Filters {
  status: PersonStatus | '';
  volunteers: boolean;
  source: string;
  segment: string;
  search: string;
}
const START: Filters = {
  status: 'subscribed',
  volunteers: false,
  source: '',
  segment: '',
  search: '',
};

function urlOf(filters: Filters, page: number): string {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.volunteers) params.set('list', 'volunteer');
  if (filters.source) params.set('source', filters.source);
  if (filters.segment) params.set('segment', filters.segment);
  if (filters.search) params.set('q', filters.search);
  if (page > 0) params.set('page', String(page));
  return `${API}?${params}`;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const count = (n: number) => n.toLocaleString('en-US');
const people = (n: number) => `${count(n)} ${n === 1 ? 'person' : 'people'}`;

export function SubscribersView() {
  const [filters, setFilters] = useState<Filters>(START);
  const [typed, setTyped] = useState('');
  const [page, setPage] = useState(0);
  const { data, error, refreshing, reload } = useCachedJson<PeopleResponse>(urlOf(filters, page));
  /** Ticked people, by subscriber id; kept across pages and filters. */
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<{ segment: SegmentDto | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const filter = (change: Partial<Filters>) => {
    setFilters((now) => ({ ...now, ...change }));
    setPage(0);
  };

  // Search once typing pauses.
  useEffect(() => {
    if (typed.trim() === filters.search) return;
    const timer = setTimeout(() => {
      setFilters((now) => ({ ...now, search: typed.trim() }));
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
    if (removed) filter({ segment: '', status: 'subscribed' });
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
                      ? { segment: '', status: 'subscribed' }
                      : { segment: s.id, status: '' }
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
        <h2 id="people-heading" className={sectionHeading}>
          People
        </h2>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={filters.status === ''}
            className={pillClass(filters.status === '')}
            onClick={() => filter({ status: '' })}
          >
            Everyone
          </button>
          {STATUSES.map((status) => (
            <button
              key={status}
              type="button"
              aria-pressed={filters.status === status}
              className={pillClass(filters.status === status)}
              onClick={() => filter({ status })}
            >
              {STATUS_LABELS[status]}{' '}
              <span className="text-white/45">{count(data.counts[status])}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            className={`${compactInputClass} min-w-0 basis-full sm:max-w-xs sm:flex-1`}
            placeholder="Name or email"
            aria-label="Search by name or email"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <select
            className={compactSelectClass}
            aria-label="Joined through"
            value={filters.source}
            onChange={(e) => filter({ source: e.target.value })}
          >
            <option value="">Joined anywhere</option>
            {data.sources.map((source) => (
              <option key={source} value={source}>
                {sourceLabel(source)}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1.5 text-sm text-white/70">
            <input
              type="checkbox"
              checked={filters.volunteers}
              onChange={(e) => filter({ volunteers: e.target.checked })}
            />
            Volunteers only
          </label>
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
          {people(data.total)}
        </p>

        <ul
          aria-label="People"
          aria-busy={refreshing}
          className="divide-y divide-white/5 rounded border border-white/10"
        >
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
            <li className="p-4 text-sm text-white/50">Nobody matches.</li>
          )}
        </ul>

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
            if (filters.segment === id && filters.status === '' && page === 0) void reload();
            else filter({ segment: id, status: '' });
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
    <li className="flex items-center gap-3 px-3 py-2">
      <input
        type="checkbox"
        aria-label={`Tick ${person.email}`}
        checked={picked}
        disabled={!person.subscriberId}
        onChange={(e) => onPick(e.target.checked)}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">{person.name || person.email}</p>
        <p className="text-xs break-words text-white/45">
          {[
            person.name && person.email,
            person.joinedAt
              ? `joined ${fmtDay(person.joinedAt)}${person.source ? ` through ${sourceLabel(person.source)}` : ''}`
              : 'never joined the list',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {!subscribed && <p className="text-xs text-white/45">{howTheyLeft(person)}</p>}
      </div>
      {person.volunteer && <span className={badgeClass('test')}>Volunteer</span>}
      <span className={badgeClass(subscribed ? 'on' : 'warn')}>{STATUS_LABELS[person.status]}</span>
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
    </li>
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
