// The Subscribers view of Emails (/admin/subscribers): everyone on the mailing
// list, and who left it and how; or, with ?segment=<id>, the people in one
// segment. The list is a table, sorted, searched and paged by the server; people
// are ticked here to be put in a segment by hand, and added one at a time. A row
// opens the person's profile.

import { type ReactNode, useEffect, useState } from 'react';
import { BanIcon, CloseIcon, PlusIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { FilterMenu } from '@/components/admin/FilterMenu';
import { IconTip } from '@/components/admin/IconTip';
import { badgeClass } from '@/components/admin/journeys/journeyUi';
import { SearchToolbar } from '@/components/admin/SearchToolbar';
import { buttonClass, compactSelectClass, iconButtonClass } from '@/components/admin/ui';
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
import { sourceLabel } from '@/lib/email/newsletter/segment-rules';
import { AddPersonDialog } from './AddPersonDialog';
import { PersonPanel } from './PersonPanel';
import { fmtDay, howTheyLeft, STATUS_LABELS } from './person';
import { SegmentDialog } from './SegmentDialog';
import { TAGS_API, TagForm } from './TagForm';

const API = '/api/admin/subscribers';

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
  { key: 'firstName', label: 'First name', width: 'w-28' },
  { key: 'lastName', label: 'Last name', width: 'w-28' },
  { key: 'email', label: 'Email', width: 'w-60' },
  { key: 'phone', label: 'Phone', width: 'w-36' },
  { key: 'joined', label: 'Joined', width: 'w-28' },
  { key: 'source', label: 'Source', width: 'w-32' },
  { key: 'lastContacted', label: 'Last contacted', width: 'w-32' },
  { key: 'status', label: 'Status', width: 'w-44' },
];

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const count = (n: number) => n.toLocaleString('en-US');
const people = (n: number) => `${count(n)} ${n === 1 ? 'person' : 'people'}`;

export function SubscribersView({ segmentId }: { segmentId: string }) {
  const [filters, setFilters] = useState<View>(
    // Whoever is in the segment, the ones who left included.
    segmentId ? { ...START, segment: segmentId, status: '' } : START
  );
  const [typed, setTyped] = useState('');
  const [page, setPage] = useState(0);
  const { data, error, refreshing, reload } = useCachedJson<PeopleResponse>(urlOf(filters, page));
  /** Ticked people, by subscriber id; kept across pages and filters. */
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [makingSegment, setMakingSegment] = useState(false);
  const [adding, setAdding] = useState(false);
  const [opened, setOpened] = useState<PersonDto | null>(null);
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

  const segments = data?.segments ?? [];
  const segment = segments.find((s) => s.id === filters.segment) ?? null;
  const showing = filters.status ? STATUS_LABELS[filters.status] : 'Everyone';
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? 1)));

  const addToSegment = async (target: SegmentDto) => {
    const added = await act(
      () => sendJson(`${API}/segment-people`, 'PATCH', { segmentId: target.id, add: [...picked] }),
      `Added ${people(picked.size)} to ${target.name}.`
    );
    if (added) setPicked(new Set());
  };

  const addTag = (tag: string) =>
    act(
      () => sendJson(TAGS_API, 'PATCH', { ids: [...picked], add: [tag] }),
      `Tagged ${people(picked.size)} ${tag.toLowerCase()}.`
    );

  /** Back to the whole list, also for the next time the page is loaded. */
  const leaveSegment = () => {
    window.history.replaceState(window.history.state, '', window.location.pathname);
    filter({ segment: '', status: 'subscribed', ...NEWEST });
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
    <div className="flex flex-col gap-3">
      <SearchToolbar
        label="Search people"
        summary={
          <p role="status">
            {notice ? `${notice} ` : ''}
            {data && `${showing}: ${people(data.total)}`}
          </p>
        }
        value={typed}
        onChange={setTyped}
        filter={
          <FilterMenu<Showing>
            options={[
              {
                value: 'everyone',
                label: 'Everyone',
                count: STATUSES.reduce((sum, status) => sum + (data?.counts[status] ?? 0), 0),
              },
              ...STATUSES.map((status) => ({
                value: status,
                label: STATUS_LABELS[status],
                count: data?.counts[status] ?? 0,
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
        }
      >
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
      </SearchToolbar>
      {segment && (
        <p className="flex items-center gap-2 text-sm">
          <span className="min-w-0 break-words">In {segment.name}</span>
          <IconTip label="Show the whole list">
            <button
              type="button"
              className={iconButtonClass}
              aria-label="Show the whole list"
              onClick={leaveSegment}
            >
              <CloseIcon className="h-3 w-3" />
            </button>
          </IconTip>
        </p>
      )}
      {picked.size > 0 && (
        <div className="sticky top-16 z-10 flex flex-wrap items-center gap-2 rounded border border-[var(--pyre-gold)]/40 bg-[var(--pyre-black)] px-3 py-2 text-sm">
          <span>{people(picked.size)} ticked</span>
          {segments.length > 0 && (
            <select
              className={compactSelectClass}
              aria-label="Add to segment"
              value=""
              disabled={busy}
              onChange={(e) => {
                const target = segments.find((s) => s.id === e.target.value);
                if (target) void addToSegment(target);
              }}
            >
              <option value="">Add to segment</option>
              {segments.map((s) => (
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
            onClick={() => setMakingSegment(true)}
          >
            New segment
          </button>
          <TagForm busy={busy} onAdd={addTag} />
          <button type="button" className={buttonClass} onClick={() => setPicked(new Set())}>
            Clear
          </button>
        </div>
      )}
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {actionError && <ErrorBanner>{actionError}</ErrorBanner>}
      {!data && !error && <p className="text-sm text-white/50">Loading...</p>}
      {data && (
        <>
          <div className="relative overflow-x-auto rounded border border-white/10">
            <table
              aria-label="People"
              aria-busy={refreshing}
              className="w-full min-w-[77rem] table-fixed text-left text-sm"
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
                              filters.sort === c.key
                                ? !filters.descending
                                : c.key === 'joined' || c.key === 'lastContacted',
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
                    onOpen={() => setOpened(person)}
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
        </>
      )}

      {opened && (
        <PersonPanel
          person={opened}
          onSaved={() => {
            invalidateJson(API);
            // Whoever is in a segment may have changed with their tags.
            invalidateJson('/api/admin/newsletters');
            void reload();
          }}
          onClose={() => setOpened(null)}
        />
      )}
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
      {makingSegment && (
        <SegmentDialog
          segment={null}
          subscriberIds={[...picked]}
          onClose={() => setMakingSegment(false)}
          onSaved={(id) => {
            setMakingSegment(false);
            setPicked(new Set());
            invalidateJson(API);
            invalidateJson('/api/admin/newsletters');
            setTyped('');
            filter({ ...START, segment: id, status: '' });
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
  onOpen,
  onUnsubscribe,
}: {
  person: PersonDto;
  picked: boolean;
  busy: boolean;
  onPick: (on: boolean) => void;
  onOpen: () => void;
  onUnsubscribe: () => void;
}) {
  const subscribed = person.status === 'subscribed';
  return (
    // The address is the button for the keyboard; the rest of the row is a bigger
    // target for the same thing, apart from the cells with a control of their own.
    <tr
      className="cursor-pointer hover:bg-white/[0.03]"
      onClick={(e) => {
        if ((e.target as Element).closest('[data-own-click]')) return;
        // Text being selected to copy is not a click.
        if (window.getSelection()?.toString()) return;
        onOpen();
      }}
    >
      <td data-own-click className="cursor-default py-2 text-center">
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
      <td data-own-click className="px-2 py-2" title={person.email}>
        <button
          type="button"
          aria-haspopup="dialog"
          className="block w-full truncate text-left hover:underline"
          onClick={onOpen}
        >
          {person.email}
        </button>
      </td>
      <Cell>{person.phone && formatPhone(phoneOf(person.phone) ?? person.phone)}</Cell>
      <Cell>{person.joinedAt && fmtDay(person.joinedAt)}</Cell>
      <Cell>{person.source && sourceLabel(person.source)}</Cell>
      <Cell>{person.lastContactedAt && fmtDay(person.lastContactedAt)}</Cell>
      <td className="px-2 py-2">
        <span className={badgeClass(subscribed ? 'on' : 'warn')}>
          {STATUS_LABELS[person.status]}
        </span>
        {!subscribed && (
          <p className="mt-1 break-words text-xs text-white/45">{howTheyLeft(person)}</p>
        )}
      </td>
      <td data-own-click className="cursor-default py-1 pr-2 text-right">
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
