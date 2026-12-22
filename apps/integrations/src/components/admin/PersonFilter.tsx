// The people filter, wherever a page can be narrowed to some of the team: the
// schedule, shift notes, boards, tasks, goals, checklist runs, the question
// log. A chip showing who is picked by their photo, and a list to tick them
// in. An empty selection means everyone: it only narrows, never hides it all.

import type { StaffRow } from '@/lib/db';
import { shortNameOf } from '@/lib/staff/name';
import { ChevronDownIcon, PeopleIcon } from './ChatIcons';
import { FilterMultiSelect } from './FilterMultiSelect';
import { StaffAvatar } from './StaffAvatar';
import { filterChipClass } from './scheduleUi';

export interface FilterPerson {
  /** What the page filters on: a staff id or an email. */
  value: string;
  name: string;
  /** Finds their photo; without it, pass their staff row. */
  email?: string | null;
  staff?: Pick<StaffRow, 'id' | 'avatar_path' | 'avatar_color'> | null;
  /** Not a person but the lack of one ("Unassigned"). */
  nobody?: boolean;
}

/** The people on the schedule, by staff id, the person looking at it first. */
export const staffAsPeople = (
  staff: readonly StaffRow[],
  selfId: string | null | undefined
): FilterPerson[] =>
  staff
    .filter((s) => s.active)
    .sort((a, b) => Number(b.id === selfId) - Number(a.id === selfId))
    .map((s) => ({ value: s.id, name: shortNameOf(s), email: s.email, staff: s }));

/** People a page knows by email, named by `nameOf`. */
export const emailsAsPeople = (
  emails: readonly string[],
  nameOf: (email: string) => string
): FilterPerson[] => emails.map((email) => ({ value: email, name: nameOf(email), email }));

/** The entry for work nobody is on. */
export const UNASSIGNED: FilterPerson = { value: 'none', name: 'Unassigned', nobody: true };

/** Whether work done by `emails` passes a filter that offers Unassigned. */
export const matchesOwners = (selected: ReadonlySet<string>, emails: readonly string[]): boolean =>
  selected.size === 0 ||
  (emails.length === 0
    ? selected.has(UNASSIGNED.value)
    : emails.some((email) => selected.has(email)));

/** How many badges the chip shows before it only counts. */
const MAX_BADGES = 3;

function Badge({ person, ring = false }: { person: FilterPerson; ring?: boolean }) {
  return person.nobody ? (
    <span
      aria-hidden="true"
      className="inline-block h-5 w-5 shrink-0 rounded-full border border-dashed border-white/40"
    />
  ) : (
    <StaffAvatar email={person.email} staff={person.staff} name={person.name} ring={ring} />
  );
}

export function PersonFilter({
  people,
  selected,
  onChange,
  className = '',
}: {
  people: readonly FilterPerson[];
  selected: ReadonlySet<string>;
  onChange: (next: ReadonlySet<string>) => void;
  /** Extra classes for the chip, such as a height to match its row. */
  className?: string;
}) {
  const picked = people.filter((p) => selected.has(p.value));
  const label =
    selected.size === 0
      ? 'Everyone'
      : selected.size === 1
        ? (picked[0]?.name ?? '1 person')
        : `${selected.size} ${picked.some((p) => p.nobody) ? 'picked' : 'people'}`;

  return (
    <FilterMultiSelect
      placeholder="Person"
      options={people.map((p) => ({ value: p.value, label: p.name, icon: <Badge person={p} /> }))}
      selected={selected}
      onChange={onChange}
      buttonClassName={`${filterChipClass(selected.size > 0)} inline-flex max-w-full items-center gap-1.5 whitespace-nowrap ${className}`}
      title={picked.length > 0 ? picked.map((p) => p.name).join(', ') : 'Show only some people'}
      renderLabel={() => (
        <>
          {/* Pulled in, so a photo doesn't make the chip taller than its neighbours. */}
          <span className="-my-1 inline-flex shrink-0 items-center -space-x-1">
            {picked.length === 0 ? (
              <PeopleIcon />
            ) : (
              picked
                .slice(0, MAX_BADGES)
                .map((p) => <Badge key={p.value} person={p} ring={picked.length > 1} />)
            )}
          </span>
          <span className="truncate">{label}</span>
          <ChevronDownIcon className="h-3 w-3 shrink-0" />
        </>
      )}
      clearLabel="Show everyone"
      emptyLabel="Nobody to pick yet."
      panelClassName="min-w-[200px]"
    />
  );
}
