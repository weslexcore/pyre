// The row over a list (the Emails tool, Pyre Agent's routines and artifacts):
// a filter button, the search box and the list's own icon buttons, after the
// page's back link when it has one. One component, so the box is the same size
// everywhere: a fixed width at the right of the page, and on a phone a line
// shared only with the filter just left of it, the buttons below.

import type { ReactNode } from 'react';
import { inputClass } from '@/components/admin/ui';

export function SearchToolbar({
  back,
  filter,
  label,
  value,
  onChange,
  summary,
  children,
}: {
  /** The page's BackLink, at the left; on a phone, on the buttons' line above the search. */
  back?: ReactNode;
  filter?: ReactNode;
  /** The placeholder, and the box's name: "Search journeys". */
  label: string;
  value: string;
  onChange: (next: string) => void;
  /** What the list shows now, at the left; on a phone, beside the buttons. */
  summary?: ReactNode;
  /** The icon buttons after it. */
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 sm:flex-nowrap">
      {back && <div className="mr-auto flex shrink-0">{back}</div>}
      {summary && (
        <div className="order-1 min-w-0 flex-1 break-words text-xs text-white/45 sm:order-none">
          {summary}
        </div>
      )}
      <div
        className={`flex w-full min-w-0 items-center gap-2 sm:w-auto ${
          back ? 'order-3 sm:order-none' : 'sm:shrink-0'
        }`}
      >
        {filter}
        <input
          type="search"
          className={`${inputClass} min-h-[1.875rem] w-full min-w-0 flex-1 appearance-none self-stretch sm:w-96 ${
            back ? 'sm:flex-initial' : 'sm:flex-none'
          } !py-0`}
          placeholder={label}
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
      <div className="order-2 flex shrink-0 items-center gap-2 sm:order-none">{children}</div>
    </div>
  );
}
