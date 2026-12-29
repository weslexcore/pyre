// Things that happened, from top to bottom: a dot for each, joined by a line,
// with when it did beside it.

import { etStampWithYear } from '@/lib/client/format';

export interface Moment {
  key: string | number;
  label: string;
  /** Null when only that it happened is known. */
  at: string | null;
  /** `next` has yet to happen. */
  tone: 'plain' | 'good' | 'bad' | 'next';
  /** More about it, a line each. */
  notes?: string[];
}

const DOT: Record<Moment['tone'], string> = {
  plain: 'bg-white/45',
  good: 'bg-[var(--pyre-gold)]',
  bad: 'bg-[var(--pyre-red)]',
  next: 'border border-white/45',
};

export function Timeline({
  moments,
  labelClassName = 'w-16 shrink-0',
}: {
  moments: Moment[];
  /** How wide the first column is. */
  labelClassName?: string;
}) {
  return (
    <ol className="mt-2 text-xs">
      {moments.map(({ key, label, at, tone, notes = [] }) => (
        <li key={key} className="group relative flex gap-2.5 pb-2.5 last:pb-0">
          {/* The line down to the next dot. */}
          <span
            aria-hidden="true"
            className="absolute bottom-[-0.25rem] left-[3.5px] top-3 w-px bg-white/20 group-last:hidden"
          />
          <span aria-hidden="true" className={`mt-1 h-2 w-2 shrink-0 rounded-full ${DOT[tone]}`} />
          <span className={`break-words ${labelClassName}`}>
            {label}
            {notes.map((note) => (
              <span key={note} className="mt-0.5 block text-white/45">
                {note}
              </span>
            ))}
          </span>
          <span className="shrink-0 text-white/55">
            {at ? <time dateTime={at}>{etStampWithYear(at)}</time> : 'Time not recorded'}
          </span>
        </li>
      ))}
    </ol>
  );
}
