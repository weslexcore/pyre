// One KPI on a board's goal: the meter, the numbers behind it, and the
// inline "update value" that is the whole point of the row.
//
// Two levels of hands on it. Whoever can open the board may type in the
// measurement (canMeasure) — the community manager on the rental pipeline
// knows how many rentals were booked. Editing the definition or removing the
// KPI is reshaping the goal, which is the whole tool's (canManage).

import { EditIcon, TrashIcon } from '@/components/admin/ChatIcons';
import { iconButtonClass } from '@/components/admin/ui';
import type { GoalKpiRow } from '@/lib/db';
import { formatKpiValue } from '@/lib/goals/kpis';
import { KPI_DIRECTION_LABELS } from '@/lib/goals/types';
import { KpiMeter } from '../goalsUi';
import { KpiMeasureForm } from './KpiMeasureForm';

export function KpiRow({
  kpi,
  nowIso,
  busy = false,
  canManage = false,
  canMeasure = false,
  onMeasure,
  onEdit,
  onRemove,
}: {
  kpi: GoalKpiRow;
  nowIso: string;
  busy?: boolean;
  canManage?: boolean;
  canMeasure?: boolean;
  onMeasure: (value: number | null) => Promise<void>;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <li className="min-w-0 rounded border border-white/10 bg-white/[0.03] p-3">
      <KpiMeter kpi={kpi} nowIso={nowIso} />

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-white/35">
          {KPI_DIRECTION_LABELS[kpi.direction]} {formatKpiValue(kpi.target_value, kpi.unit)}
          {kpi.start_value !== null && ` · from ${formatKpiValue(kpi.start_value, kpi.unit)}`}
        </span>
        {canManage && (
          <span className="flex gap-2">
            <button
              type="button"
              className={`${iconButtonClass}`}
              aria-label="Edit"
              title="Edit"
              disabled={busy}
              onClick={onEdit}
            >
              <EditIcon />
            </button>
            <button
              type="button"
              className={`${iconButtonClass} hover:!border-[var(--pyre-red)]/60 hover:!text-[var(--pyre-red)]`}
              aria-label="Remove"
              title="Remove"
              disabled={busy}
              onClick={onRemove}
            >
              <TrashIcon />
            </button>
          </span>
        )}
      </div>

      {canMeasure && (
        <div className="mt-2">
          <KpiMeasureForm kpi={kpi} busy={busy} onMeasure={onMeasure} />
        </div>
      )}
    </li>
  );
}
