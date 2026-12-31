// What a person does with an artifact, wherever it is drawn (the chat's
// card, the side panel, the full page): its owner keeps it and shares it;
// anyone refreshes its data or prints it. Sharing is with named people who hold Pyre
// Agent, or with everyone who does. The route does the checking
// (/api/admin/agent-artifacts).

import { useRef, useState } from 'react';
import { sendJson } from '@/lib/client/api';
import { useDismiss } from '@/lib/client/useDismiss';
import {
  type ArtifactSummary,
  type ArtifactView,
  artifactPrintHref,
  artifactPrintNowHref,
} from '@/lib/pyre-agent/artifact-types';
import { openAgentChat, useAgentChatAvailable } from '@/lib/pyre-agent/open-chat';
import { BookmarkIcon, CheckIcon, PeopleIcon, PinIcon, PrintIcon, SpeechIcon } from '../ChatIcons';
import { IconTip } from '../IconTip';
import { useChatPeople } from '../ShareConversation';
import { announceArtifactsChanged } from './artifactEvents';
import { ARTIFACTS_API } from './useArtifact';
import { setArtifactPinned, useArtifactPins } from './useArtifactPins';

/** A square button holding one icon; the button carries the name (aria-label, title). */
export const artifactButtonClass =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded border border-white/10 bg-white/5 text-white/70 transition-colors hover:border-white/30 hover:text-white disabled:opacity-40';

interface Props {
  artifact: ArtifactView;
  onChange: (next: Partial<ArtifactView>) => void;
}

async function change(
  id: string,
  action: string,
  extra: Record<string, unknown> = {}
): Promise<ArtifactSummary> {
  const result = await sendJson<{ artifact: ArtifactSummary }>(ARTIFACTS_API, 'POST', {
    id,
    action,
    ...extra,
  });
  announceArtifactsChanged();
  return result.artifact;
}

/**
 * Open a conversation with Pyre Agent about this artifact: to ask about it,
 * or (its owner) to have it changed. For people it is shared with, the agent
 * offers a version of their own. Shown wherever there is a chat to open.
 */
export function ChatAboutArtifact({
  artifact,
}: {
  artifact: Pick<ArtifactSummary, 'id' | 'title' | 'role'>;
}) {
  const available = useAgentChatAvailable();
  if (!available) return null;
  return (
    <IconTip
      label={
        artifact.role === 'owner'
          ? 'Chat with Pyre Agent about it, or have it changed'
          : 'Chat with Pyre Agent about it'
      }
    >
      <button
        type="button"
        className={artifactButtonClass}
        aria-label="Chat"
        onClick={() =>
          openAgentChat({
            suggestionIds: [],
            artifactId: artifact.id,
            label: `Artifact: ${artifact.title}`,
          })
        }
      >
        <SpeechIcon className="h-4 w-4" />
      </button>
    </IconTip>
  );
}

/**
 * Pin it to the dashboard's home page, or take it off. Only for an artifact
 * that is kept (its owner keeps it first) and not archived.
 */
export function PinArtifact({
  artifact,
}: {
  artifact: Pick<ArtifactSummary, 'id' | 'title' | 'saved' | 'archived'>;
}) {
  const pins = useArtifactPins();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!artifact.saved || artifact.archived || pins === null) return null;
  const pinned = pins.includes(artifact.id);
  return (
    <IconTip
      label={
        error ??
        (pinned ? 'Pinned to the home page: press to take it off' : 'Pin it to the home page')
      }
    >
      <button
        type="button"
        data-testid="artifact-pin"
        aria-pressed={pinned}
        aria-label={pinned ? 'Unpin from home' : 'Pin to home'}
        disabled={saving}
        className={`${artifactButtonClass} ${
          pinned
            ? 'border-[var(--pyre-gold)] bg-[var(--pyre-gold)]/20 text-[var(--pyre-gold)] hover:border-[var(--pyre-gold)] hover:text-[var(--pyre-gold)]'
            : ''
        }`}
        onClick={async () => {
          setSaving(true);
          setError(null);
          try {
            await setArtifactPinned(artifact.id, !pinned);
          } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not change the pin');
          } finally {
            setSaving(false);
          }
        }}
      >
        <PinIcon className="h-4 w-4" filled={pinned} />
      </button>
    </IconTip>
  );
}

/** Its printable copy, in a tab of its own, where the print dialog opens by itself. */
export function PrintArtifact({ artifact }: { artifact: Pick<ArtifactSummary, 'id'> }) {
  return (
    <IconTip label="Print it, or save it as a PDF to send">
      <a
        href={artifactPrintNowHref(artifact.id)}
        target="_blank"
        rel="noopener"
        className={artifactButtonClass}
        aria-label="Print"
      >
        <PrintIcon className="h-4 w-4" />
      </a>
    </IconTip>
  );
}

/** Keep it in the library; says so once it is. Owner only. */
export function KeepButton({ artifact, onChange }: Props) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (artifact.role !== 'owner') return null;
  if (artifact.saved) {
    return (
      <span
        role="img"
        aria-label="Kept"
        data-testid="artifact-kept"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-emerald-300/80"
        title="Kept in your artifacts"
      >
        <CheckIcon className="h-4 w-4" />
      </span>
    );
  }
  return (
    <button
      type="button"
      className={`${artifactButtonClass} border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)] hover:border-[var(--pyre-gold)]`}
      disabled={saving}
      aria-label={saving ? 'Keeping' : error ? 'Try keeping it again' : 'Keep'}
      title={error ?? 'Keep it in your artifacts, to come back to and share'}
      onClick={async () => {
        setSaving(true);
        setError(null);
        try {
          onChange(await change(artifact.id, 'save'));
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Could not keep it');
        } finally {
          setSaving(false);
        }
      }}
    >
      <BookmarkIcon className="h-4 w-4" />
    </button>
  );
}

/** Who it is shared with, and changing that. Owner only. */
export function ShareArtifact({ artifact, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useDismiss(rootRef, open, () => setOpen(false));
  const people = useChatPeople(open);
  if (artifact.role !== 'owner') return null;

  const count = artifact.sharedWith.length;
  const shared = artifact.sharedWithStaff || count > 0;
  const label = artifact.sharedWithStaff
    ? 'Shared with everyone on Pyre Agent'
    : count > 0
      ? `Shared with ${count} ${count === 1 ? 'person' : 'people'}`
      : 'Share this artifact';

  const run = async (action: string, extra: Record<string, unknown>) => {
    setSaving(true);
    setError(null);
    try {
      onChange(await change(artifact.id, action, extra));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change who it is shared with');
    } finally {
      setSaving(false);
    }
  };

  return (
    // On a phone the panel spans the bar it sits in (the nearest positioned
    // ancestor); from sm up it hangs off the button.
    <div ref={rootRef} className="sm:relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={shared ? 'Shared' : 'Share'}
        title={label}
        className={`${artifactButtonClass} ${
          shared
            ? 'border-[var(--pyre-gold)]/40 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)]'
            : ''
        }`}
        onClick={() => setOpen((was) => !was)}
      >
        <PeopleIcon className="h-4 w-4" />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Share this artifact"
          className="absolute inset-x-2 top-full z-30 mt-1 rounded-lg sm:inset-x-auto sm:right-0 sm:mt-2 sm:w-72 border border-white/15 bg-[var(--pyre-black)] p-3 text-left shadow-xl shadow-black/60"
        >
          <p className="text-xs normal-case tracking-normal text-white/60">
            People you add can open this artifact and see it update. They cannot change it. They see
            everything it shows, including live data read with your access, even from pages they do
            not hold themselves.
          </p>
          <label className="mt-3 flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm text-[var(--pyre-creme)] hover:bg-white/5">
            <input
              type="checkbox"
              className="accent-[var(--pyre-gold)]"
              checked={artifact.sharedWithStaff}
              disabled={saving}
              onChange={(event) => void run('share_staff', { on: event.target.checked })}
            />
            <span>Everyone who can use Pyre Agent</span>
          </label>
          {people === undefined ? (
            <p className="mt-2 text-xs text-white/40">Loading people</p>
          ) : people.length === 0 ? (
            <p className="mt-2 text-xs text-white/40">Nobody else can use Pyre Agent yet.</p>
          ) : (
            <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto border-t border-white/10 pt-2">
              {people.map((person) => (
                <li key={person.email}>
                  <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm text-[var(--pyre-creme)] hover:bg-white/5">
                    <input
                      type="checkbox"
                      className="accent-[var(--pyre-gold)]"
                      checked={artifact.sharedWith.includes(person.email)}
                      disabled={saving}
                      onChange={(event) =>
                        void run(event.target.checked ? 'share' : 'unshare', {
                          email: person.email,
                        })
                      }
                    />
                    <span className="min-w-0 truncate">{person.name || person.email}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 border-t border-white/10 pt-2 text-xs text-white/60">
            For anyone else,{' '}
            <a
              href={artifactPrintHref(artifact.id)}
              target="_blank"
              rel="noopener"
              className="text-[var(--pyre-gold)] underline"
            >
              open the printable copy
            </a>{' '}
            and save it as a PDF to send: it holds what the page shows at that moment.
          </p>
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
