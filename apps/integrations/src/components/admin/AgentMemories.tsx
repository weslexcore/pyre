// Memories, on a person's own Pyre Agent settings (/admin/ask/settings): the
// notes Pyre Agent keeps about them and reads at the start of each of their
// turns. They browse, add, edit and delete them here
// (/api/admin/agent-memories); the agent proposes its own in the chat, and
// those wait for Apply unless auto-approve covers them (./AgentApprovals).
// A memory's link (#memory-<id>, from an applied proposal) scrolls to it.

import { useEffect, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { sendJson } from '@/lib/client/api';
import type { MemoryView } from '@/lib/pyre-agent/memories';
import { buttonClass, compactInputClass, goldButtonClass } from './ui';

const API = '/api/admin/agent-memories';

interface Limits {
  count: number;
  length: number;
}

const DEFAULT_LIMITS: Limits = { count: 100, length: 500 };

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function AgentMemories() {
  const [memories, setMemories] = useState<MemoryView[] | null>(null);
  const [limits, setLimits] = useState<Limits>(DEFAULT_LIMITS);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    sendJson<{ memories: MemoryView[]; limits: Limits }>(API, 'GET')
      .then((body) => {
        if (!live) return;
        setMemories(body.memories);
        setLimits(body.limits);
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : 'Could not load memories'));
    return () => {
      live = false;
    };
  }, []);

  // A link to one memory (#memory-<id>): the list loads after the page, so
  // scroll to it once it is drawn.
  useEffect(() => {
    if (!memories) return;
    const match = /^#memory-([0-9a-f-]{36})$/i.exec(window.location.hash);
    if (!match) return;
    const id = match[1].toLowerCase();
    if (!memories.some((m) => m.id === id)) return;
    setHighlight(id);
    document.getElementById(`memory-${id}`)?.scrollIntoView({ block: 'center' });
  }, [memories]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  const add = () =>
    run(async () => {
      const body = await sendJson<{ memory: MemoryView }>(API, 'POST', { content: draft });
      setMemories((list) => [...(list ?? []), body.memory]);
      setDraft('');
    });

  const saveEdit = () =>
    run(async () => {
      if (!editing) return;
      const body = await sendJson<{ memory: MemoryView }>(
        `${API}?id=${encodeURIComponent(editing.id)}`,
        'PATCH',
        { content: editing.text }
      );
      setMemories((list) => (list ?? []).map((m) => (m.id === body.memory.id ? body.memory : m)));
      setEditing(null);
    });

  const remove = (id: string) =>
    run(async () => {
      await sendJson(`${API}?id=${encodeURIComponent(id)}`, 'DELETE');
      setMemories((list) => (list ?? []).filter((m) => m.id !== id));
      setDeleting(null);
    });

  const full = (memories?.length ?? 0) >= limits.count;

  return (
    <section
      id="memories"
      aria-labelledby="memories-heading"
      className="scroll-mt-20 rounded border border-white/10 bg-white/[0.03] p-4"
    >
      <h2
        id="memories-heading"
        className="font-mono text-xs uppercase tracking-wide text-[var(--pyre-gold)]"
      >
        Memories
      </h2>
      <p className="mt-1 text-xs text-white/50">
        What Pyre Agent remembers about you, read at the start of every message you send it. It
        proposes new ones in the chat when you tell it something worth keeping (or ask it to
        remember); they wait for Apply unless auto-approve covers them. Only you see these.
      </p>
      {error && (
        <div className="mt-3">
          <ErrorBanner>{error}</ErrorBanner>
        </div>
      )}
      {!memories ? (
        !error && <p className="mt-4 text-xs text-white/40">Loading</p>
      ) : (
        <>
          {memories.length === 0 ? (
            <p className="mt-4 text-xs text-white/40">Pyre Agent does not remember anything yet.</p>
          ) : (
            <ul className="mt-4 space-y-2">
              {memories.map((memory) => {
                const isEditing = editing?.id === memory.id;
                const isDeleting = deleting === memory.id;
                return (
                  <li
                    key={memory.id}
                    id={`memory-${memory.id}`}
                    className={`scroll-mt-20 rounded border p-3 transition-colors ${
                      highlight === memory.id
                        ? 'border-[var(--pyre-gold)]/60 bg-[var(--pyre-gold)]/10'
                        : 'border-white/10'
                    }`}
                  >
                    {isEditing ? (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveEdit();
                        }}
                        className="space-y-2"
                      >
                        <label className="sr-only" htmlFor={`memory-edit-${memory.id}`}>
                          Memory
                        </label>
                        <textarea
                          id={`memory-edit-${memory.id}`}
                          value={editing.text}
                          maxLength={limits.length}
                          rows={2}
                          onChange={(event) =>
                            setEditing({ id: memory.id, text: event.target.value })
                          }
                          className={`${compactInputClass} w-full resize-y`}
                        />
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="submit"
                            className={goldButtonClass}
                            disabled={busy || !editing.text.trim()}
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            className={buttonClass}
                            disabled={busy}
                            onClick={() => setEditing(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                        <div className="min-w-0 flex-1">
                          <p className="whitespace-pre-wrap break-words text-sm text-[var(--pyre-creme)]">
                            {memory.content}
                          </p>
                          <p className="mt-1 font-mono text-[10px] uppercase tracking-wide text-white/40">
                            {memory.source === 'agent' ? 'Saved by Pyre Agent' : 'Added by you'} ·{' '}
                            {shortDate(memory.updatedAt)}
                          </p>
                        </div>
                        {isDeleting ? (
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-xs text-white/60">Forget this?</span>
                            <button
                              type="button"
                              className={buttonClass}
                              disabled={busy}
                              onClick={() => void remove(memory.id)}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              className={buttonClass}
                              disabled={busy}
                              onClick={() => setDeleting(null)}
                            >
                              Keep
                            </button>
                          </div>
                        ) : (
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              className={buttonClass}
                              disabled={busy}
                              aria-label={`Edit memory: ${memory.content}`}
                              onClick={() => {
                                setDeleting(null);
                                setEditing({ id: memory.id, text: memory.content });
                              }}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className={buttonClass}
                              disabled={busy}
                              aria-label={`Delete memory: ${memory.content}`}
                              onClick={() => {
                                setEditing(null);
                                setDeleting(memory.id);
                              }}
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <form
            className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-start"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <label className="sr-only" htmlFor="memory-new">
              New memory
            </label>
            <textarea
              id="memory-new"
              value={draft}
              maxLength={limits.length}
              rows={2}
              disabled={full}
              placeholder={
                full
                  ? `You have ${limits.count} memories; delete one to add another`
                  : 'Something Pyre Agent should remember, e.g. "I work the Saturday morning shifts"'
              }
              onChange={(event) => setDraft(event.target.value)}
              className={`${compactInputClass} w-full flex-1 resize-y`}
            />
            <button
              type="submit"
              className={`${goldButtonClass} shrink-0`}
              disabled={busy || full || !draft.trim()}
            >
              Add
            </button>
          </form>
        </>
      )}
    </section>
  );
}
