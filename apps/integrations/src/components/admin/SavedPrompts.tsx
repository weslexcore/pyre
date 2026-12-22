// Saved prompts in the Pyre Agent chat: the pieces SopAsk puts around its
// composer. A request is saved from under a question that was asked ("Save
// as command"), and run again by typing /name — the menu over the composer
// lists what the typing could mean, best match first.
import { type FormEvent, useCallback, useRef, useState } from 'react';
import { sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import { useDismiss } from '@/lib/client/useDismiss';
import {
  COMMAND_MAX_LENGTH,
  normalizeCommand,
  rankPrompts,
  type SavedPrompt,
} from '@/lib/pyre-agent/saved-prompts';
import { CommandIcon } from './ChatIcons';

const PROMPTS_URL = '/api/admin/knowledge-prompts';

export interface SavedPrompts {
  /** Most recently and most often used first. */
  prompts: SavedPrompt[];
  /** Resolves to an error message, or null once saved. */
  save: (command: string, prompt: string) => Promise<string | null>;
  remove: (id: string) => Promise<void>;
  /** Counts a run, which is what moves a prompt up the list. */
  markUsed: (id: string) => void;
}

export function useSavedPrompts(): SavedPrompts {
  const { data, setData, reload } = useCachedJson<{ prompts: SavedPrompt[] }>(PROMPTS_URL);
  const prompts = data?.prompts ?? [];

  const save = useCallback(
    async (command: string, prompt: string): Promise<string | null> => {
      try {
        const body = await sendJson<{ prompt: SavedPrompt }>(PROMPTS_URL, 'POST', {
          command,
          prompt,
        });
        setData((prev) => ({ prompts: rankPrompts([...(prev?.prompts ?? []), body.prompt]) }));
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : 'Could not save it';
      }
    },
    [setData]
  );

  const remove = useCallback(
    async (id: string): Promise<void> => {
      setData((prev) => (prev ? { prompts: prev.prompts.filter((p) => p.id !== id) } : prev));
      try {
        await sendJson(`${PROMPTS_URL}?id=${encodeURIComponent(id)}`, 'DELETE');
      } catch {
        // Still there after all: show what the server has.
        void reload();
      }
    },
    [setData, reload]
  );

  const markUsed = useCallback((id: string) => {
    // The order on screen holds until the next read, so the list does not
    // reshuffle under the person who just picked from it.
    void sendJson(PROMPTS_URL, 'PATCH', { id }).catch(() => undefined);
  }, []);

  return { prompts, save, remove, markUsed };
}

/** The menu over the composer while a /command is being typed. */
export function SlashMenu({
  matches,
  hasAny,
  activeIndex,
  onHover,
  onRun,
  onDelete,
}: {
  matches: SavedPrompt[];
  /** Whether this person has saved any prompt at all. */
  hasAny: boolean;
  activeIndex: number;
  onHover: (index: number) => void;
  onRun: (prompt: SavedPrompt) => void;
  onDelete: (prompt: SavedPrompt) => void;
}) {
  return (
    <div
      className="absolute inset-x-0 bottom-full z-10 mb-1 max-h-60 overflow-y-auto rounded-lg border border-white/15 bg-[var(--pyre-black)] py-1 shadow-xl shadow-black/60"
      role="listbox"
      aria-label="Saved prompts"
    >
      {matches.length === 0 ? (
        <p className="px-3 py-2 text-xs text-white/50">
          {hasAny
            ? 'No saved prompt by that name.'
            : 'No saved prompts yet. Ask something, then use “Save as command” under your question to run it again with a slash.'}
        </p>
      ) : (
        matches.map((prompt, index) => (
          <div
            key={prompt.id}
            role="option"
            aria-selected={index === activeIndex}
            tabIndex={-1}
            className={`flex items-start gap-2 px-3 py-2 ${index === activeIndex ? 'bg-white/10' : ''}`}
            onMouseEnter={() => onHover(index)}
          >
            <button
              type="button"
              className="min-w-0 flex-1 text-left"
              // The composer keeps the cursor: a press here must not blur it.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onRun(prompt)}
            >
              <span className="block font-mono text-xs text-[var(--pyre-gold)]">
                /{prompt.command}
              </span>
              <span className="line-clamp-2 text-xs text-white/60">{prompt.prompt}</span>
            </button>
            <button
              type="button"
              className="shrink-0 font-mono text-[10px] uppercase tracking-wide text-white/35 hover:text-[var(--pyre-red)]"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onDelete(prompt)}
            >
              Delete
            </button>
          </div>
        ))
      )}
    </div>
  );
}

/** "Save as command" under a question: a name, and it is a slash command. */
export function SaveAsCommand({
  prompt,
  saved,
  onSave,
}: {
  prompt: string;
  /** The command this exact request is already saved under, if it is. */
  saved: string | null;
  onSave: SavedPrompts['save'];
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(rootRef, open, close);

  if (saved) {
    return (
      <span className="font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]/70">
        Saved as /{saved}
      </span>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const command = normalizeCommand(name);
    if (!command) {
      setError('Letters, numbers and hyphens only');
      return;
    }
    setSaving(true);
    const failed = await onSave(command, prompt);
    setSaving(false);
    if (failed) setError(failed);
    else setOpen(false);
  };

  // The name field floats over the row of icons, anchored to this one, so
  // opening it moves nothing. Escape or a click elsewhere puts it away.
  return (
    <span ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        aria-label="Save as command"
        title="Save as command"
        aria-expanded={open}
        className={`rounded p-1 transition-colors hover:text-[var(--pyre-gold)] ${
          open ? 'text-[var(--pyre-gold)]' : 'text-white/40'
        }`}
        onClick={() => setOpen((v) => !v)}
      >
        <CommandIcon className="h-3.5 w-3.5" />
      </button>
      {open && (
        <form
          className="absolute right-0 bottom-full z-20 mb-1 flex w-max max-w-[calc(100vw-2rem)] flex-col items-end gap-1 rounded-md border border-white/15 bg-[var(--pyre-black)] p-2 shadow-lg shadow-black/50"
          onSubmit={(e) => void submit(e)}
        >
          <div className="flex items-center gap-1.5">
            <label className="flex items-center rounded border border-white/15 bg-white/5 px-2 py-1 font-mono text-xs text-[var(--pyre-gold)] focus-within:border-white/40">
              <span aria-hidden="true">/</span>
              <span className="sr-only">Command name</span>
              <input
                // biome-ignore lint/a11y/noAutofocus: the field only exists because its button was just pressed
                autoFocus
                className="w-32 bg-transparent text-[var(--pyre-creme)] placeholder-white/30 focus:outline-none"
                placeholder="name"
                value={name}
                maxLength={COMMAND_MAX_LENGTH}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
              />
            </label>
            <button
              type="submit"
              className="rounded border border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 px-2 py-1 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)] disabled:opacity-40"
              disabled={saving || !name.trim()}
            >
              Save
            </button>
          </div>
          {error && <p className="text-[11px] text-[var(--pyre-red)]">{error}</p>}
        </form>
      )}
    </span>
  );
}
