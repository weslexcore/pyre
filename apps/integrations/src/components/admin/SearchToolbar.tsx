// The row over a list in the Emails tool: a filter button, the search box and
// the list's own icon buttons. One component, so the box is the same size
// everywhere: a fixed width at the right of the page, and on a phone a line
// shared only with the filter just left of it, the buttons below.

import type { ReactNode } from 'react';
import { inputClass } from '@/components/admin/ui';

export function SearchToolbar({
  filter,
  label,
  value,
  onChange,
  children,
}: {
  filter?: ReactNode;
  /** The placeholder, and the box's name: "Search journeys". */
  label: string;
  value: string;
  onChange: (next: string) => void;
  /** The icon buttons after it. */
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 sm:flex-nowrap">
      <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
        {filter}
        <input
          type="search"
          className={`${inputClass} min-h-[1.875rem] w-full min-w-0 flex-1 appearance-none self-stretch sm:w-96 sm:flex-none !py-0`}
          placeholder={label}
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
      {children}
    </div>
  );
}
