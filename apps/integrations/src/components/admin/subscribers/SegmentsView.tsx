// The Segments view of Emails (/admin/segments): every segment of the mailing
// list, the rules it goes by and how many people that is now. Made and edited
// here; the people in one are shown on the Subscribers view.

import { useState } from 'react';
import { EditIcon, PlusIcon, TrashIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import { cardClass, iconButtonClass } from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import type { SegmentDto } from '@/lib/email/newsletter/api-types';
import { describeSegmentRules } from '@/lib/email/newsletter/segment-rules';
import { SegmentDialog } from './SegmentDialog';

const API = '/api/admin/subscribers';

const people = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'}`;

export function SegmentsView() {
  const { data, error, reload } = useCachedJson<{ segments: SegmentDto[] }>(`${API}/segments`);
  const [dialog, setDialog] = useState<{ segment: SegmentDto | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  /** The lists that show segments, afresh. */
  const refresh = async () => {
    invalidateJson(API);
    invalidateJson('/api/admin/newsletters');
    await reload();
  };

  const remove = async (segment: SegmentDto) => {
    if (!window.confirm(`Delete the segment "${segment.name}"? Nobody is unsubscribed.`)) return;
    setBusy(true);
    setActionError(null);
    setNotice('');
    try {
      await sendJson(`${API}/segments?id=${segment.id}`, 'DELETE');
      setNotice(`Deleted ${segment.name}.`);
      await refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <p role="status" className="text-xs text-white/45">
          {notice}
        </p>
        <IconTip label="New segment">
          <button
            type="button"
            className={`${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`}
            aria-label="New segment"
            onClick={() => setDialog({ segment: null })}
          >
            <PlusIcon />
          </button>
        </IconTip>
      </div>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {actionError && <ErrorBanner>{actionError}</ErrorBanner>}
      {!data && !error && <p className="text-sm text-white/50">Loading segments...</p>}
      {data?.segments.length === 0 && (
        <p className="rounded border border-dashed border-white/15 p-6 text-center text-sm text-white/50">
          No segments yet. Create the first one.
        </p>
      )}
      {data && data.segments.length > 0 && (
        <ul aria-label="Segments" className="flex flex-col gap-2">
          {data.segments.map((segment) => (
            <li
              key={segment.id}
              className={`${cardClass} flex flex-wrap items-start justify-between gap-3`}
            >
              <div className="min-w-0 flex-1 text-sm">
                <h2 className="break-words font-medium">{segment.name}</h2>
                <ul className="break-words text-white/60">
                  {describeSegmentRules(segment.rules).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                  {segment.addedByHand > 0 && <li>{people(segment.addedByHand)} added by hand</li>}
                </ul>
                <p className="mt-1 text-xs text-white/45">
                  <a
                    href={`/admin/subscribers?segment=${segment.id}`}
                    aria-label={`${people(segment.subscribers)} in ${segment.name}`}
                    className="text-[var(--pyre-gold)] underline-offset-2 hover:underline"
                  >
                    {people(segment.subscribers)}
                  </a>
                  , {segment.reachable.toLocaleString('en-US')} can be emailed
                </p>
              </div>
              <div className="flex gap-2">
                <IconTip label="Edit segment">
                  <button
                    type="button"
                    className={iconButtonClass}
                    aria-label={`Edit ${segment.name}`}
                    disabled={busy}
                    onClick={() => setDialog({ segment })}
                  >
                    <EditIcon />
                  </button>
                </IconTip>
                <IconTip label="Delete segment">
                  <button
                    type="button"
                    className={iconButtonClass}
                    aria-label={`Delete ${segment.name}`}
                    disabled={busy}
                    onClick={() => void remove(segment)}
                  >
                    <TrashIcon />
                  </button>
                </IconTip>
              </div>
            </li>
          ))}
        </ul>
      )}
      {dialog && (
        <SegmentDialog
          segment={dialog.segment}
          subscriberIds={[]}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            setActionError(null);
            setNotice('');
            void refresh();
          }}
        />
      )}
    </div>
  );
}
