// /admin/journeys: every email journey under its section, with its switch,
// what starts it, how many people are in it, and how its last 30 days of email
// did. Sections are made here and journeys dragged between them (SectionShelf).
// New journeys start here (blank or copied), in no section, and open in the
// editor, switched off and in test mode.

import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { CopyIcon, FilterIcon, FolderPlusIcon, PlusIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import { InfoTip } from '@/components/admin/InfoTip';
import { Modal, modalPanelClass } from '@/components/admin/Modal';
import { NewSectionForm, SectionShelf } from '@/components/admin/SectionShelf';
import { Toggle } from '@/components/admin/Toggle';
import { iconButtonClass } from '@/components/admin/ui';
import { ApiError, sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { timeAgo } from '@/lib/client/format';
import { optimistic } from '@/lib/client/optimistic';
import { useDismiss } from '@/lib/client/useDismiss';
import type { JourneyListResponse, JourneySummaryDto } from '@/lib/email/journeys/api-types';
import {
  JOURNEY_ID_RE,
  TRIGGER_TYPES,
  TRIGGERS,
  type TriggerType,
} from '@/lib/email/journeys/schema';
import { journeysInOrder } from '@/lib/email/journeys/sections';
import { JOURNEY_SHELF } from '@/lib/email/sections';
import {
  badgeClass,
  blankDefinition,
  buttonClass,
  cardClass,
  describeTrigger,
  goldButtonClass,
  inputClass,
  pct,
  sectionHeading,
  selectClass,
  slugify,
} from './journeyUi';

const LIST_URL = '/api/admin/journeys';

type StatusFilter = 'all' | 'on' | 'off' | 'archived';

const FILTERS: StatusFilter[] = ['all', 'on', 'off', 'archived'];
const FILTER_LABELS: Record<StatusFilter, string> = {
  all: 'All',
  on: 'On',
  off: 'Off',
  archived: 'Archived',
};

function matchesFilter(j: JourneySummaryDto, filter: StatusFilter): boolean {
  if (filter === 'archived') return j.archived;
  if (j.archived) return false;
  if (filter === 'on') return j.enabled;
  if (filter === 'off') return !j.enabled;
  return true;
}

function matchesSearch(j: JourneySummaryDto, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [j.name, j.id, j.definition?.description ?? ''].some((text) =>
    text.toLowerCase().includes(q)
  );
}

export function JourneysIndex() {
  const { data, error, reload, setData } = useCachedJson<JourneyListResponse>(LIST_URL);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ duplicateFrom?: JourneySummaryDto } | null>(null);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  const [addingSection, setAddingSection] = useState(false);
  const [savingSection, setSavingSection] = useState(false);

  // The switch flips at once; a refusal flips it back and says why. The
  // editor's own cache entry for the journey is dropped so it sees the
  // change too.
  const toggle = async (journey: JourneySummaryDto, enabled: boolean) => {
    setBusy(journey.id);
    setActionError(null);
    await optimistic(
      setData,
      (prev) =>
        prev
          ? {
              ...prev,
              journeys: prev.journeys.map((j) => (j.id === journey.id ? { ...j, enabled } : j)),
            }
          : prev,
      () => sendJson(`/api/admin/journeys/${journey.id}`, 'PATCH', { enabled }),
      { onError: setActionError }
    );
    invalidateJson(`/api/admin/journeys/${journey.id}`);
    setBusy(null);
  };

  const all = data?.journeys ?? [];
  const counts: Record<StatusFilter, number> = {
    all: all.filter((j) => !j.archived).length,
    on: all.filter((j) => !j.archived && j.enabled).length,
    off: all.filter((j) => !j.archived && !j.enabled).length,
    archived: all.filter((j) => j.archived).length,
  };

  // The same arrays until the list or the filters change: the shelf takes new
  // ones as a new arrangement, which would undo a drag under way. A search or
  // filter shows only the sections with something in them; what it hides
  // keeps its place when the rest is dragged (lib/email/section-routes).
  const narrowed = filter !== 'all' || query.trim() !== '';
  const { items, sections } = useMemo(() => {
    if (!data) return { items: [], sections: [] };
    const shown = journeysInOrder(data.journeys, data.sections)
      .filter((j) => matchesFilter(j, filter) && matchesSearch(j, query))
      .map((journey) => ({
        id: journey.id,
        name: journey.name,
        section_id: journey.sectionId,
        sort_order: journey.sortOrder,
        journey,
      }));
    return {
      items: shown,
      sections: narrowed
        ? data.sections.filter((s) => shown.some((item) => item.section_id === s.id))
        : data.sections,
    };
  }, [data, filter, query, narrowed]);

  const addSection = async (name: string) => {
    setSavingSection(true);
    setActionError(null);
    try {
      await sendJson(JOURNEY_SHELF.sections, 'POST', { name });
      setAddingSection(false);
      await reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingSection(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-end gap-2">
        <FilterMenu filter={filter} counts={counts} onChange={setFilter} />
        <input
          type="search"
          className={`${inputClass} min-w-0 flex-1 self-stretch !py-0 sm:max-w-sm`}
          placeholder="Search journeys"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search journeys"
        />
        <div className="flex items-center gap-2">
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
          <IconTip label="New journey">
            <button
              type="button"
              className={`${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`}
              aria-label="New journey"
              onClick={() => setCreating({})}
            >
              <PlusIcon />
            </button>
          </IconTip>
        </div>
      </div>

      {addingSection && (
        <NewSectionForm
          busy={savingSection}
          onAdd={addSection}
          onCancel={() => setAddingSection(false)}
        />
      )}

      {data && !data.journeyTemplateLive && (
        <ErrorBanner>
          The shared <span className="font-mono">journey</span> email template is not live, so
          dashboard-built emails only reach whitelisted addresses. Switch it on in{' '}
          <a href="/admin/email-templates" className="underline">
            Email Templates
          </a>{' '}
          when you are ready to send to customers.
        </ErrorBanner>
      )}
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {actionError && <ErrorBanner>{actionError}</ErrorBanner>}

      {!data && !error && <p className="text-sm text-white/40">Loading journeys...</p>}

      {data && items.length === 0 && (narrowed || sections.length === 0) && (
        <p className="rounded border border-dashed border-white/15 p-6 text-center text-sm text-white/50">
          {narrowed
            ? 'No journeys match. Try another search or filter.'
            : 'No journeys yet. Create the first one.'}
        </p>
      )}

      {data && (items.length > 0 || sections.length > 0) && (
        <SectionShelf
          sections={sections}
          items={items}
          api={JOURNEY_SHELF}
          words={{
            loose: sections.length > 0 ? 'Not in a section' : null,
            empty: 'No journeys here.',
          }}
          itemsClass="flex flex-col gap-2"
          canManage
          busy={false}
          looseFirst={!narrowed || items.some((item) => item.section_id === null)}
          addButton={false}
          renderItem={({ journey }, handle) => (
            <JourneyRow
              journey={journey}
              handle={handle}
              busy={busy !== null}
              onToggle={(enabled) => void toggle(journey, enabled)}
              onCopy={() => setCreating({ duplicateFrom: journey })}
            />
          )}
          onChanged={reload}
          onError={setActionError}
        />
      )}

      {creating && (
        <NewJourneyDialog
          duplicateFrom={creating.duplicateFrom}
          existingIds={new Set((data?.journeys ?? []).map((j) => j.id))}
          onClose={() => setCreating(null)}
        />
      )}
    </div>
  );
}

/** Which journeys to show, behind the button beside the search. */
function FilterMenu({
  filter,
  counts,
  onChange,
}: {
  filter: StatusFilter;
  counts: Record<StatusFilter, number>;
  onChange: (filter: StatusFilter) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(root, open, close);
  return (
    <div ref={root} className="relative flex">
      <IconTip label={`Filter: ${FILTER_LABELS[filter]}`} off={open}>
        <button
          type="button"
          aria-label={`Filter: ${FILTER_LABELS[filter]}`}
          aria-haspopup="menu"
          aria-expanded={open}
          className={`${iconButtonClass} ${
            filter === 'all' ? '' : '!border-[var(--pyre-gold)]/50 !text-[var(--pyre-gold)]'
          }`}
          onClick={() => setOpen((now) => !now)}
        >
          <FilterIcon />
        </button>
      </IconTip>
      {open && (
        <div
          role="menu"
          aria-label="Show"
          className="absolute top-full left-0 z-20 mt-1 w-44 overflow-hidden rounded border border-white/15 bg-[var(--pyre-black)] py-1 shadow-xl shadow-black/60"
        >
          {FILTERS.map((option) => (
            <button
              key={option}
              type="button"
              role="menuitemradio"
              aria-checked={filter === option}
              className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-white/5 ${
                filter === option ? 'text-[var(--pyre-gold)]' : 'text-[var(--pyre-creme)]'
              }`}
              onClick={() => {
                onChange(option);
                setOpen(false);
              }}
            >
              {FILTER_LABELS[option]}
              <span className="font-mono text-xs text-white/45">{counts[option]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function JourneyRow({
  journey,
  handle,
  busy,
  onToggle,
  onCopy,
}: {
  journey: JourneySummaryDto;
  handle: ReactNode;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onCopy: () => void;
}) {
  const s = journey.stats;
  const steps = journey.definition?.steps.filter((st) => !st.archived).length ?? 0;
  return (
    <div className={`${cardClass} flex flex-col gap-3 sm:flex-row sm:items-center`}>
      <div className="self-start sm:self-center">{handle}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`/admin/journeys/${journey.id}`}
            className="text-base font-semibold text-[var(--pyre-creme)] hover:underline"
          >
            {journey.name}
          </a>
          {journey.archived ? (
            <span className={badgeClass('off')}>archived</span>
          ) : journey.enabled ? (
            <span className={badgeClass('on')}>on</span>
          ) : (
            <span className={badgeClass('off')}>off</span>
          )}
          {journey.testMode && !journey.archived && (
            <span
              className={badgeClass('test')}
              title="Only whitelisted addresses enroll or receive"
            >
              test mode
            </span>
          )}
          {journey.definitionError && <span className={badgeClass('warn')}>invalid</span>}
        </div>
        <p className="mt-1 text-xs text-white/50">
          {journey.definition
            ? describeTrigger(journey.definition.trigger)
            : journey.definitionError}
          {' · '}
          {steps} {steps === 1 ? 'step' : 'steps'}
          {' · '}
          edited {timeAgo(journey.updatedAt)}
          {journey.updatedBy ? ` by ${journey.updatedBy}` : ''}
        </p>
      </div>

      <dl className="grid grid-cols-4 gap-x-4 gap-y-1 font-mono text-[11px] text-white/50 sm:text-right">
        <div>
          <dt className="uppercase tracking-wide text-white/30">In it</dt>
          <dd className="text-sm text-[var(--pyre-creme)]">{s.active}</dd>
        </div>
        <div>
          <dt className="uppercase tracking-wide text-white/30">Done</dt>
          <dd className="text-sm">{s.completed + s.exited}</dd>
        </div>
        <div>
          <dt className="uppercase tracking-wide text-white/30">Sent 30d</dt>
          <dd className="text-sm">{s.sent30d}</dd>
        </div>
        <div title={`Opened ${pct(s.opened30d, s.sent30d)} (opens are inflated by Apple Mail)`}>
          <dt className="uppercase tracking-wide text-white/30">Clicked</dt>
          <dd className="text-sm">{pct(s.clicked30d, s.sent30d)}</dd>
        </div>
      </dl>

      <div className="flex items-center gap-2">
        {!journey.archived && (
          <Toggle
            checked={journey.enabled}
            disabled={busy || !!journey.definitionError}
            label={journey.enabled ? `Pause ${journey.name}` : `Turn on ${journey.name}`}
            onChange={onToggle}
          />
        )}
        <IconTip label="Copy">
          <button
            type="button"
            className={iconButtonClass}
            aria-label={`Copy ${journey.name}`}
            onClick={onCopy}
            disabled={!journey.definition}
          >
            <CopyIcon />
          </button>
        </IconTip>
      </div>
    </div>
  );
}

function NewJourneyDialog({
  duplicateFrom,
  existingIds,
  onClose,
}: {
  duplicateFrom?: JourneySummaryDto;
  existingIds: Set<string>;
  onClose: () => void;
}) {
  const [name, setName] = useState(duplicateFrom ? `${duplicateFrom.name} (copy)` : '');
  const [id, setId] = useState(duplicateFrom ? slugify(`${duplicateFrom.id}-copy`) : '');
  const [idTouched, setIdTouched] = useState(false);
  const [trigger, setTrigger] = useState<TriggerType>('session-booked');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveId = idTouched ? id : slugify(name) || id;
  const idProblem = !effectiveId
    ? null
    : !JOURNEY_ID_RE.test(effectiveId)
      ? 'Use 2-48 lowercase letters, numbers and dashes'
      : existingIds.has(effectiveId)
        ? 'Already taken'
        : null;

  const create = async () => {
    setSaving(true);
    setError(null);
    try {
      await sendJson('/api/admin/journeys', 'POST', {
        id: effectiveId,
        name,
        ...(duplicateFrom
          ? { duplicateFrom: duplicateFrom.id }
          : { definition: blankDefinition(trigger) }),
      });
      invalidateJson('/api/admin/journeys');
      window.location.href = `/admin/journeys/${effectiveId}`;
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  return (
    <Modal
      labelledBy="new-journey-title"
      onClose={onClose}
      panelClassName={`${modalPanelClass} max-w-lg p-5`}
    >
      <h2 id="new-journey-title" className={sectionHeading}>
        {duplicateFrom ? `Copy ${duplicateFrom.name}` : 'New journey'}
      </h2>
      <div className="mt-4 flex flex-col gap-4">
        <label>
          <span className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-[var(--pyre-creme)]">
            Name
            <InfoTip
              label="the name"
              text="What staff see in the list. You can rename it any time."
            />
          </span>
          <input
            className={`${inputClass} w-full`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Lapsed members"
            // biome-ignore lint/a11y/noAutofocus: the dialog's only first field
            autoFocus
          />
        </label>
        <label>
          <span className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-[var(--pyre-creme)]">
            Id (permanent)
            <InfoTip
              label="the id"
              text="A short code filled in from the name. It appears in the journey's address and its tracking, so it can never change after you create the journey."
            />
          </span>
          <input
            className={`${inputClass} w-full font-mono`}
            value={effectiveId}
            onChange={(e) => {
              setIdTouched(true);
              setId(e.target.value.toLowerCase());
            }}
          />
          <span className="mt-1 block text-xs text-white/40">
            {idProblem ?? 'Used in email tracking links and send history; it can never change.'}
          </span>
        </label>
        {!duplicateFrom && (
          <label>
            <span className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-[var(--pyre-creme)]">
              Starts when someone
              <InfoTip
                label="what starts it"
                text="What puts people into the journey. You can change this later on the Settings tab."
              />
            </span>
            <select
              className={`${selectClass} w-full`}
              value={trigger}
              onChange={(e) => setTrigger(e.target.value as TriggerType)}
            >
              {TRIGGER_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TRIGGERS[t].label}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs text-white/40">
              {TRIGGERS[trigger].description}
            </span>
          </label>
        )}
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <p className="text-xs text-white/40">
          It starts switched off and in test mode, so you can build and try it before anyone gets an
          email.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className={buttonClass} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={goldButtonClass}
            onClick={() => void create()}
            disabled={saving || !name.trim() || !effectiveId || !!idProblem}
          >
            {saving ? 'Creating...' : 'Create'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
