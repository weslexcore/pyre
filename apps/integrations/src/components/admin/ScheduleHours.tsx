// Hours report (the sheet's "Total Hours" tab): per-person hours by
// Monday–Sunday week over a picked range, with the % founders metric and a
// CSV export for payroll. Manage side sees everyone; employees see only
// their own column (no team totals or founder share). Amounts due (hours ×
// pay rate) show wherever the viewer knows the rate — the server only ships
// each person's own rate unless the viewer is an admin. Rows are grouped
// into the bi-weekly pay periods payroll actually pays by default; a toggle
// splits them back into weeks. Amounts include overtime and special-day pay
// (the rules on the schedule settings page, shipped with the board as
// payRules); each cell notes the overtime and special-day hours it priced.
// Picking a week or pay period (the "Jump to" menu, or clicking a row's
// label) narrows the range to just that one, ready to export. Each pay
// period has a "Paid" checkbox; admins and schedule:timesheet holders tick
// it once payroll has gone out, everyone else sees it read-only.

import {
  addDays,
  amountsOf,
  applyPay,
  applyStipends,
  founderIdsOf,
  groupIntoPayPeriods,
  type PayRules,
  type PeriodPay,
  payPeriodStartOf,
  payRatesOf,
  rollupHours,
  type StaffPay,
  sumPay,
  weekStartOf,
} from '@pyre/schedule-core';
import { useMemo, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { buttonClass } from '@/components/admin/ui';
import { readError } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { fmtHours, fmtMoney } from '@/lib/client/format';
import type {
  PayPeriodPaidRow,
  ShiftAssignmentRow,
  ShiftRow,
  StaffRow,
  StaffStipendRow,
  StipendOverrideRow,
  TimeOffRow,
} from '@/lib/db';
import { shortNameOf } from '@/lib/staff/name';
import { formatYmd } from './campaigns/campaignUi';

interface BoardData {
  staff: StaffRow[];
  shifts: Array<ShiftRow & { assignments: ShiftAssignmentRow[] }>;
  timeOff: TimeOffRow[];
  /** All stipends on the manage side; only the viewer's own otherwise. */
  stipends?: StaffStipendRow[];
  stipendOverrides?: StipendOverrideRow[];
  /** Pay periods overlapping the range that were marked paid. */
  paidPayPeriods?: PayPeriodPaidRow[];
  /** Admins and schedule:timesheet holders can tick periods paid. */
  canMarkPaid?: boolean;
  /** Everyone's hours (manage side, or schedule:timesheet) — false = own only. */
  canViewAllHours?: boolean;
  /** Pay rates ship for everyone, so the labor-cost column can show. */
  canViewPay?: boolean;
  /** Admins edit one-week stipend adjustments here. */
  isAdmin?: boolean;
  selfStaffId?: string | null;
  /** Overtime and special-day pay rules for the range; null = couldn't load. */
  payRules?: PayRules | null;
}

const NO_PAY_RULES: PayRules = { overtime: null, days: {} };

/** "2h OT, 6h holiday": the hours in a cell that were paid above the base rate. */
function extraPayNote(pay: StaffPay | undefined): string | null {
  if (!pay) return null;
  const parts = [
    pay.overtimeHours > 0 ? `${fmtHours(pay.overtimeHours)}h OT` : null,
    pay.specialDayHours > 0 ? `${fmtHours(pay.specialDayHours)}h special day` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : null;
}

const inputClass =
  'px-3 py-2 rounded bg-white/5 border border-white/10 text-sm text-[var(--pyre-creme)] focus:outline-none focus:border-white/30';

/** The toolbar's fields: as tall as buttonClass (a text-xs line, its padding and border). */
const toolbarFieldClass = `${inputClass} h-[calc(1.75rem+2px)] !py-1`;

const todayLocal = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
};

// Default: the last two pay periods through the next one, on pay-period
// boundaries so the default (grouped) view shows only whole periods.
const defaultRange = () => {
  const period = payPeriodStartOf(todayLocal());
  return { start: addDays(period, -28), end: addDays(period, 27) };
};

/** "Nov 23, 2026 - Dec 6, 2026": `days` days from `from`. */
const rangeLabel = (from: string, days: number) =>
  `${formatYmd(from)} - ${formatYmd(addDays(from, days - 1))}`;

/** "Jump to" choices: recent weeks and pay periods, newest first. */
const jumpOptions = () => {
  const week = weekStartOf(todayLocal());
  const period = payPeriodStartOf(todayLocal());
  const weeks = [0, 1, 2, 3].map((n) => {
    const s = addDays(week, -7 * n);
    return { value: `week:${s}`, label: `${rangeLabel(s, 7)}${n === 0 ? ' (current)' : ''}` };
  });
  const periods = [-1, 0, 1, 2, 3, 4, 5].map((n) => {
    const s = addDays(period, -14 * n);
    const marker = n === -1 ? ' (next)' : n === 0 ? ' (current)' : '';
    return { value: `period:${s}`, label: `${rangeLabel(s, 14)}${marker}` };
  });
  return { weeks, periods };
};

export function ScheduleHours() {
  const [start, setStart] = useState(() => defaultRange().start);
  const [end, setEnd] = useState(() => defaultRange().end);
  const [byPeriod, setByPeriod] = useState(true);
  // The range (and grouping) in effect before a week / pay period was
  // picked, so "Back" can restore it.
  const [prevRange, setPrevRange] = useState<{
    start: string;
    end: string;
    byPeriod: boolean;
  } | null>(null);
  const jump = useMemo(jumpOptions, []);

  const pick = (kind: 'week' | 'period', from: string) => {
    if (!prevRange) setPrevRange({ start, end, byPeriod });
    setStart(from);
    setEnd(addDays(from, kind === 'week' ? 6 : 13));
    setByPeriod(kind === 'period');
  };
  const back = () => {
    const range = prevRange ?? { ...defaultRange(), byPeriod: true };
    setStart(range.start);
    setEnd(range.end);
    setByPeriod(range.byPeriod);
    setPrevRange(null);
  };
  // The value the "Jump to" menu shows: the matching choice when the range
  // is exactly one week or pay period, blank otherwise.
  const jumpValue =
    end === addDays(start, 6) && start === weekStartOf(start)
      ? `week:${start}`
      : end === addDays(start, 13) && start === payPeriodStartOf(start)
        ? `period:${start}`
        : '';

  // Shares the schedule-board cache entry with ScheduleCalendar whenever the
  // ranges line up, so moving between the schedule tabs often costs nothing.
  const { data, error, loading, refreshing, reload } = useCachedJson<BoardData>(
    `/api/admin/schedule-board?start=${start}&end=${end}`
  );
  // `busy` keeps the old `loading` semantics at the call sites below: true
  // for the first load and for every revalidation.
  const busy = loading || refreshing;

  const seesEveryone = data?.canViewAllHours ?? false;
  const seesPay = data?.canViewPay ?? false;
  const isAdmin = data?.isAdmin ?? false;
  const selfId = data?.selfStaffId ?? null;
  const canMarkPaid = data?.canMarkPaid ?? false;

  // Paid pay periods by first Monday. `pendingPaid` holds a tick until the
  // save and reload finish, so the checkbox answers immediately.
  const paidByPeriod = useMemo(
    () => new Map((data?.paidPayPeriods ?? []).map((p) => [p.period_start, p])),
    [data]
  );
  const [pendingPaid, setPendingPaid] = useState<Record<string, boolean>>({});
  const [paidError, setPaidError] = useState<string | null>(null);
  const isPaid = (periodStart: string) => pendingPaid[periodStart] ?? paidByPeriod.has(periodStart);
  const setPaid = async (periodStart: string, paid: boolean) => {
    setPendingPaid((prev) => ({ ...prev, [periodStart]: paid }));
    setPaidError(null);
    const res = await fetch('/api/admin/pay-periods', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ periodStart, paid }),
    });
    if (!res.ok) setPaidError(await readError(res));
    invalidateJson('/api/admin/schedule-board');
    await reload();
    setPendingPaid((prev) => {
      const next = { ...prev };
      delete next[periodStart];
      return next;
    });
  };

  // Rates the server let this viewer see: everyone's for admins, only their
  // own row otherwise (other rows arrive with pay_rate redacted to null).
  const rates = useMemo(() => payRatesOf(data?.staff ?? []), [data]);

  const { staffColumns, weeks } = useMemo(() => {
    if (!data) return { staffColumns: [] as StaffRow[], weeks: [] };
    const assignments = data.shifts
      .filter((s) => s.status === 'active')
      .flatMap((shift) =>
        shift.assignments.map((assignment) => ({ assignment, shiftDate: shift.shift_date }))
      );
    // Stipend hours (recurring weekly, with per-week overrides) fold into the
    // same rollup, so amounts due and pay periods price them automatically.
    // Then each week is priced: overtime past the weekly threshold and the
    // special days' pay rules, for the people whose rate this viewer holds.
    const rolled = applyPay(
      applyStipends(
        rollupHours(assignments, founderIdsOf(data.staff)),
        data.stipends ?? [],
        data.stipendOverrides ?? [],
        founderIdsOf(data.staff),
        start,
        end
      ),
      rates,
      data.payRules ?? NO_PAY_RULES
    );
    // Managers see everyone with hours in range (roster order); employees see
    // only themselves.
    const visible = seesEveryone ? data.staff : data.staff.filter((s) => s.id === selfId);
    const withHours = new Set(rolled.flatMap((w) => Object.keys(w.byStaff)));
    return {
      staffColumns: visible.filter((s) => withHours.has(s.id)),
      weeks: rolled,
    };
  }, [data, seesEveryone, selfId, start, end, rates]);

  const totals = useMemo(() => {
    const byStaff: Record<string, number> = {};
    let total = 0;
    for (const week of weeks) {
      for (const [id, hours] of Object.entries(week.byStaff)) {
        byStaff[id] = (byStaff[id] ?? 0) + hours;
        total += hours;
      }
    }
    return { byStaff, total };
  }, [weeks]);

  // One row list the table renders either way: the raw Monday weeks, or the
  // bi-weekly pay periods payroll pays (arrears — a period's payday is the
  // Monday after it ends). Range-clipped periods are flagged so a short
  // date range can't be misread as a full paycheck.
  const rows = useMemo(() => {
    if (!byPeriod) {
      return weeks.map((week) => ({
        key: week.weekStart,
        label: week.weekStart,
        sub: null as string | null,
        partial: false,
        byStaff: week.byStaff,
        total: week.total,
        founderShare: week.founderShare,
        stipendByStaff: week.stipendByStaff,
        pay: week.pay as PeriodPay | undefined,
      }));
    }
    return groupIntoPayPeriods(weeks).map((p) => ({
      key: p.periodStart,
      label: `${p.periodStart} – ${p.periodEnd}`,
      sub: `paid ${p.payday}`,
      partial: p.weekCount < 2 || p.periodStart < weekStartOf(start) || p.periodEnd > end,
      byStaff: p.byStaff,
      total: p.total,
      founderShare: p.founderShare,
      stipendByStaff: p.stipendByStaff,
      pay: p.pay,
    }));
  }, [weeks, byPeriod, start, end]);

  // Amount due per row and for the range total, priced per week (overtime
  // and special-day pay included), only for people whose rate this viewer
  // holds — so an admin's row total is true labor cost, while everyone else
  // can at most price their own column.
  const rowAmounts = useMemo(
    () =>
      Object.fromEntries(
        rows.map((row) => [row.key, amountsOf(row.pay ?? { byStaff: {}, total: 0 })])
      ),
    [rows]
  );
  const totalPay = useMemo(() => sumPay(weeks.flatMap((w) => (w.pay ? [w.pay] : []))), [weeks]);
  const totalAmounts = useMemo(() => amountsOf(totalPay), [totalPay]);
  const payRulesMissing = data !== null && data !== undefined && data.payRules === null;
  const hasPartial = rows.some((row) => row.partial);

  const exportCsv = () => {
    // Team totals and founder share are payroll aggregates — manage side
    // only; the labor-cost column is admin only. "$ due" columns only exist
    // for people whose rate the server shipped to this viewer. Cells join
    // with bare commas, so labels and dollar values must stay comma-free.
    const paid = (s: StaffRow) => rates[s.id] !== undefined;
    const rowLabel = (row: (typeof rows)[number]) =>
      `${row.label}${row.sub ? ` ${row.sub}` : ''}${row.partial ? ' (partial)' : ''}`;
    // Full names here, unlike on screen: the file leaves the dashboard for payroll.
    const header = [
      byPeriod ? 'Pay period' : 'Week of',
      ...(byPeriod ? ['Paid'] : []),
      ...staffColumns.flatMap((s) =>
        paid(s)
          ? [
              s.display_name,
              `${s.display_name} OT hours`,
              `${s.display_name} special day hours`,
              `${s.display_name} due`,
            ]
          : [s.display_name]
      ),
      ...(seesEveryone ? ['Total', ...(seesPay ? ['Cost'] : []), '% Founders'] : []),
    ];
    const csvRows = rows.map((row) => [
      rowLabel(row),
      ...(byPeriod ? [isPaid(row.key) ? 'yes' : 'no'] : []),
      ...staffColumns.flatMap((s) => {
        const hours = fmtHours(row.byStaff[s.id] ?? 0);
        const pay = row.pay?.byStaff[s.id];
        return paid(s)
          ? [
              hours,
              fmtHours(pay?.overtimeHours ?? 0),
              fmtHours(pay?.specialDayHours ?? 0),
              fmtMoney(pay?.amount ?? 0),
            ]
          : [hours];
      }),
      ...(seesEveryone
        ? [
            fmtHours(row.total),
            ...(seesPay ? [fmtMoney(rowAmounts[row.key]?.total ?? 0)] : []),
            row.founderShare == null ? '' : `${(row.founderShare * 100).toFixed(1)}%`,
          ]
        : []),
    ]);
    csvRows.push([
      'Total',
      ...(byPeriod ? [''] : []),
      ...staffColumns.flatMap((s) => {
        const hours = fmtHours(totals.byStaff[s.id] ?? 0);
        const pay = totalPay.byStaff[s.id];
        return paid(s)
          ? [
              hours,
              fmtHours(pay?.overtimeHours ?? 0),
              fmtHours(pay?.specialDayHours ?? 0),
              fmtMoney(pay?.amount ?? 0),
            ]
          : [hours];
      }),
      ...(seesEveryone
        ? [fmtHours(totals.total), ...(seesPay ? [fmtMoney(totalAmounts.total)] : []), '']
        : []),
    ]);
    const csv = [header, ...csvRows].map((r) => r.join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `pyre-hours-${start}-to-${end}${byPeriod ? '-by-period' : ''}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const labelColClass = seesEveryone ? 'sticky left-0 z-10 bg-[var(--pyre-black)]' : '';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        {/* The range stays on one line even when the toolbar wraps. */}
        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
          <input
            type="date"
            className={`${toolbarFieldClass} min-w-0 flex-1`}
            value={start}
            onChange={(e) => {
              if (!e.target.value) return;
              setStart(e.target.value);
              setPrevRange(null);
            }}
            aria-label="From"
          />
          <span className="shrink-0 font-mono text-xs uppercase tracking-wide text-white/40">
            to
          </span>
          <input
            type="date"
            className={`${toolbarFieldClass} min-w-0 flex-1`}
            value={end}
            onChange={(e) => {
              if (!e.target.value) return;
              setEnd(e.target.value);
              setPrevRange(null);
            }}
            aria-label="To"
          />
        </div>
        {/* Full width on a phone: a select is as wide as its longest option
            (pay-period labels), which is wider than the screen. */}
        <select
          className={`${toolbarFieldClass} w-full max-w-full sm:w-auto`}
          value={jumpValue}
          onChange={(e) => {
            const [kind, from] = e.target.value.split(':');
            if (from) pick(kind as 'week' | 'period', from);
          }}
          aria-label="Jump to a week or pay period"
        >
          <option value="">Jump to…</option>
          <optgroup label="Pay periods">
            {jump.periods.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </optgroup>
          <optgroup label="Weeks">
            {jump.weeks.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </optgroup>
          {/* Keep a picked week / period outside the recent list selectable. */}
          {jumpValue && !jump.periods.concat(jump.weeks).some((o) => o.value === jumpValue) && (
            <option value={jumpValue}>
              {rangeLabel(start, jumpValue.startsWith('week:') ? 7 : 14)}
            </option>
          )}
        </select>
        {prevRange && (
          <button type="button" className={buttonClass} onClick={back}>
            Back to {prevRange.start} – {prevRange.end}
          </button>
        )}
        <button
          type="button"
          className={`${buttonClass} ${byPeriod ? 'border-white/40 text-white' : ''}`}
          aria-pressed={byPeriod}
          onClick={() => setByPeriod((v) => !v)}
          title="Collapse weeks into the bi-weekly pay periods (paid the Monday after each period ends)"
        >
          Group by pay period
        </button>
        <button
          type="button"
          className={buttonClass}
          onClick={exportCsv}
          disabled={weeks.length === 0}
        >
          Export CSV
        </button>
        {busy && <span className="font-mono text-xs text-white/40">Loading…</span>}
      </div>

      {error && <ErrorBanner mono>{error}</ErrorBanner>}
      {paidError && <ErrorBanner mono>{paidError}</ErrorBanner>}

      {!seesEveryone && !selfId && !busy && (
        <p className="rounded border border-[var(--pyre-gold)]/40 bg-[var(--pyre-gold)]/10 px-3 py-2 font-mono text-xs text-[var(--pyre-gold)]">
          Your login isn't linked to a roster entry yet, so there are no hours to show — ask an
          admin to set your Momence email on the roster.
        </p>
      )}

      {/* Managers get a table wide enough to scroll; pin the label column so rows stay readable. */}
      {(weeks.length === 0 || staffColumns.length === 0) && !busy ? (
        <p className="font-mono text-sm text-white/40">No scheduled hours in this range.</p>
      ) : (
        <div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-white/10 text-left font-mono text-xs uppercase tracking-wide text-white/40">
                  <th className={`whitespace-nowrap py-2 pr-3 ${labelColClass}`}>
                    {byPeriod ? 'Pay period' : 'Week of'}
                  </th>
                  {byPeriod && <th className="whitespace-nowrap py-2 pr-3 text-center">Paid</th>}
                  {staffColumns.map((s) => (
                    <th key={s.id} className="whitespace-nowrap py-2 pr-3 text-right">
                      {shortNameOf(s)}
                      {s.is_founder && <span title="Founder"> ✦</span>}
                    </th>
                  ))}
                  {seesEveryone && (
                    <>
                      <th className="whitespace-nowrap py-2 pr-3 text-right">Total</th>
                      {seesPay && (
                        <th
                          className="whitespace-nowrap py-2 pr-3 text-right"
                          title="Sum of each person's hours × their hourly rate"
                        >
                          Cost
                        </th>
                      )}
                      <th className="whitespace-nowrap py-2 text-right">% Founders</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key} className="border-b border-white/5">
                    <td
                      className={`whitespace-nowrap py-2 pr-3 font-mono text-white/70 ${labelColClass}`}
                    >
                      {rows.length > 1 ? (
                        <button
                          type="button"
                          className="underline decoration-white/20 underline-offset-2 hover:text-white hover:decoration-white/60"
                          title={`Show only this ${byPeriod ? 'pay period' : 'week'}`}
                          onClick={() => pick(byPeriod ? 'period' : 'week', row.key)}
                        >
                          {row.label}
                        </button>
                      ) : (
                        row.label
                      )}
                      {row.partial && (
                        <span title="The picked range doesn't cover this whole pay period"> *</span>
                      )}
                      {row.sub && <div className="text-xs text-white/40">{row.sub}</div>}
                    </td>
                    {byPeriod && (
                      <td className="py-2 pr-3 text-center">
                        <input
                          type="checkbox"
                          className="h-4 w-4 cursor-pointer accent-[var(--pyre-gold)] disabled:cursor-default"
                          checked={isPaid(row.key)}
                          disabled={!canMarkPaid || row.key in pendingPaid}
                          onChange={(e) => setPaid(row.key, e.target.checked)}
                          aria-label={`Pay period ${row.label} paid`}
                          title={(() => {
                            const paid = paidByPeriod.get(row.key);
                            if (paid) {
                              return `Marked paid by ${paid.paid_by} on ${paid.paid_at.slice(0, 10)}`;
                            }
                            return canMarkPaid ? 'Mark this pay period paid' : 'Not paid yet';
                          })()}
                        />
                      </td>
                    )}
                    {staffColumns.map((s) => {
                      const hours = row.byStaff[s.id] ?? 0;
                      const amount = rowAmounts[row.key]?.byStaff[s.id];
                      const stipend = row.stipendByStaff?.[s.id] ?? 0;
                      const extra = extraPayNote(row.pay?.byStaff[s.id]);
                      return (
                        <td
                          key={s.id}
                          className={`whitespace-nowrap py-2 pr-3 text-right font-mono ${hours === 0 ? 'text-white/25' : ''}`}
                        >
                          {fmtHours(hours)}
                          {stipend > 0 && (
                            <div
                              className="text-xs text-[var(--pyre-gold)]/70"
                              title="Stipend hours included in this cell (recurring weekly, adjustable per week below)"
                            >
                              incl. {fmtHours(stipend)} stipend
                            </div>
                          )}
                          {amount !== undefined && hours > 0 && (
                            <div className="text-xs text-white/40">{fmtMoney(amount)}</div>
                          )}
                          {extra && (
                            <div
                              className="text-xs text-[var(--pyre-gold)]/70"
                              title="Hours paid above the base rate (overtime and special-day pay, set on the schedule settings page)"
                            >
                              incl. {extra}
                            </div>
                          )}
                        </td>
                      );
                    })}
                    {seesEveryone && (
                      <>
                        <td className="whitespace-nowrap py-2 pr-3 text-right font-mono font-bold">
                          {fmtHours(row.total)}
                        </td>
                        {seesPay && (
                          <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-white/60">
                            {fmtMoney(rowAmounts[row.key]?.total ?? 0)}
                          </td>
                        )}
                        <td className="whitespace-nowrap py-2 text-right font-mono text-white/60">
                          {row.founderShare == null
                            ? '—'
                            : `${(row.founderShare * 100).toFixed(0)}%`}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
                <tr>
                  <td
                    className={`whitespace-nowrap py-2 pr-3 font-mono font-bold text-white/70 ${labelColClass}`}
                  >
                    Total
                  </td>
                  {byPeriod && <td />}
                  {staffColumns.map((s) => {
                    const amount = totalAmounts.byStaff[s.id];
                    const extra = extraPayNote(totalPay.byStaff[s.id]);
                    return (
                      <td
                        key={s.id}
                        className="whitespace-nowrap py-2 pr-3 text-right font-mono font-bold"
                      >
                        {fmtHours(totals.byStaff[s.id] ?? 0)}
                        {amount !== undefined && (
                          <div className="text-xs font-normal text-white/40">
                            {fmtMoney(amount)}
                          </div>
                        )}
                        {extra && (
                          <div className="text-xs font-normal text-[var(--pyre-gold)]/70">
                            incl. {extra}
                          </div>
                        )}
                      </td>
                    );
                  })}
                  {seesEveryone && (
                    <>
                      <td className="whitespace-nowrap py-2 pr-3 text-right font-mono font-bold">
                        {fmtHours(totals.total)}
                      </td>
                      {seesPay && (
                        <td className="whitespace-nowrap py-2 pr-3 text-right font-mono font-bold">
                          {fmtMoney(totalAmounts.total)}
                        </td>
                      )}
                      <td />
                    </>
                  )}
                </tr>
              </tbody>
            </table>
          </div>
          {hasPartial && (
            <p className="mt-2 font-mono text-xs text-white/40">
              * the picked range doesn't cover this whole pay period — widen it before paying out.
            </p>
          )}
          {payRulesMissing && (
            <p className="mt-2 font-mono text-xs text-[var(--pyre-gold)]">
              Overtime and special-day pay couldn't be loaded, so amounts are at base rates. Reload
              before paying out.
            </p>
          )}
        </div>
      )}

      {isAdmin && data && (
        <StipendsPanel
          staff={data.staff}
          stipends={data.stipends ?? []}
          overrides={data.stipendOverrides ?? []}
          onChanged={async () => {
            invalidateJson('/api/admin/schedule-board');
            await reload();
          }}
        />
      )}
    </div>
  );
}

/**
 * Admin-only one-week stipend adjustments, kept on the hours report because
 * the weeks are visible here. The recurring stipends themselves (add / edit /
 * end) are managed next to pay rates on /admin/users.
 */
function StipendsPanel({
  staff,
  stipends,
  overrides,
  onChanged,
}: {
  staff: StaffRow[];
  stipends: StaffStipendRow[];
  overrides: StipendOverrideRow[];
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [ovStipendId, setOvStipendId] = useState('');
  const [ovWeek, setOvWeek] = useState(() => weekStartOf(todayLocal()));
  const [ovHours, setOvHours] = useState('');
  const [ovNote, setOvNote] = useState('');

  const nameById = useMemo(() => new Map(staff.map((s) => [s.id, shortNameOf(s)])), [staff]);
  const stipendById = useMemo(() => new Map(stipends.map((s) => [s.id, s])), [stipends]);

  const call = async (method: string, body?: unknown, query = ''): Promise<boolean> => {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/admin/stipends${query}`, {
      method,
      ...(body !== undefined
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
    if (!res.ok) setError(await readError(res));
    await onChanged();
    setBusy(false);
    return res.ok;
  };

  const saveOverride = async (hours: number | null) => {
    const ok = await call('PUT', {
      stipendId: ovStipendId,
      weekStart: ovWeek,
      hours,
      note: ovNote.trim() || null,
    });
    if (ok) {
      setOvHours('');
      setOvNote('');
    }
  };

  const sortedOverrides = [...overrides].sort((a, b) => b.week_start.localeCompare(a.week_start));

  return (
    <div className="space-y-3 rounded border border-white/10 bg-white/[0.03] px-3 py-3">
      <h2 className="font-mono text-xs font-bold uppercase tracking-wide text-white/40">
        Stipend hours
      </h2>
      <p className="font-mono text-xs text-white/40">
        Recurring weekly hours for off-schedule work, paid at the person's hourly rate and included
        in the table above. Add, edit, or end stipends next to pay rates on the{' '}
        <a href="/admin/users" className="underline hover:text-white">
          People page
        </a>
        ; adjust a single week here.
      </p>

      {error && <ErrorBanner mono>{error}</ErrorBanner>}

      {stipends.length === 0 ? (
        <p className="font-mono text-xs text-white/40">No stipends yet.</p>
      ) : (
        <div className="space-y-2">
          <p className="font-mono text-xs text-white/40">
            Replaces the stipend's hours for that week only — set 0 for a skipped week. Clearing
            puts the week back on the recurring amount.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <select
              className={inputClass}
              value={ovStipendId}
              disabled={busy}
              onChange={(e) => setOvStipendId(e.target.value)}
              aria-label="Stipend to adjust"
            >
              <option value="">stipend...</option>
              {stipends.map((s) => (
                <option key={s.id} value={s.id}>
                  {nameById.get(s.staff_id) ?? '?'} — {s.label}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1.5 font-mono text-xs text-white/60">
              week of
              <input
                className={inputClass}
                type="date"
                value={ovWeek}
                disabled={busy}
                onChange={(e) => e.target.value && setOvWeek(weekStartOf(e.target.value))}
                aria-label="Week to adjust"
              />
            </label>
            <label className="flex items-center gap-1.5 font-mono text-xs text-white/60">
              <input
                className={`${inputClass} w-20`}
                type="number"
                min={0}
                max={40}
                step={0.1}
                placeholder="0"
                value={ovHours}
                disabled={busy}
                onChange={(e) => setOvHours(e.target.value)}
                aria-label="Hours for that week"
              />
              h
            </label>
            <input
              className={`${inputClass} w-56`}
              placeholder="note (optional)"
              value={ovNote}
              disabled={busy}
              onChange={(e) => setOvNote(e.target.value)}
              aria-label="Override note"
            />
            <button
              type="button"
              className={buttonClass}
              disabled={busy || !ovStipendId || ovHours.trim() === '' || Number(ovHours) < 0}
              onClick={() => void saveOverride(Number(ovHours))}
            >
              Set week
            </button>
          </div>

          {sortedOverrides.length > 0 && (
            <ul className="space-y-1">
              {sortedOverrides.map((o) => {
                const stipend = stipendById.get(o.stipend_id);
                return (
                  <li
                    key={o.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-white/60"
                  >
                    <span className="text-white/70">{o.week_start}</span>
                    <span>
                      {stipend ? (nameById.get(stipend.staff_id) ?? '?') : '?'} —{' '}
                      {stipend?.label ?? 'deleted stipend'}
                    </span>
                    <span className="text-white/70">
                      {fmtHours(o.hours)}h
                      {stipend ? ` (usually ${fmtHours(stipend.hours_per_week)})` : ''}
                    </span>
                    {o.note && <span className="text-white/40">{o.note}</span>}
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() =>
                        void call('PUT', {
                          stipendId: o.stipend_id,
                          weekStart: o.week_start,
                          hours: null,
                        })
                      }
                    >
                      Clear
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
