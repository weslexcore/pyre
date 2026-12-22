// Which of a list to show, behind an icon button beside its search: a menu of
// choices, each with how many it holds. The button is gold while it is on
// anything but the usual one.

import { useCallback, useRef, useState } from 'react';
import { useDismiss } from '@/lib/client/useDismiss';
import { FilterIcon } from './ChatIcons';
import { IconTip } from './IconTip';
import { iconButtonClass } from './ui';

export interface FilterOption<T extends string> {
  value: T;
  label: string;
  count: number;
}

export function FilterMenu<T extends string>({
  options,
  value,
  usual,
  onChange,
}: {
  options: FilterOption<T>[];
  value: T;
  /** What the list shows to start with. */
  usual: T;
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(root, open, close);
  const label = `Filter: ${options.find((option) => option.value === value)?.label ?? ''}`;
  return (
    <div ref={root} className="relative flex">
      <IconTip label={label} off={open}>
        <button
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          className={`${iconButtonClass} ${
            value === usual ? '' : '!border-[var(--pyre-gold)]/50 !text-[var(--pyre-gold)]'
          }`}
          onClick={() => setOpen((now) => !now)}
        >
          <FilterIcon />
        </button>
      </IconTip>
      {open && (
        <div
          role="menu"
          aria-label="Show"
          className="absolute top-full left-0 z-20 mt-1 w-48 overflow-hidden rounded border border-white/15 bg-[var(--pyre-black)] py-1 shadow-xl shadow-black/60"
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={value === option.value}
              className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-white/5 ${
                value === option.value ? 'text-[var(--pyre-gold)]' : 'text-[var(--pyre-creme)]'
              }`}
              onClick={() => {
                onChange(option.value);
                setOpen(false);
              }}
            >
              {option.label}
              <span className="font-mono text-xs text-white/45">
                {option.count.toLocaleString('en-US')}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
