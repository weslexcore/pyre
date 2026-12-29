// The routines page: requests saved for Pyre Agent to run on a cadence. Each
// row says what it asks, when it runs next, and how its last run went, with
// a link to that answer. A form (./RoutineForm) makes or edits one, and Run now
// starts one on the spot and opens its conversation on the Pyre Agent page,
// where the answer streams in. The bar above searches and filters them, and
// sections of the person's own hold them (SectionShelf, by drag and drop).
// Arriving with ?prompt= (the "Save as routine" link on a question) opens the
// form with it.

import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { BackLink } from '@/components/admin/BackLink';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { readError, sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import { type EmailSection, inSectionOrder, ROUTINE_SHELF } from '@/lib/email/sections';
import { DEFAULT_INTELLIGENCE, INTELLIGENCE_CHOICES } from '@/lib/knowledge/intelligence';
import {
  describeCadence,
  ROUTINE_LIMITS,
  ROUTINE_PRESETS,
  type RoutineView,
} from '@/lib/pyre-agent/cadence';
import { writeStored } from '@/lib/pyre-agent/conversation';
import {
  EditIcon,
  FolderPlusIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  ResumeIcon,
  TrashIcon,
  WorkingSpinner,
} from './ChatIcons';
import { confirmAction } from './ConfirmDialog';
import { FilterMenu } from './FilterMenu';
import { IconTip } from './IconTip';
import { type RoutineDraft, RoutineForm, type RoutineOptions } from './RoutineForm';
import {
  formatWhen,
  isPaused,
  matchesFilter,
  matchesSearch,
  ROUTINE_FILTERS,
  type RoutineFilter,
} from './routinesUi';
import { SearchToolbar } from './SearchToolbar';
import { NewSectionForm, SectionShelf } from './SectionShelf';
import { goldButtonClass, iconButtonClass } from './ui';

const URL_ROUTINES = '/api/admin/agent-routines';

interface Payload {
  routines: RoutineView[];
  // Absent from an answer an older page left in the cache.
  sections?: EmailSection[];
  options?: RoutineOptions;
}

const EMPTY_DRAFT: RoutineDraft = {
  id: null,
  title: '',
  prompt: '',
  cadence: { frequency: 'weekly', weekdays: [1], monthDay: 1, hour: 8 },
  intelligence: DEFAULT_INTELLIGENCE,
  toolsOff: [],
  approval: 'settings',
  autoApprove: [],
};

const goldIconButtonClass = `${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`;

const RUN_STATUS: Record<'running' | 'answered' | 'failed', string> = {
  running: 'Running',
  answered: 'Answered',
  failed: 'Failed',
};

const NO_ROUTINES: RoutineView[] = [];
const NO_SECTIONS: EmailSection[] = [];

export function AgentRoutines() {
  const routines = useCachedJson<Payload>(URL_ROUTINES);
  const list = routines.data?.routines ?? NO_ROUTINES;
  const allSections = routines.data?.sections ?? NO_SECTIONS;
  const [draft, setDraft] = useState<RoutineDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<RoutineFilter>('all');
  const [query, setQuery] = useState('');
  const [addingSection, setAddingSection] = useState(false);
  const [savingSection, setSavingSection] = useState(false);

  // The same arrays until the list or the filters change: the shelf takes new
  // ones as a new arrangement, which would undo a drag under way. A search or
  // filter shows only the sections with something in them; what it hides keeps
  // its place when the rest is dragged (lib/email/section-routes).
  const narrowed = filter !== 'all' || query.trim() !== '';
  const { items, sections } = useMemo(() => {
    const shown = inSectionOrder(list, allSections, () => 0)
      .filter((routine) => matchesFilter(routine, filter) && matchesSearch(routine, query))
      .map((routine) => ({
        id: routine.id,
        name: routine.title,
        section_id: routine.sectionId,
        sort_order: routine.sortOrder,
        routine,
      }));
    return {
      items: shown,
      sections: narrowed
        ? allSections.filter((s) => shown.some((item) => item.section_id === s.id))
        : allSections,
    };
  }, [list, allSections, filter, query, narrowed]);

  // "Save as routine" from a question on the Pyre Agent page.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const prompt = params.get('prompt')?.trim();
    if (!prompt) return;
    setDraft({
      ...EMPTY_DRAFT,
      title: prompt.split(/\r?\n/)[0].slice(0, 60),
      prompt: prompt.slice(0, ROUTINE_LIMITS.prompt),
    });
    params.delete('prompt');
    const rest = params.toString();
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${rest ? `?${rest}` : ''}`
    );
  }, []);

  // Arriving from the search or Pyre Agent (#routine-<id>): scroll to that
  // routine once the list is in, and ring it.
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const loaded = list.length > 0;
  useEffect(() => {
    if (!loaded) return;
    const match = /^#routine-([0-9a-f-]{36})$/i.exec(window.location.hash);
    if (!match) return;
    setHighlightId(match[1]);
    document.getElementById(`routine-${match[1]}`)?.scrollIntoView({ block: 'start' });
  }, [loaded]);

  const replace = (routine: RoutineView) =>
    routines.setData((prev) => ({
      ...prev,
      routines: (prev?.routines ?? []).some((r) => r.id === routine.id)
        ? (prev?.routines ?? []).map((r) => (r.id === routine.id ? routine : r))
        : [...(prev?.routines ?? []), routine],
    }));

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(URL_ROUTINES, {
        method: draft.id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(draft.id ? { id: draft.id } : {}),
          title: draft.title,
          prompt: draft.prompt,
          ...draft.cadence,
          // Named even when it is the usual, so an edit can go back to it.
          every: draft.cadence.every ?? 1,
          startDate: draft.cadence.startDate ?? null,
          monthWeek: draft.cadence.monthWeek ?? null,
          moreHours: draft.cadence.moreHours ?? [],
          intelligence: draft.intelligence,
          toolsOff: draft.toolsOff,
          approval: draft.approval,
          autoApprove: draft.autoApprove,
        }),
      });
      if (!res.ok) throw new Error(await readError(res));
      replace(((await res.json()) as { routine: RoutineView }).routine);
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the routine');
    } finally {
      setSaving(false);
    }
  };

  const setEnabled = async (routine: RoutineView, enabled: boolean) => {
    setWorkingId(routine.id);
    setError(null);
    try {
      const res = await fetch(URL_ROUTINES, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: routine.id, enabled }),
      });
      if (!res.ok) throw new Error(await readError(res));
      replace(((await res.json()) as { routine: RoutineView }).routine);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the routine');
    } finally {
      setWorkingId(null);
    }
  };

  const remove = async (routine: RoutineView) => {
    const sure = await confirmAction({
      title: `Delete "${routine.title}"?`,
      body: 'Its past answers stay in your conversations.',
      confirmLabel: 'Delete routine',
      danger: true,
    });
    if (!sure) return;
    setWorkingId(routine.id);
    setError(null);
    try {
      const res = await fetch(`${URL_ROUTINES}?id=${encodeURIComponent(routine.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error(await readError(res));
      routines.setData((prev) => ({
        ...prev,
        routines: (prev?.routines ?? []).filter((r) => r.id !== routine.id),
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the routine');
    } finally {
      setWorkingId(null);
    }
  };

  const runNow = async (routine: RoutineView) => {
    setWorkingId(routine.id);
    setError(null);
    try {
      const res = await fetch(URL_ROUTINES, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run', id: routine.id }),
      });
      if (!res.ok) throw new Error(await readError(res));
      const body = (await res.json()) as { sessionId: string; token: string | null };
      // Open it on the Pyre Agent page, which streams the answer in.
      if (body.token) {
        writeStored({ sessionId: body.sessionId, token: body.token, pending: routine.prompt });
      }
      window.location.href = `/admin/ask?c=${encodeURIComponent(body.sessionId)}`;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not run the routine');
      setWorkingId(null);
    }
  };

  const addSection = async (name: string) => {
    setSavingSection(true);
    setError(null);
    try {
      await sendJson(ROUTINE_SHELF.sections, 'POST', { name });
      setAddingSection(false);
      await routines.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add the section');
    } finally {
      setSavingSection(false);
    }
  };

  const edit = (routine: RoutineView) =>
    setDraft({
      id: routine.id,
      title: routine.title,
      prompt: routine.prompt,
      cadence: routine.cadence,
      intelligence: routine.intelligence,
      toolsOff: routine.toolsOff,
      approval: routine.approval,
      autoApprove: routine.autoApprove,
    });

  return (
    <div className="flex flex-col gap-4">
      <SearchToolbar
        back={<BackLink href="/admin/ask">Pyre Agent</BackLink>}
        label="Search routines"
        value={query}
        onChange={setQuery}
        filter={
          <FilterMenu
            options={ROUTINE_FILTERS.map(({ value, label }) => ({
              value,
              label,
              count: list.filter((routine) => matchesFilter(routine, value)).length,
            }))}
            value={filter}
            usual="all"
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
        <IconTip label="New routine">
          <button
            type="button"
            className={goldIconButtonClass}
            aria-label="New routine"
            disabled={draft !== null}
            onClick={() => setDraft(EMPTY_DRAFT)}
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
      {routines.error && <ErrorBanner>{routines.error}</ErrorBanner>}

      {draft && (
        <RoutineForm
          key={draft.id ?? 'new'}
          draft={draft}
          options={routines.data?.options ?? null}
          saving={saving}
          onChange={setDraft}
          onSave={() => void save()}
          onCancel={() => setDraft(null)}
        />
      )}

      {routines.loading && (
        <p className="font-mono text-xs uppercase tracking-wide text-white/40">Loading…</p>
      )}
      {!routines.loading && list.length === 0 && !draft && (
        <div className="rounded border border-white/10 bg-white/[0.03] p-6 text-center">
          <p className="text-sm text-white/60">
            No routines yet. Save a request — like a Monday summary of last week's shift notes for
            the team update — and Pyre Agent will run it for you on a schedule, or whenever you
            press Run now.
          </p>
          <button
            type="button"
            className={`${goldButtonClass} mt-4`}
            onClick={() =>
              setDraft({
                ...EMPTY_DRAFT,
                ...ROUTINE_PRESETS[0],
                cadence: { ...ROUTINE_PRESETS[0].cadence },
              })
            }
          >
            Start with the weekly shift notes summary
          </button>
        </div>
      )}
      {list.length > 0 && narrowed && items.length === 0 && (
        <p className="rounded border border-dashed border-white/15 p-6 text-center text-sm text-white/50">
          No routines match. Try another search or filter.
        </p>
      )}

      {(items.length > 0 || sections.length > 0) && (
        <SectionShelf
          sections={sections}
          items={items}
          api={ROUTINE_SHELF}
          words={{
            loose: sections.length > 0 ? 'Not in a section' : null,
            empty: 'No routines here.',
          }}
          itemsClass="flex flex-col gap-3"
          canManage
          busy={false}
          looseFirst={!narrowed || items.some((item) => item.section_id === null)}
          addButton={false}
          renderItem={({ routine }, handle) => (
            <RoutineRow
              routine={routine}
              handle={handle}
              highlighted={highlightId === routine.id}
              working={workingId === routine.id}
              onRun={() => void runNow(routine)}
              onEdit={() => edit(routine)}
              onPause={() => void setEnabled(routine, !routine.enabled)}
              onDelete={() => void remove(routine)}
            />
          )}
          onChanged={routines.reload}
          onError={setError}
        />
      )}
    </div>
  );
}

/** What it may do, when that is not the usual: "2 tools off · applies 3 kinds of change". */
function limitsOf(routine: RoutineView): string {
  const off = routine.toolsOff.length;
  const applies = routine.autoApprove.length;
  return [
    off > 0 && `${off} tool${off === 1 ? '' : 's'} off`,
    routine.approval === 'ask' && 'asks first',
    routine.approval === 'chosen' &&
      (applies > 0 ? `applies ${applies} kind${applies === 1 ? '' : 's'} of change` : 'asks first'),
  ]
    .filter(Boolean)
    .map((part) => ` · ${part}`)
    .join('');
}

function RoutineRow({
  routine,
  handle,
  highlighted,
  working,
  onRun,
  onEdit,
  onPause,
  onDelete,
}: {
  routine: RoutineView;
  handle: ReactNode;
  highlighted: boolean;
  working: boolean;
  onRun: () => void;
  onEdit: () => void;
  onPause: () => void;
  onDelete: () => void;
}) {
  const { lastRun } = routine;
  const paused = isPaused(routine);
  const pauseLabel = paused ? 'Resume' : 'Pause';
  return (
    <div className="flex items-start gap-1">
      <span className="pt-3">{handle}</span>
      <article
        id={`routine-${routine.id}`}
        aria-label={routine.title}
        className={`min-w-0 flex-1 scroll-mt-24 rounded border bg-white/[0.03] p-4 ${
          highlighted
            ? 'border-[var(--pyre-gold)]/70 ring-1 ring-[var(--pyre-gold)]/50'
            : 'border-white/10'
        } ${paused ? 'opacity-70' : ''}`}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <h3 className="break-words text-sm text-[var(--pyre-creme)]">{routine.title}</h3>
            <p className="mt-0.5 font-mono text-[11px] uppercase tracking-wide text-white/45">
              {describeCadence(routine.cadence)}
              {paused
                ? ' · paused'
                : routine.nextRunAt
                  ? ` · next ${formatWhen(routine.nextRunAt)}`
                  : ''}
              {` · ${INTELLIGENCE_CHOICES[routine.intelligence].model}${limitsOf(routine)}`}
            </p>
            <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-xs text-white/60">
              {routine.prompt}
            </p>
            {lastRun && (
              <p className="mt-2 text-xs text-white/50">
                Last run {formatWhen(lastRun.startedAt)}:{' '}
                <span
                  className={
                    lastRun.status === 'failed'
                      ? 'text-[var(--pyre-red)]'
                      : lastRun.status === 'answered'
                        ? 'text-emerald-300/90'
                        : 'text-white/70'
                  }
                >
                  {lastRun.status === 'running' && (
                    <WorkingSpinner className="mr-1 inline h-4 w-4 align-text-bottom text-sky-400" />
                  )}
                  {RUN_STATUS[lastRun.status]}
                </span>
                {lastRun.sessionId && (
                  <>
                    {' — '}
                    <a
                      className="text-[var(--pyre-gold)] hover:underline"
                      href={`/admin/ask?c=${encodeURIComponent(lastRun.sessionId)}`}
                    >
                      open the answer
                    </a>
                  </>
                )}
                {lastRun.status === 'failed' && lastRun.error && (
                  <span className="block text-[var(--pyre-red)]/80">{lastRun.error}</span>
                )}
              </p>
            )}
          </div>
          <div className="flex shrink-0 gap-2">
            <IconTip label="Run now">
              <button
                type="button"
                className={goldIconButtonClass}
                aria-label="Run now"
                aria-busy={working}
                disabled={working}
                onClick={onRun}
              >
                {working ? <WorkingSpinner className="h-4 w-4" /> : <PlayIcon />}
              </button>
            </IconTip>
            <IconTip label="Edit">
              <button
                type="button"
                className={iconButtonClass}
                aria-label="Edit"
                disabled={working}
                onClick={onEdit}
              >
                <EditIcon />
              </button>
            </IconTip>
            {routine.cadence.frequency !== 'manual' && (
              <IconTip label={pauseLabel}>
                <button
                  type="button"
                  className={iconButtonClass}
                  aria-label={pauseLabel}
                  disabled={working}
                  onClick={onPause}
                >
                  {paused ? <ResumeIcon /> : <PauseIcon />}
                </button>
              </IconTip>
            )}
            <IconTip label="Delete">
              <button
                type="button"
                className={`${iconButtonClass} hover:!border-[var(--pyre-red)]/60 hover:!text-[var(--pyre-red)]`}
                aria-label="Delete"
                disabled={working}
                onClick={onDelete}
              >
                <TrashIcon />
              </button>
            </IconTip>
          </div>
        </div>
      </article>
    </div>
  );
}
