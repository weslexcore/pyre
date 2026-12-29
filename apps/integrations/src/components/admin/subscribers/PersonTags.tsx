// Someone's tags: Momence's, which are changed there, and our own.

import { useState } from 'react';
import { CloseIcon } from '@/components/admin/ChatIcons';
import { IconTip } from '@/components/admin/IconTip';
import { sendJson } from '@/lib/client/api';
import { TAGS_API, TagForm } from './TagForm';

const chip =
  'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs break-words';

export function PersonTags({
  subscriberId,
  momence,
  own,
  onChanged,
}: {
  /** Null for someone off the list, who can't be tagged. */
  subscriberId: string | null;
  momence: string[];
  own: string[];
  onChanged: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (what: { add?: string[]; remove?: string[] }) => {
    setBusy(true);
    setError(null);
    try {
      await sendJson(TAGS_API, 'PATCH', { ids: [subscriberId], ...what });
      await onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!subscriberId && momence.length === 0) return '-';
  return (
    <div className="flex flex-col gap-2">
      {momence.length + own.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {momence.map((tag) => (
            <li key={`momence-${tag}`}>
              <IconTip label="From Momence" className="max-w-full">
                <span className={`${chip} border-white/15 text-white/60`}>{tag}</span>
              </IconTip>
            </li>
          ))}
          {own.map((tag) => (
            <li key={`own-${tag}`} className={`${chip} border-[var(--pyre-gold)]/40`}>
              {tag}
              <button
                type="button"
                aria-label={`Remove tag ${tag}`}
                title="Remove"
                className="-mr-1 rounded-full p-1 text-white/50 hover:text-white disabled:opacity-40"
                disabled={busy}
                onClick={() => void change({ remove: [tag] })}
              >
                <CloseIcon className="h-2.5 w-2.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {subscriberId && <TagForm busy={busy} onAdd={(tag) => change({ add: [tag] })} />}
      {error && (
        <p role="alert" className="text-xs text-[var(--pyre-red)]">
          {error}
        </p>
      )}
    </div>
  );
}
