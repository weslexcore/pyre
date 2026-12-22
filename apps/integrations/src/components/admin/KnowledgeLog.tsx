// Admin review of the knowledge assistant: every question asked on
// /admin/ask, newest first, with who asked, the access the assistant had
// for them, what it searched and read (the full trail with inputs and
// results where the agent stored one, the bare tool calls on older rows),
// the answer it gave, the model that gave it and what that cost. Above the
// questions, the models side by side. Reads /api/admin/knowledge-log (admin-only);
// rows are written by the agent.

import { useCallback, useMemo, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { buttonClass, selectClass } from '@/components/admin/ui';
import { readError } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import { describeToolCall, type TrailStep } from '@/lib/knowledge/trail';
import {
  formatCost,
  formatSeconds,
  type ModelComparison,
  modelLabel,
  type TurnUsage,
} from '@/lib/knowledge/usage';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { AskTrail } from './AskTrail';
import { relativizeDashboardLinks } from './SopAsk';
import { SopMarkdown } from './SopMarkdown';
import { SopPeekModal } from './SopPeekModal';

interface LogRow {
  id: string;
  session_id: string;
  turn_id: string;
  asked_by: string;
  viewer_scope: {
    role?: string;
    shiftNotes?: 'all' | 'mine' | null;
    incidents?: 'all' | 'mine' | null;
    water?: boolean;
  };
  question: string;
  answer: string | null;
  tool_calls: Array<{ tool: string; input: Record<string, unknown> }>;
  trail: TrailStep[];
  /** Messages sent into the turn while it was being answered ("Send now"). */
  steers: string[];
  status: 'pending' | 'answered' | 'failed' | 'cancelled';
  error: string | null;
  asked_at: string;
  answered_at: string | null;
  /** Which model answered (null on older rows) and what it cost. */
  usage: TurnUsage & { model: string | null };
}

interface LogPayload {
  rows: LogRow[];
  hasMore: boolean;
  people: PeopleNames;
  askers: string[];
  /** The models over the last 30 days, everyone's questions; empty on older pages. */
  models: ModelComparison[];
}

const STATUS_CLASS: Record<LogRow['status'], string> = {
  answered: 'text-[var(--pyre-sage)]',
  pending: 'text-white/50',
  failed: 'text-[var(--pyre-red)]',
  cancelled: 'text-white/50',
};

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function duration(row: LogRow): string | null {
  if (!row.answered_at) return null;
  const ms = Date.parse(row.answered_at) - Date.parse(row.asked_at);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return formatSeconds(ms / 1000);
}

/** One line on what the assistant was allowed to read for this question. */
export function describeScope(scope: LogRow['viewer_scope']): string {
  const log = (value: 'all' | 'mine' | null | undefined) =>
    value === 'all' ? 'all' : value === 'mine' ? 'own' : 'none';
  return [
    `SOPs as ${scope.role ?? 'staff'}`,
    `shift notes: ${log(scope.shiftNotes)}`,
    `incidents: ${log(scope.incidents)}`,
    `water log: ${scope.water ? 'yes' : 'no'}`,
  ].join(' · ');
}

/** The log route with its filters; the first page of each filter is its own cache key. */
function logUrl(filter: string, before?: string): string {
  const params = new URLSearchParams();
  if (filter) params.set('asker', filter);
  if (before) params.set('before', before);
  return `/api/admin/knowledge-log?${params}`;
}

/** How the models compare: how often each answered, how fast, and at what cost. */
function ModelTable({ models }: { models: ModelComparison[] }) {
  const cell = 'px-3 py-2 text-right tabular-nums';
  return (
    <section className="rounded border border-white/10 bg-white/5">
      <table className="w-full text-sm text-[var(--pyre-creme)]">
        <caption className="px-3 pt-3 text-left text-xs text-white/50">
          Models over the last 30 days. Each answered different questions, so read the differences
          as a guide.
        </caption>
        <thead>
          <tr className="font-mono text-[11px] uppercase tracking-wide text-white/50">
            <th scope="col" className="px-3 py-2 text-left font-normal">
              Model
            </th>
            <th scope="col" className={`${cell} font-normal`}>
              Answers
            </th>
            <th scope="col" className={`${cell} font-normal`}>
              Typical time
            </th>
            <th scope="col" className={`${cell} font-normal`}>
              Average cost
            </th>
          </tr>
        </thead>
        <tbody>
          {models.map((row) => (
            <tr key={row.model} className="border-t border-white/10">
              <th scope="row" className="whitespace-nowrap px-3 py-2 text-left font-normal">
                {modelLabel(row.model)}
              </th>
              <td className={cell}>{row.answers}</td>
              <td className={cell}>
                {row.medianSeconds === null ? '–' : formatSeconds(row.medianSeconds)}
              </td>
              <td className={cell}>
                {row.averageCostUsd === null ? '–' : formatCost(row.averageCostUsd)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function KnowledgeLog() {
  const [asker, setAsker] = useState('');
  // The first page comes through the cache, so returning to the log (or
  // flipping back to a person already looked at) paints without a wait.
  const firstUrl = useMemo(() => logUrl(asker), [asker]);
  const first = useCachedJson<LogPayload>(firstUrl);
  // "Load older" pages append behind the first; they belong to the filter
  // they were fetched under and are dropped when it changes.
  const [older, setOlder] = useState<{ filter: string; rows: LogRow[]; hasMore: boolean } | null>(
    null
  );
  const [olderPeople, setOlderPeople] = useState<PeopleNames>({});
  const [paging, setPaging] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [trailOpen, setTrailOpen] = useState<Set<string>>(new Set());
  const [peekSlug, setPeekSlug] = useState<string | null>(null);

  const olderRows = older && older.filter === asker ? older.rows : [];
  const rows = useMemo(() => [...(first.data?.rows ?? []), ...olderRows], [first.data, olderRows]);
  const people = useMemo(
    () => ({ ...olderPeople, ...(first.data?.people ?? {}) }),
    [olderPeople, first.data]
  );
  const askers = first.data?.askers ?? [];
  const hasMore = older && older.filter === asker ? older.hasMore : (first.data?.hasMore ?? false);
  const loading = first.loading || paging;
  const error = pageError ?? first.error;

  const loadOlder = useCallback(
    async (before: string) => {
      setPaging(true);
      setPageError(null);
      try {
        const res = await fetch(logUrl(asker, before));
        if (!res.ok) throw new Error(await readError(res));
        const payload = (await res.json()) as LogPayload;
        setOlder((prev) => ({
          filter: asker,
          rows: [...(prev && prev.filter === asker ? prev.rows : []), ...payload.rows],
          hasMore: payload.hasMore,
        }));
        setOlderPeople((prev) => ({ ...prev, ...payload.people }));
      } catch (e) {
        setPageError(e instanceof Error ? e.message : 'Failed to load the log');
      } finally {
        setPaging(false);
      }
    },
    [asker]
  );

  const toggleIn = (setter: typeof setOpen, id: string) =>
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggle = (id: string) => toggleIn(setOpen, id);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-white/70">
          Asked by
          <select
            className={selectClass}
            value={asker}
            onChange={(e) => setAsker(e.target.value)}
            aria-label="Filter by person"
          >
            <option value="">Everyone</option>
            {askers.map((email) => (
              <option key={email} value={email}>
                {personName(email, people)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={buttonClass}
          disabled={loading}
          onClick={() => {
            setOlder(null);
            void first.reload();
          }}
        >
          Refresh
        </button>
        <span className="text-xs text-white/40">
          Each row is one question. Open it for the answer, what the assistant looked at, and the
          access it had for that person.
        </span>
      </div>

      {error && <ErrorBanner>{error}</ErrorBanner>}

      {first.data && first.data.models.length > 0 && <ModelTable models={first.data.models} />}

      {!loading && rows.length === 0 && !error && (
        <p className="text-sm text-white/50">No questions yet.</p>
      )}

      <ol className="space-y-3">
        {rows.map((row) => {
          const expanded = open.has(row.id);
          const took = duration(row);
          return (
            <li key={row.id} className="rounded border border-white/10 bg-white/5">
              <button
                type="button"
                className="flex w-full flex-col gap-1 px-4 py-3 text-left"
                onClick={() => toggle(row.id)}
                aria-expanded={expanded}
              >
                <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 font-mono text-[11px] uppercase tracking-wide text-white/50">
                  <span>{when(row.asked_at)}</span>
                  <span className="text-[var(--pyre-creme)]">
                    {personName(row.asked_by || 'unknown', people)}
                  </span>
                  <span className={STATUS_CLASS[row.status]}>{row.status}</span>
                  {row.usage.model && <span>{modelLabel(row.usage.model)}</span>}
                  {took && <span>{took}</span>}
                  {row.usage.costUsd !== null && <span>{formatCost(row.usage.costUsd)}</span>}
                  <span>
                    {row.tool_calls.length} tool {row.tool_calls.length === 1 ? 'call' : 'calls'}
                  </span>
                </span>
                <span className="text-sm text-[var(--pyre-creme)]">
                  {row.question || <span className="text-white/40">(question not recorded)</span>}
                </span>
                {row.steers.length > 0 && (
                  <span className="text-xs text-white/55">
                    Added while answering: {row.steers.join(' · ')}
                  </span>
                )}
              </button>

              {expanded && (
                <div className="space-y-4 border-t border-white/10 px-4 py-3">
                  <p className="font-mono text-[11px] uppercase tracking-wide text-white/40">
                    Access: {describeScope(row.viewer_scope)}
                  </p>

                  {row.usage.helpers.length > 0 && (
                    <div>
                      <h3 className="mb-1 font-mono text-[11px] uppercase tracking-wide text-[var(--pyre-gold)]">
                        Helpers
                      </h3>
                      <ul className="space-y-0.5 text-sm text-white/70">
                        {row.usage.helpers.map((helper, i) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: helpers are positional
                          <li key={i}>
                            {helper.title} · {modelLabel(helper.model)}
                            {helper.costUsd !== null && ` · ${formatCost(helper.costUsd)}`}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {row.trail.length > 0 ? (
                    <div>
                      <h3 className="mb-1 font-mono text-[11px] uppercase tracking-wide text-[var(--pyre-gold)]">
                        What it did
                      </h3>
                      <AskTrail
                        steps={row.trail}
                        live={false}
                        open={trailOpen.has(row.id)}
                        onToggle={() => toggleIn(setTrailOpen, row.id)}
                      />
                    </div>
                  ) : (
                    row.tool_calls.length > 0 && (
                      <div>
                        <h3 className="mb-1 font-mono text-[11px] uppercase tracking-wide text-[var(--pyre-gold)]">
                          What it looked at
                        </h3>
                        <ol className="space-y-0.5 text-sm text-white/70">
                          {row.tool_calls.map((call, i) => (
                            // biome-ignore lint/suspicious/noArrayIndexKey: calls are positional
                            <li key={i}>{describeToolCall(call)}</li>
                          ))}
                        </ol>
                      </div>
                    )
                  )}

                  <div>
                    <h3 className="mb-1 font-mono text-[11px] uppercase tracking-wide text-[var(--pyre-gold)]">
                      Answer
                    </h3>
                    {row.answer ? (
                      <div className="text-sm">
                        <SopMarkdown
                          content={relativizeDashboardLinks(row.answer)}
                          onSopLink={setPeekSlug}
                          remoteImages={false}
                        />
                        {row.status === 'cancelled' && (
                          <p className="mt-2 font-mono text-[11px] uppercase tracking-wide text-white/45">
                            Stopped before it finished
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="text-sm text-white/40">
                        {row.status === 'pending' ? 'Still answering.' : 'No answer recorded.'}
                      </p>
                    )}
                    {row.error && (
                      <p className="mt-2 text-sm text-[var(--pyre-red)]">{row.error}</p>
                    )}
                  </div>

                  <p className="font-mono text-[10px] text-white/30">
                    session {row.session_id} · turn {row.turn_id}
                  </p>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {hasMore && (
        <button
          type="button"
          className={buttonClass}
          disabled={loading}
          onClick={() => {
            const last = rows[rows.length - 1]?.asked_at;
            if (last) void loadOlder(last);
          }}
        >
          Load older
        </button>
      )}

      {peekSlug && <SopPeekModal slug={peekSlug} onClose={() => setPeekSlug(null)} />}
    </div>
  );
}
