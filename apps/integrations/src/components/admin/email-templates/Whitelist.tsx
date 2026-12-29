// Who gets every email, live or not: the addresses set for the app, which only
// change there, and the ones added here. Folded away under the templates.

import { type FormEvent, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from '@/components/admin/ChatIcons';
import {
  buttonClass,
  compactInputClass,
  sectionHeading,
} from '@/components/admin/journeys/journeyUi';
import type { TemplateListResponse } from '@/lib/email/templates/api-types';

export function Whitelist({
  entries,
  disabled,
  onChange,
}: {
  entries: TemplateListResponse['whitelist'];
  disabled: boolean;
  /** Resolves true once saved. */
  onChange: (action: 'add-whitelist' | 'remove-whitelist', email: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (await onChange('add-whitelist', email.trim())) setEmail('');
  };

  return (
    <section className="flex flex-col gap-3 border-t border-white/10 pt-4">
      <button
        type="button"
        className={`${sectionHeading} inline-flex items-center gap-1.5 self-start hover:text-white/70`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
        Whitelist ({entries.length})
      </button>
      {open && (
        <>
          <p className="text-sm text-white/60">
            These addresses get every email, live or gated. A gated email goes to nobody else.
          </p>
          <ul className="flex flex-wrap gap-1.5">
            {entries.map((entry) => (
              <li
                key={entry.email}
                className="flex max-w-full items-center gap-1.5 rounded-full border border-white/15 px-2.5 py-1 font-mono text-[11px] text-white/70"
              >
                <span className="truncate">{entry.email}</span>
                {entry.source === 'env' ? (
                  <span className="text-white/35" title="Set for the app; it can't be removed here">
                    fixed
                  </span>
                ) : (
                  <button
                    type="button"
                    className="text-white/45 hover:text-[var(--pyre-red)] disabled:opacity-40"
                    aria-label={`Remove ${entry.email} from the whitelist`}
                    disabled={disabled}
                    onClick={() => void onChange('remove-whitelist', entry.email)}
                  >
                    ×
                  </button>
                )}
              </li>
            ))}
          </ul>
          <form className="flex max-w-sm gap-1.5" onSubmit={(event) => void add(event)}>
            <input
              type="email"
              required
              className={`${compactInputClass} min-w-0 flex-1`}
              aria-label="Add an address to the whitelist"
              placeholder="name@example.com"
              value={email}
              disabled={disabled}
              onChange={(e) => setEmail(e.target.value)}
            />
            <button type="submit" className={buttonClass} disabled={disabled}>
              Add
            </button>
          </form>
        </>
      )}
    </section>
  );
}
