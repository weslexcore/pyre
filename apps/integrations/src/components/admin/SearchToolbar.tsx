// The row over a list in the Emails tool: a filter button, the search box and
// the list's own icon buttons. One component, so the box is the same size
// everywhere: a fixed width at the right of the page, and on a phone a line of
// its own, whatever buttons share the row.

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
      {filter && <div className="mr-auto flex sm:mr-0">{filter}</div>}
      <input
        type="search"
        className={`${inputClass} order-first min-h-[1.875rem] w-full min-w-0 appearance-none sm:order-none sm:w-96 sm:self-stretch !py-0`}
        placeholder={label}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {children}
    </div>
  );
}
