// What can be done with a question someone asked Pyre Agent, as a row of
// icons under its bubble: copy its text, save it as a /command, save it as a
// routine. On a device with a pointer they stay out of the way until the
// question is hovered (or focused into, or right-clicked: `revealed`); on a
// phone, where there is no hover, they are always there.

import { useEffect, useState } from 'react';
import { CheckIcon, CopyIcon, RoutineIcon } from './ChatIcons';
import { SaveAsCommand, type SavedPrompts } from './SavedPrompts';

const iconClass = 'rounded p-1 text-white/40 transition-colors hover:text-[var(--pyre-gold)]';

/** Shown only while the question (the `group/prompt` around it) is hovered or holds focus. */
const HOVER_ONLY =
  'md:opacity-0 md:group-hover/prompt:opacity-100 md:focus-within:opacity-100 md:has-[form]:opacity-100 [@media(hover:none)]:opacity-100';

export function PromptActions({
  question,
  canSave,
  savedCommand,
  onSave,
  revealed,
}: {
  question: string;
  /** Saving is for a question that got its answer; copying is for any. */
  canSave: boolean;
  /** The command this exact request is already saved under, if it is. */
  savedCommand: string | null;
  onSave: SavedPrompts['save'];
  /** Held open (a right click on the question). */
  revealed: boolean;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(question);
      setCopied(true);
    } catch {
      // No clipboard access (an insecure page, a refusal): nothing to say.
    }
  };

  return (
    <div
      className={`mt-1 flex max-w-[85%] flex-wrap items-center justify-end gap-1 transition-opacity ${
        revealed ? '' : HOVER_ONLY
      }`}
    >
      <button
        type="button"
        aria-label={copied ? 'Copied' : 'Copy'}
        title={copied ? 'Copied' : 'Copy this message'}
        className={iconClass}
        onClick={() => void copy()}
      >
        {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
      </button>
      {canSave && (
        <>
          <SaveAsCommand prompt={question} saved={savedCommand} onSave={onSave} />
          <a
            href={`/admin/ask/routines?prompt=${encodeURIComponent(question)}`}
            aria-label="Save as routine"
            title="Save as routine"
            className={iconClass}
          >
            <RoutineIcon className="h-3.5 w-3.5" />
          </a>
        </>
      )}
    </div>
  );
}
