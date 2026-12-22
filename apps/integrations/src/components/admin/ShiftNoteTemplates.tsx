// The admins' Templates panel on /admin/shift-notes: write the starting text
// the composer offers ("End of night count", "Opening checklist"), edit it,
// move it up or down the picker, archive it (it leaves the picker but is kept
// here), or delete it. Notes keep no link to the template they started from,
// so nothing here ever changes a note already posted. Collapsed by default:
// the page is about the log. Every change is re-checked server-side
// (/api/admin/shift-note-templates, admins only).

import { useState } from 'react';
import { confirmAction } from '@/components/admin/ConfirmDialog';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import {
  buttonClass,
  compactInputClass,
  goldButtonClass,
  microLabelClass,
} from '@/components/admin/ui';
import { readError } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import {
  SHIFT_NOTE_TEMPLATES_URL,
  type ShiftNoteTemplateRow,
  sortTemplates,
  TEMPLATE_NAME_MAX,
} from '@/lib/shift-notes/templates';
import { NOTE_BODY_MAX } from '@/lib/shift-notes/validate';
import { SHIFT_NOTE_TEMPLATES_CHANGED_EVENT } from './ShiftNoteComposer';

interface Draft {
  name: string;
  body: string;
}

const EMPTY: Draft = { name: '', body: '' };

async function send(method: string, body?: unknown, query = ''): Promise<void> {
  const res = await fetch(`${SHIFT_NOTE_TEMPLATES_URL}${query}`, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(await readError(res));
}

export function ShiftNoteTemplates() {
  const list = useCachedJson<{ templates: ShiftNoteTemplateRow[] }>(SHIFT_NOTE_TEMPLATES_URL);
  const templates = sortTemplates(list.data?.templates ?? []);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The template being edited ('new' for the add form), and its draft.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);

  /** Run a change, then re-read the list here and in every open composer. */
  const run = async (change: () => Promise<void>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      await change();
      await list.reload();
      document.dispatchEvent(new Event(SHIFT_NOTE_TEMPLATES_CHANGED_EVENT));
      return true;
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : failure);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    const payload = { name: draft.name, body: draft.body };
    const ok = await run(
      () =>
        editing === 'new' ? send('POST', payload) : send('PATCH', { id: editing, ...payload }),
      'Failed to save the template'
    );
    if (ok) {
      setEditing(null);
      setDraft(EMPTY);
    }
  };

  /** Swap a template's place in the picker with its neighbour's. */
  const move = (index: number, by: -1 | 1) => {
    const a = templates[index];
    const b = templates[index + by];
    if (!a || !b) return;
    // Equal positions (or none set yet) get distinct ones from the list order.
    const posA = a.sort_order === b.sort_order ? index : a.sort_order;
    const posB = a.sort_order === b.sort_order ? index + by : b.sort_order;
    void run(async () => {
      await send('PATCH', { id: a.id, sortOrder: posB });
      await send('PATCH', { id: b.id, sortOrder: posA });
    }, 'Failed to move the template');
  };

  const remove = async (template: ShiftNoteTemplateRow) => {
    if (
      !(await confirmAction({
        title: `Delete the “${template.name}” template?`,
        body: 'Notes already written from it stay as they are. Archive it instead to keep it for later.',
        confirmLabel: 'Delete',
        danger: true,
      }))
    )
      return;
    await run(
      () => send('DELETE', undefined, `?id=${encodeURIComponent(template.id)}`),
      'Failed to delete the template'
    );
  };

  const form = (
    <div className="space-y-2 rounded border border-white/10 bg-black/20 p-3">
      <label className="block space-y-1">
        <span className={microLabelClass}>Name</span>
        <input
          className={`${compactInputClass} block w-full sm:w-72`}
          maxLength={TEMPLATE_NAME_MAX}
          placeholder="End of night count"
          value={draft.name}
          onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
        />
      </label>
      <label className="block space-y-1">
        <span className={microLabelClass}>Starting text</span>
        <textarea
          className={`${compactInputClass} block min-h-32 w-full font-mono text-xs`}
          maxLength={NOTE_BODY_MAX}
          placeholder={'Towels\n- Accepted:\n- Rejected:\n- Backup:\n- Dirty:'}
          value={draft.body}
          onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
        />
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          className={goldButtonClass}
          disabled={busy || !draft.name.trim() || !draft.body.trim()}
          onClick={() => void save()}
        >
          {editing === 'new' ? 'Add template' : 'Save'}
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={busy}
          onClick={() => {
            setEditing(null);
            setDraft(EMPTY);
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  );

  return (
    <section className="rounded border border-white/10 bg-white/5 p-3">
      <button
        type="button"
        className="flex w-full items-center gap-2 font-mono text-xs uppercase tracking-wide text-white/60 hover:text-white"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <svg
          width="8"
          height="8"
          viewBox="0 0 8 8"
          aria-hidden="true"
          className={`transition-transform ${open ? 'rotate-90' : ''}`}
        >
          <path d="M2 1l4 3-4 3z" fill="currentColor" />
        </svg>
        Templates ({templates.filter((t) => t.active).length})
      </button>

      {open && (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-white/50">
            Starting text the composer offers in its Template menu. Picking one fills the note;
            picking another swaps it, and “No template” clears it. The writer completes it and posts
            it as usual.
          </p>
          {(error ?? list.error) && <ErrorBanner>{error ?? list.error}</ErrorBanner>}
          {list.loading && <p className="font-mono text-xs text-white/40">Loading…</p>}

          <ul className="space-y-2">
            {templates.map((template, index) =>
              editing === template.id ? (
                <li key={template.id}>{form}</li>
              ) : (
                <li
                  key={template.id}
                  className={`rounded border px-3 py-2 ${
                    template.active ? 'border-white/10' : 'border-dashed border-white/15 opacity-60'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{template.name}</span>
                    {!template.active && (
                      <span className="rounded border border-white/15 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white/40">
                        archived
                      </span>
                    )}
                    <span className="ml-auto flex flex-wrap gap-2">
                      <IconTip label="Move up">
                        <button
                          type="button"
                          className={buttonClass}
                          aria-label={`Move ${template.name} up`}
                          disabled={busy || index === 0}
                          onClick={() => move(index, -1)}
                        >
                          ↑
                        </button>
                      </IconTip>
                      <IconTip label="Move down">
                        <button
                          type="button"
                          className={buttonClass}
                          aria-label={`Move ${template.name} down`}
                          disabled={busy || index === templates.length - 1}
                          onClick={() => move(index, 1)}
                        >
                          ↓
                        </button>
                      </IconTip>
                      <button
                        type="button"
                        className={buttonClass}
                        disabled={busy}
                        onClick={() => {
                          setEditing(template.id);
                          setDraft({ name: template.name, body: template.body });
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className={buttonClass}
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () => send('PATCH', { id: template.id, active: !template.active }),
                            'Failed to update the template'
                          )
                        }
                      >
                        {template.active ? 'Archive' : 'Restore'}
                      </button>
                      <button
                        type="button"
                        className={buttonClass}
                        disabled={busy}
                        onClick={() => void remove(template)}
                      >
                        Delete
                      </button>
                    </span>
                  </div>
                  <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-white/50">
                    {template.body}
                  </pre>
                </li>
              )
            )}
          </ul>

          {editing === 'new' ? (
            form
          ) : (
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => {
                setEditing('new');
                setDraft(EMPTY);
              }}
            >
              New template
            </button>
          )}
        </div>
      )}
    </section>
  );
}
