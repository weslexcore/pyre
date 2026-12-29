// Whose shifts the schedule shows, on the board and the month calendar: a set
// of staff ids, empty for everyone. Someone who narrows it to just themselves
// finds it that way next time, on either tab; any other pick lasts the visit.

import { useCallback, useMemo, useState } from 'react';

const ONLY_ME_KEY = 'pyre-schedule-my-shifts';

const readOnlyMe = (): boolean => {
  try {
    return localStorage.getItem(ONLY_ME_KEY) === '1';
  } catch {
    return false;
  }
};

const writeOnlyMe = (on: boolean): void => {
  try {
    localStorage.setItem(ONLY_ME_KEY, on ? '1' : '0');
  } catch {
    // Private mode etc.: the filter still works for the visit.
  }
};

export function useScheduleFilter(
  /** The viewer's own staff id, once the board has said. */
  selfId: string | null,
  /** A link asked for only the viewer's shifts (`?mine=1`). */
  linkedToMe = false
) {
  const [onlyMe] = useState(readOnlyMe);
  // Null until someone picks, or a link names people.
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);

  const filter = useMemo<ReadonlySet<string>>(
    () => picked ?? new Set((onlyMe || linkedToMe) && selfId ? [selfId] : []),
    [picked, onlyMe, linkedToMe, selfId]
  );

  /** The viewer's own pick, remembered when it is only themselves. */
  const pick = useCallback(
    (next: ReadonlySet<string>) => {
      setPicked(next);
      writeOnlyMe(selfId !== null && next.size === 1 && next.has(selfId));
    },
    [selfId]
  );

  /** A link's pick: for this visit, leaving what is remembered alone. */
  return { filter, pick, showLinked: setPicked };
}
