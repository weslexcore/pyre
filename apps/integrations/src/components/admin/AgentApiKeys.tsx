// API keys, on Pyre Agent settings (/admin/ask/settings), for admins only:
// what Pyre Agent uses to read other services for them, Stripe to begin with
// (/api/admin/agent-api-keys, lib/pyre-agent/api-keys). A key is pasted in,
// checked with its service and saved for everyone; after that only its hint
// is ever shown. Replacing one is pasting another.

import { useEffect, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { sendJson } from '@/lib/client/api';
import type { ApiKeyView } from '@/lib/pyre-agent/api-keys';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { buttonClass, compactInputClass, goldButtonClass } from './ui';

const API = '/api/admin/agent-api-keys';

interface Answer {
  keys: ApiKeyView[];
  people: PeopleNames;
  warning?: string | null;
}

/** What just happened, and anything to know about it. */
interface Notice {
  done: string;
  warning?: string | null;
}

function status(key: ApiKeyView, people: PeopleNames): string {
  if (key.source === 'none') return 'Not set';
  if (key.source === 'env') return 'From the environment variable; a key saved here replaces it';
  const when = key.updatedAt
    ? new Date(key.updatedAt).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : '';
  return `Set by ${personName(key.updatedBy ?? '', people)}${when ? `, ${when}` : ''}`;
}

export function AgentApiKeys() {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    sendJson<Answer>(API, 'GET')
      .then((body) => live && setAnswer(body))
      .catch((e) => live && setError(e instanceof Error ? e.message : 'Could not load API keys'));
    return () => {
      live = false;
    };
  }, []);

  // The answer comes after the page, so a link here (#api-keys, from the
  // agent) would land above it once the sections before it load.
  useEffect(() => {
    if (answer && window.location.hash === '#api-keys') {
      document.getElementById('api-keys')?.scrollIntoView();
    }
  }, [answer]);

  return (
    <section
      id="api-keys"
      aria-labelledby="api-keys-heading"
      className="scroll-mt-20 rounded border border-white/10 bg-white/[0.03] p-4"
    >
      <h2
        id="api-keys-heading"
        className="font-mono text-xs uppercase tracking-wide text-[var(--pyre-gold)]"
      >
        API keys
      </h2>
      <p className="mt-1 text-xs text-white/50">
        What Pyre Agent uses to read other services. Only admins see this, and a key applies to
        everyone. Keys are stored encrypted and never shown again after you save them.
      </p>
      {error && (
        <div className="mt-3">
          <ErrorBanner>{error}</ErrorBanner>
        </div>
      )}
      {!answer ? (
        !error && <p className="mt-4 text-xs text-white/40">Loading</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {answer.keys.map((key) => (
            <ApiKeyItem key={key.name} item={key} people={answer.people} onChange={setAnswer} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ApiKeyItem({
  item,
  people,
  onChange,
}: {
  item: ApiKeyView;
  people: PeopleNames;
  onChange: (answer: Answer) => void;
}) {
  const [draft, setDraft] = useState('');
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const field = `api-key-${item.name}`;

  const run = async (kind: 'save' | 'remove', work: () => Promise<Notice>) => {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      setNotice(await work());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run('save', async () => {
      const body = await sendJson<Answer>(API, 'PUT', { name: item.name, value: draft });
      setDraft('');
      onChange(body);
      return { done: `Saved. ${item.label} accepts this key.`, warning: body.warning };
    });

  const remove = () =>
    run('remove', async () => {
      const body = await sendJson<Answer>(`${API}?name=${item.name}`, 'DELETE');
      setRemoving(false);
      onChange(body);
      const now = body.keys.find((key) => key.name === item.name);
      return {
        done:
          now?.source === 'env'
            ? 'Removed. The environment variable is used again.'
            : 'Removed. This can take 30 seconds to apply everywhere.',
      };
    });

  return (
    <li className="rounded border border-white/10 p-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm text-[var(--pyre-creme)]">
            {item.label}
            {item.hint && (
              <span className="ml-2 break-all font-mono text-xs text-white/60">{item.hint}</span>
            )}
          </h3>
          <p className="mt-0.5 text-xs text-white/50">{item.description}</p>
          <p className="mt-1 font-mono text-[10px] uppercase tracking-wide text-white/40">
            {status(item, people)}
          </p>
        </div>
        {item.source === 'saved' &&
          (removing ? (
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-xs text-white/60">Remove this key?</span>
              <button
                type="button"
                className={buttonClass}
                disabled={busy !== null}
                onClick={() => void remove()}
              >
                Remove
              </button>
              <button
                type="button"
                className={buttonClass}
                disabled={busy !== null}
                onClick={() => setRemoving(false)}
              >
                Keep
              </button>
            </div>
          ) : (
            <button
              type="button"
              className={`${buttonClass} shrink-0 self-start`}
              disabled={busy !== null}
              aria-label={`Remove the ${item.label} key`}
              onClick={() => setRemoving(true)}
            >
              Remove
            </button>
          ))}
      </div>
      <form
        className="mt-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label htmlFor={field} className="block text-xs text-white/60">
          {item.source === 'saved' ? `Replace the ${item.label} key` : `Add a ${item.label} key`}
        </label>
        <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
          <input
            id={field}
            type="password"
            value={draft}
            placeholder={item.placeholder}
            autoComplete="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            aria-describedby={`${field}-help`}
            onChange={(event) => setDraft(event.target.value)}
            className={`${compactInputClass} w-full flex-1 font-mono`}
          />
          <button
            type="submit"
            className={`${goldButtonClass} shrink-0`}
            disabled={busy !== null || !draft.trim()}
          >
            {busy === 'save' ? 'Checking' : 'Save'}
          </button>
        </div>
        <p id={`${field}-help`} className="mt-1.5 text-xs text-white/40">
          {item.help}{' '}
          <a
            href={item.link.href}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--pyre-gold)] underline underline-offset-2"
          >
            {item.link.label}
          </a>
        </p>
      </form>
      <div aria-live="polite">
        {notice && <p className="mt-2 text-xs text-[var(--pyre-sage)]">{notice.done}</p>}
        {notice?.warning && (
          <p className="mt-1 text-xs text-[var(--pyre-gold)]">{notice.warning}</p>
        )}
      </div>
      {error && (
        <div className="mt-2">
          <ErrorBanner>{error}</ErrorBanner>
        </div>
      )}
    </li>
  );
}
