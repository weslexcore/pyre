// Sharing a Pyre Agent conversation, from the chat's top bar: a button that
// says whether it is shared, and the panel it opens. Its owner ticks the
// people to share it with (the page's other holders); someone it was shared
// with sees who is in it and can leave. The route does the checking
// (/api/admin/knowledge-history, actions share / unshare / leave).

import { useRef, useState } from 'react';
import { sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import { useDismiss } from '@/lib/client/useDismiss';
import type { ConversationSharing } from '@/lib/knowledge/history';
import { PeopleIcon } from './ChatIcons';

const HISTORY_URL = '/api/admin/knowledge-history';

interface Person {
  email: string;
  name: string;
}

/** A person as the chat names them: their name when the list has it. */
export function personLabel(email: string, people: readonly Person[] | undefined): string {
  return people?.find((person) => person.email === email)?.name || email;
}

/** The page's other holders, for naming people and picking them. */
export function useChatPeople(enabled: boolean): Person[] | undefined {
  const { data } = useCachedJson<{ people: Person[] }>(enabled ? `${HISTORY_URL}?people=1` : null);
  return data?.people;
}

interface Props {
  /** The conversation on screen. */
  sessionId: string;
  sharing: ConversationSharing;
  people: Person[] | undefined;
  /** Its owner changed who it is shared with. */
  onChange: (sharedWith: string[]) => void;
  /** The caller left a conversation that was shared with them. */
  onLeft: () => void;
}

export function ShareConversation({ sessionId, sharing, people, onChange, onLeft }: Props) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useDismiss(rootRef, open, () => setOpen(false));

  const owner = sharing.role === 'owner';
  const shared = sharing.with.length > 0;
  const label = shared
    ? `Shared with ${sharing.with.length} ${sharing.with.length === 1 ? 'person' : 'people'}`
    : 'Share this conversation';

  const toggle = async (email: string, on: boolean) => {
    setSaving(email);
    setError(null);
    try {
      const result = await sendJson<{ with: string[] }>(HISTORY_URL, 'POST', {
        sessionId,
        action: on ? 'share' : 'unshare',
        email,
      });
      onChange(result.with);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change who it is shared with');
    } finally {
      setSaving(null);
    }
  };

  const leave = async () => {
    if (!window.confirm('Leave this conversation? It goes from your history.')) return;
    setSaving('leave');
    setError(null);
    try {
      await sendJson(HISTORY_URL, 'POST', { sessionId, action: 'leave' });
      setOpen(false);
      onLeft();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not leave the conversation');
    } finally {
      setSaving(null);
    }
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`rounded border p-1.5 transition-colors hover:border-white/30 hover:text-white ${
          shared || !owner
            ? 'border-[var(--pyre-gold)]/40 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)]'
            : 'border-white/10 bg-white/5 text-white/70'
        }`}
        onClick={() => setOpen((was) => !was)}
      >
        <PeopleIcon />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Share this conversation"
          className="absolute right-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-1.5rem)] rounded-lg border border-white/15 bg-[var(--pyre-black)] p-3 shadow-xl shadow-black/60"
        >
          {owner ? (
            <>
              <p className="text-xs text-white/60">
                People you add can read this conversation and ask in it, live. Everything already in
                it is theirs to read; what each person asks is answered with their own access.
              </p>
              {people === undefined ? (
                <p className="mt-3 text-xs text-white/40">Loading people</p>
              ) : people.length === 0 ? (
                <p className="mt-3 text-xs text-white/40">Nobody else can use Pyre Agent yet.</p>
              ) : (
                <ul className="mt-3 max-h-64 space-y-1 overflow-y-auto">
                  {people.map((person) => (
                    <li key={person.email}>
                      <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm text-[var(--pyre-creme)] hover:bg-white/5">
                        <input
                          type="checkbox"
                          className="accent-[var(--pyre-gold)]"
                          checked={sharing.with.includes(person.email)}
                          disabled={saving !== null}
                          onChange={(event) => void toggle(person.email, event.target.checked)}
                        />
                        <span className="min-w-0 truncate">{person.name || person.email}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <>
              <p className="text-xs text-white/60">
                {personLabel(sharing.owner, people)} shared this conversation with you. What you ask
                here is answered with your own access.
              </p>
              <ul className="mt-3 space-y-1 text-sm text-[var(--pyre-creme)]">
                {[sharing.owner, ...sharing.with].map((email) => (
                  <li key={email} className="truncate">
                    {email === sharing.me ? 'You' : personLabel(email, people)}
                    {email === sharing.owner && <span className="text-white/40"> (owner)</span>}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="mt-3 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-red)] hover:underline disabled:opacity-40"
                disabled={saving !== null}
                onClick={() => void leave()}
              >
                Leave conversation
              </button>
            </>
          )}
          {error && (
            <p role="alert" className="mt-2 text-xs text-[var(--pyre-red)]">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
