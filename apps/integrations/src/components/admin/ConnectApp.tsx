// The yes or no on /admin/ask/connect: which app is asking, whose name it
// would act in, what it could do, and where saying yes sends the person. The
// app's name is its own word for itself, so the address it goes back to is
// shown just as plainly.

import { useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { sendJson } from '@/lib/client/api';
import { buttonClass, cardClass, goldButtonClass } from './ui';
import { useHydrated } from './useHydrated';

interface Props {
  /** The page's own query, sent back as it came and checked again. */
  request: Record<string, string>;
  appName: string;
  place: string;
  email: string;
  reads: string[];
  proposes: string[];
}

/** "SOPs, shift notes and the water log." */
function sentence(items: string[]): string {
  if (items.length === 0) return '';
  const text = items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0];
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

export function ConnectApp({ request, appName, place, email, reads, proposes }: Props) {
  const hydrated = useHydrated();
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (decision: 'approve' | 'deny') => {
    setBusy(decision);
    setError(null);
    try {
      const { redirect } = await sendJson<{ redirect: string }>(
        '/api/admin/connected-apps',
        'POST',
        { decision, request }
      );
      window.location.assign(redirect);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not connect the app');
      setBusy(null);
    }
  };

  return (
    <section className={`max-w-xl ${cardClass}`} aria-labelledby="connect-heading">
      <h2 id="connect-heading" className="break-words text-lg text-[var(--pyre-creme)]">
        Connect “{appName}” to Pyre?
      </h2>
      <p className="mt-2 break-words text-sm text-white/70">
        It will act as you ({email}) and see only what you can see. You'll go back to{' '}
        <strong className="text-[var(--pyre-creme)]">{place}</strong>.
      </p>
      <dl className="mt-4 space-y-3 text-sm">
        <div>
          <dt className="text-[var(--pyre-creme)]">It can read</dt>
          <dd className="text-white/60">{sentence(reads) || 'Nothing yet.'}</dd>
        </div>
        {proposes.length > 0 && (
          <div>
            <dt className="text-[var(--pyre-creme)]">It can suggest changes</dt>
            <dd className="text-white/60">
              {sentence(proposes)} Nothing changes until you open its link and press Apply in Pyre.
            </dd>
          </div>
        )}
        <div>
          <dt className="text-[var(--pyre-creme)]">What it reads leaves Pyre</dt>
          <dd className="text-white/60">
            It goes to the company behind the app. Pyre keeps a record of everything the app does as
            you, which you and admins can see.
          </dd>
        </div>
      </dl>
      <p className="mt-4 text-sm text-[var(--pyre-gold)]">
        Only connect it if you just added Pyre to an app yourself. If someone sent you this link,
        cancel.
      </p>
      {error && (
        <div className="mt-3">
          <ErrorBanner>{error}</ErrorBanner>
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          className={goldButtonClass}
          disabled={!hydrated || busy !== null}
          onClick={() => void decide('approve')}
        >
          {busy === 'approve' ? 'Connecting' : 'Connect'}
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={!hydrated || busy !== null}
          onClick={() => void decide('deny')}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}
