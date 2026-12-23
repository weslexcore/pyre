// The kinds of change Pyre Agent can propose, under the page each belongs to,
// with a box to tick beside each: what always asks (./AgentApprovals), and what
// a routine may do on its own (./RoutineForm).

import {
  ACTION_KIND_DESCRIPTIONS,
  ACTION_KIND_LABELS,
  type ActionKind,
  BOARD_ACTION_KINDS,
  INVENTORY_ACTION_KINDS,
  JOURNEY_ACTION_KINDS,
  MEMORY_ACTION_KINDS,
  NEWSLETTER_ACTION_KINDS,
  SUBSCRIBER_ACTION_KINDS,
  TEMPLATE_ACTION_KINDS,
} from '@/lib/pyre-agent/types';

const GROUPS: { label: string; has: (kind: ActionKind) => boolean }[] = [
  { label: 'Boards', has: (kind) => BOARD_ACTION_KINDS.includes(kind) },
  { label: 'Inventory', has: (kind) => INVENTORY_ACTION_KINDS.includes(kind) },
  {
    label: 'Schedule',
    has: (kind) =>
      !BOARD_ACTION_KINDS.includes(kind) &&
      !INVENTORY_ACTION_KINDS.includes(kind) &&
      !NEWSLETTER_ACTION_KINDS.includes(kind) &&
      !JOURNEY_ACTION_KINDS.includes(kind) &&
      !TEMPLATE_ACTION_KINDS.includes(kind) &&
      !SUBSCRIBER_ACTION_KINDS.includes(kind) &&
      !MEMORY_ACTION_KINDS.includes(kind),
  },
  { label: 'Newsletters', has: (kind) => NEWSLETTER_ACTION_KINDS.includes(kind) },
  { label: 'Journeys', has: (kind) => JOURNEY_ACTION_KINDS.includes(kind) },
  { label: 'Email templates', has: (kind) => TEMPLATE_ACTION_KINDS.includes(kind) },
  { label: 'Subscribers', has: (kind) => SUBSCRIBER_ACTION_KINDS.includes(kind) },
  { label: 'Memory', has: (kind) => MEMORY_ACTION_KINDS.includes(kind) },
];

export function ActionKindList({
  kinds,
  checked,
  onToggle,
}: {
  /** The kinds to list: those the person's pages allow. */
  kinds: readonly ActionKind[];
  checked: (kind: ActionKind) => boolean;
  onToggle: (kind: ActionKind, on: boolean) => void;
}) {
  return (
    <div className="mt-3 space-y-4">
      {GROUPS.map((group) => {
        const mine = kinds.filter(group.has);
        if (mine.length === 0) return null;
        return (
          <div key={group.label}>
            <h3 className="font-mono text-[10px] uppercase tracking-wide text-white/40">
              {group.label}
            </h3>
            <ul className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
              {mine.map((kind) => (
                <li key={kind}>
                  <CheckRow
                    label={ACTION_KIND_LABELS[kind]}
                    hint={ACTION_KIND_DESCRIPTIONS[kind]}
                    checked={checked(kind)}
                    onChange={(on) => onToggle(kind, on)}
                  />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/** A box or a radio button with what it does under its name. */
export function CheckRow({
  label,
  hint,
  checked,
  onChange,
  radio,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  /** The radio group's name; absent for a checkbox. */
  radio?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded px-1.5 py-1 hover:bg-white/5">
      <input
        type={radio ? 'radio' : 'checkbox'}
        name={radio}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-[var(--pyre-gold)]"
      />
      <span className="min-w-0">
        <span className="block text-sm text-[var(--pyre-creme)]">{label}</span>
        <span className="block text-xs text-white/50">{hint}</span>
      </span>
    </label>
  );
}
