// The order a shift's people are listed in on the schedule board: the order
// they were put on the shift. It depends on nothing a later edit touches, so
// changing someone's hours, duties or note leaves every name where it was,
// and a person who's added goes last.
//
// Rows written together (an agent's draft, a copied week) share a
// created_at, so those fall back to the person's name, then the row id — the
// same crew comes back in the same order when a draft is revised.

export interface OrderedAssignment {
  id: string;
  staff_id: string;
  created_at: string;
}

export function orderAssignments<T extends OrderedAssignment>(
  rows: readonly T[],
  nameOf: (staffId: string) => string
): T[] {
  return [...rows].sort((a, b) => {
    // Timestamps come back in one format, but compare them as times anyway.
    const at = Date.parse(a.created_at) - Date.parse(b.created_at);
    if (at) return at;
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
    return (
      nameOf(a.staff_id).localeCompare(nameOf(b.staff_id)) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  });
}
