// /admin/social/<slug>: one design. The preview shows each page at each of
// its sizes; Download draws them to PNG or JPG in the browser. The assistant
// changes the design from a chat (lib/social/assist): each answer replaces
// the draft, with Undo. Code shows the markup and stylesheet behind it, to
// read or change by hand. Nothing is stored until Save, which is
// compare-and-swap on the revision and keeps the old version in History.

import { useEffect, useMemo, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import {
  buttonClass,
  cardClass,
  compactInputClass,
  compactSelectClass,
  goldButtonClass,
  inputClass,
  labelClass,
} from '@/components/admin/ui';
import { ApiError, sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { fmtDateTime } from '@/lib/client/format';
import { countPages } from '@/lib/social/sanitize';
import {
  DESIGN_KINDS,
  type DesignKind,
  type DesignSize,
  KIND_LABELS,
  SIZE_KEYS,
  SIZES,
  type SizeKey,
} from '@/lib/social/sizes';
import { DesignFrame } from './DesignFrame';
import { downloadBlob, exportDesignPage, exportFileName } from './exportDesign';
import type { DesignJson, DesignProposalJson, DesignRevisionJson, SaveResponse } from './types';

interface Draft {
  title: string;
  kind: DesignKind;
  sizes: DesignSize[];
  files: { html: string; css: string };
}

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

type Tab = 'assistant' | 'code' | 'sizes' | 'history';

const toDraft = (design: DesignJson): Draft => ({
  title: design.title,
  kind: design.kind,
  sizes: design.sizes.length ? design.sizes : [{ size: 'square', format: 'png' }],
  files: design.files,
});

const pagesFor = (entry: DesignSize, pages: number): number[] =>
  entry.pages?.length
    ? entry.pages.filter((p) => p <= pages)
    : Array.from({ length: pages }, (_, i) => i + 1);

export function SocialEditor({
  slug,
  assistAvailable,
}: {
  slug: string;
  assistAvailable: boolean;
}) {
  const url = `/api/admin/social/designs/${slug}`;
  const { data, error, reload, loading } = useCachedJson<{
    design: DesignJson;
    revisions: DesignRevisionJson[];
  }>(url, { maxAgeMs: 5_000 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  const [undo, setUndo] = useState<Draft[]>([]);
  const [tab, setTab] = useState<Tab>(assistAvailable ? 'assistant' : 'code');
  const [page, setPage] = useState(1);
  const [sizeIndex, setSizeIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const saved = data?.design ?? null;
  const savedJson = saved ? JSON.stringify(toDraft(saved)) : null;
  const dirty = draft !== null && savedJson !== null && JSON.stringify(draft) !== savedJson;

  // Seed from the server copy, and re-seed when a newer revision arrives
  // while nothing is being edited.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-seed only when the server copy changes
  useEffect(() => {
    if (!saved) return;
    if (draft && dirty && baseRevision === saved.revision) return;
    if (draft && dirty) return;
    setDraft(toDraft(saved));
    setBaseRevision(saved.revision);
  }, [savedJson, saved?.revision]);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const pages = useMemo(() => (draft ? countPages(draft.files.html) : 1), [draft]);
  const entry = draft?.sizes[Math.min(sizeIndex, (draft?.sizes.length ?? 1) - 1)];
  const shownPages = entry ? pagesFor(entry, pages) : [1];
  const shownPage = shownPages.includes(page) ? page : (shownPages[0] ?? 1);

  function change(next: Draft, keepUndo = true) {
    if (draft && keepUndo) setUndo((stack) => [...stack.slice(-19), draft]);
    setDraft(next);
    setNotice(null);
  }

  async function save() {
    if (!draft || baseRevision === null) return;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await sendJson<SaveResponse>(url, 'PUT', {
        ...draft,
        baseRevision,
        note: note.trim() || undefined,
      });
      setBaseRevision(result.design.revision);
      setDraft(toDraft(result.design));
      setNote('');
      setNotice(
        result.removed.length
          ? `Saved. Taken out of the code because designs cannot use them: ${result.removed.join(', ')}.`
          : 'Saved.'
      );
      invalidateJson('/api/admin/social');
      await reload();
    } catch (e) {
      setSaveError(
        e instanceof ApiError && e.status === 409
          ? 'Someone else saved this design since you opened it. Copy your changes, then reload.'
          : e instanceof Error
            ? e.message
            : String(e)
      );
    } finally {
      setSaving(false);
    }
  }

  async function setArchived(archived: boolean) {
    if (!saved) return;
    setSaveError(null);
    try {
      await sendJson(url, 'PATCH', { archived, baseRevision: saved.revision });
      invalidateJson('/api/admin/social');
      if (archived) window.location.href = '/admin/social';
      else await reload();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  }

  async function duplicate() {
    if (!draft) return;
    setSaveError(null);
    try {
      const result = await sendJson<SaveResponse>('/api/admin/social/designs', 'POST', {
        ...draft,
        title: `${draft.title} (copy)`.slice(0, 200),
        templateSlug: slug,
        note: `Copied from ${draft.title}`,
      });
      invalidateJson('/api/admin/social');
      window.location.href = result.previewPath;
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  }

  if (error) return <ErrorBanner>Failed to load this design: {error}</ErrorBanner>;
  if (loading || !draft || !saved || !entry)
    return <p className="text-sm text-white/50">Loading…</p>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <input
          className={`${compactInputClass} min-w-56 flex-1`}
          value={draft.title}
          onChange={(e) => change({ ...draft, title: e.target.value }, false)}
          aria-label="Title"
          maxLength={200}
        />
        <select
          className={compactSelectClass}
          value={draft.kind}
          onChange={(e) => change({ ...draft, kind: e.target.value as DesignKind }, false)}
          aria-label="Kind"
        >
          {DESIGN_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {KIND_LABELS[kind]}
            </option>
          ))}
        </select>
        <input
          className={`${compactInputClass} w-56`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What changed (optional)"
          aria-label="What changed"
          maxLength={500}
        />
        <button
          type="button"
          className={goldButtonClass}
          onClick={save}
          disabled={!dirty || saving || !draft.title.trim()}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            const previous = undo.at(-1);
            if (!previous) return;
            setUndo((stack) => stack.slice(0, -1));
            setDraft(previous);
          }}
          disabled={undo.length === 0}
        >
          Undo
        </button>
        <button
          type="button"
          className={buttonClass}
          onClick={() => change(toDraft(saved))}
          disabled={!dirty}
        >
          Discard changes
        </button>
      </div>
      {saveError && <ErrorBanner>{saveError}</ErrorBanner>}
      {notice && <p className="text-sm text-white/60">{notice}</p>}
      {saved.archivedAt && (
        <div className="flex items-center gap-3 text-sm text-white/60">
          Archived {fmtDateTime(saved.archivedAt)}.
          <button type="button" className={buttonClass} onClick={() => setArchived(false)}>
            Restore
          </button>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              className={compactSelectClass}
              value={sizeIndex}
              onChange={(e) => setSizeIndex(Number(e.target.value))}
              aria-label="Size"
            >
              {draft.sizes.map((s, i) => (
                <option key={s.size} value={i}>
                  {SIZES[s.size].label}
                </option>
              ))}
            </select>
            {shownPages.length > 1 &&
              shownPages.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`${buttonClass} ${p === shownPage ? 'border-white/40 text-white' : ''}`}
                  onClick={() => setPage(p)}
                  aria-pressed={p === shownPage}
                >
                  Page {p}
                </button>
              ))}
          </div>
          <DesignFrame
            files={draft.files}
            page={shownPage}
            size={entry.size}
            transparent={entry.transparent}
            title={`${draft.title}, page ${shownPage}`}
            maxHeight={720}
          />
          <DownloadPanel slug={slug} draft={draft} pages={pages} />
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap gap-1" role="tablist">
            {(['assistant', 'code', 'sizes', 'history'] as Tab[])
              .filter((t) => t !== 'assistant' || assistAvailable)
              .map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  className={`${buttonClass} ${tab === t ? 'border-white/40 text-white' : ''}`}
                  onClick={() => setTab(t)}
                >
                  {t === 'assistant'
                    ? 'Ask AI'
                    : t === 'code'
                      ? 'Code'
                      : t === 'sizes'
                        ? 'Sizes'
                        : 'History'}
                </button>
              ))}
          </div>
          {tab === 'assistant' && (
            <AssistantPanel slug={slug} draft={draft} onProposal={(next) => change(next)} />
          )}
          {tab === 'code' && <CodePanel draft={draft} onChange={(next) => change(next, false)} />}
          {tab === 'sizes' && (
            <SizesPanel draft={draft} pages={pages} onChange={(next) => change(next)} />
          )}
          {tab === 'history' && (
            <HistoryPanel
              revisions={data?.revisions ?? []}
              current={saved.revision}
              onRestore={(rev) =>
                change({ ...draft, title: rev.title, sizes: rev.sizes, files: rev.files })
              }
            />
          )}
          <div className="mt-4 flex flex-wrap gap-2 border-t border-white/10 pt-4">
            <button type="button" className={buttonClass} onClick={duplicate}>
              Make a copy
            </button>
            {!saved.archivedAt && (
              <button type="button" className={buttonClass} onClick={() => setArchived(true)}>
                Archive
              </button>
            )}
          </div>
          <p className="text-xs text-white/40">
            Revision {saved.revision} · saved {fmtDateTime(saved.updatedAt)}
            {saved.updatedBy ? ` by ${saved.updatedBy}` : ''}
          </p>
        </div>
      </div>
    </div>
  );
}

function AssistantPanel({
  slug,
  draft,
  onProposal,
}: {
  slug: string;
  draft: Draft;
  onProposal: (next: Draft) => void;
}) {
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [brief, setBrief] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask() {
    const text = brief.trim();
    if (!text) return;
    setBusy(true);
    setError(null);
    try {
      const { proposal } = await sendJson<{ proposal: DesignProposalJson }>(
        '/api/admin/social/assist',
        'POST',
        {
          mode: 'revise',
          brief: text,
          slug,
          kind: draft.kind,
          sizes: draft.sizes,
          title: draft.title,
          files: draft.files,
          chat,
        }
      );
      onProposal({ ...draft, files: proposal.files });
      setChat((c) => [...c, { role: 'user', text }, { role: 'assistant', text: proposal.summary }]);
      setBrief('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {chat.length === 0 && (
        <p className="text-sm text-white/60">
          Say what to change: new words, a different layout, another color, an extra page. Each
          answer replaces the draft; Undo brings back the one before. Save when it looks right.
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {chat.map((m, i) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: the chat only grows
            key={i}
            className={`rounded px-3 py-2 text-sm ${
              m.role === 'user'
                ? 'self-end bg-white/10 text-[var(--pyre-creme)]'
                : 'self-start border border-white/10 text-white/70'
            }`}
          >
            {m.text}
          </li>
        ))}
      </ul>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <textarea
        className={`${inputClass} min-h-24`}
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void ask();
        }}
        maxLength={4000}
        placeholder="Make the headline bigger and add our address at the bottom."
        aria-label="What to change"
        disabled={busy}
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={goldButtonClass}
          onClick={ask}
          disabled={busy || !brief.trim()}
        >
          {busy ? 'Working…' : 'Ask'}
        </button>
        {busy && <span className="text-xs text-white/50">This can take up to a minute.</span>}
      </div>
    </div>
  );
}

function CodePanel({ draft, onChange }: { draft: Draft; onChange: (next: Draft) => void }) {
  const area = `${inputClass} min-h-72 w-full font-mono text-xs leading-relaxed`;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-white/50">
        The markup is one &lt;section class="page" data-page="N"&gt; per page. The brand colors,
        fonts and spacing (var(--pyre-red), var(--font-sans), var(--space-4)…) are already loaded,
        and images come from /shared/... Scripts and outside links are removed when you save.
      </p>
      <label className="flex flex-col">
        <span className={labelClass}>HTML</span>
        <textarea
          className={area}
          value={draft.files.html}
          onChange={(e) => onChange({ ...draft, files: { ...draft.files, html: e.target.value } })}
          spellCheck={false}
        />
      </label>
      <label className="flex flex-col">
        <span className={labelClass}>CSS</span>
        <textarea
          className={area}
          value={draft.files.css}
          onChange={(e) => onChange({ ...draft, files: { ...draft.files, css: e.target.value } })}
          spellCheck={false}
        />
      </label>
    </div>
  );
}

function SizesPanel({
  draft,
  pages,
  onChange,
}: {
  draft: Draft;
  pages: number;
  onChange: (next: Draft) => void;
}) {
  const update = (index: number, patch: Partial<DesignSize>) =>
    onChange({
      ...draft,
      sizes: draft.sizes.map((s, i) => (i === index ? { ...s, ...patch } : s)),
    });
  const unused = SIZE_KEYS.filter((key) => !draft.sizes.some((s) => s.size === key));
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {draft.sizes.map((s, i) => (
          <li key={s.size} className={`${cardClass} flex flex-col gap-2`}>
            <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--pyre-creme)]">
              <span className="flex-1">
                {SIZES[s.size].label}{' '}
                <span className="text-xs text-white/40">
                  {SIZES[s.size].w}×{SIZES[s.size].h}px
                </span>
              </span>
              <select
                className={compactSelectClass}
                value={s.format}
                onChange={(e) => update(i, { format: e.target.value as 'png' | 'jpg' })}
                aria-label="File type"
              >
                <option value="png">PNG</option>
                <option value="jpg">JPG</option>
              </select>
              <button
                type="button"
                className={buttonClass}
                onClick={() => onChange({ ...draft, sizes: draft.sizes.filter((_, j) => j !== i) })}
                disabled={draft.sizes.length === 1}
              >
                Remove
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs text-white/60">
              {s.format === 'png' && (
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={s.transparent === true}
                    onChange={(e) => update(i, { transparent: e.target.checked || undefined })}
                  />
                  Clear background
                </label>
              )}
              {pages > 1 && (
                <label className="flex items-center gap-1.5">
                  Pages
                  <input
                    className={`${compactInputClass} w-28`}
                    value={s.pages?.join(', ') ?? ''}
                    placeholder="all"
                    onChange={(e) => {
                      const list = e.target.value
                        .split(/[\s,]+/)
                        .map(Number)
                        .filter((n) => Number.isInteger(n) && n >= 1 && n <= pages);
                      update(i, { pages: list.length ? list : undefined });
                    }}
                  />
                </label>
              )}
            </div>
          </li>
        ))}
      </ul>
      {unused.length > 0 && (
        <select
          className={compactSelectClass}
          value=""
          onChange={(e) => {
            const size = e.target.value as SizeKey;
            if (size) onChange({ ...draft, sizes: [...draft.sizes, { size, format: 'png' }] });
          }}
          aria-label="Add a size"
        >
          <option value="">Add a size…</option>
          {unused.map((key) => (
            <option key={key} value={key}>
              {SIZES[key].label}
            </option>
          ))}
        </select>
      )}
      <p className="text-xs text-white/50">
        A new size keeps the same code, which was laid out for the first one. Ask the AI to adjust
        the layout for it if it looks off.
      </p>
    </div>
  );
}

function HistoryPanel({
  revisions,
  current,
  onRestore,
}: {
  revisions: DesignRevisionJson[];
  current: number;
  onRestore: (revision: DesignRevisionJson) => void;
}) {
  if (revisions.length === 0) return <p className="text-sm text-white/50">No history yet.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {revisions.map((rev) => (
        <li key={rev.revision} className={`${cardClass} flex items-center gap-3 text-sm`}>
          <div className="flex-1">
            <p className="text-[var(--pyre-creme)]">
              Revision {rev.revision}
              {rev.revision === current ? ' (current)' : ''}
              {rev.note ? `: ${rev.note}` : ''}
            </p>
            <p className="text-xs text-white/40">
              {fmtDateTime(rev.createdAt)}
              {rev.editedBy ? ` · ${rev.editedBy}` : ''}
            </p>
          </div>
          {rev.revision !== current && (
            <button type="button" className={buttonClass} onClick={() => onRestore(rev)}>
              Use this version
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function DownloadPanel({ slug, draft, pages }: { slug: string; draft: Draft; pages: number }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const files = draft.sizes.flatMap((entry) =>
    pagesFor(entry, pages).map((page) => ({ entry, page }))
  );

  async function download(list: typeof files) {
    setError(null);
    try {
      for (const { entry, page } of list) {
        const name = exportFileName(slug, entry.size, page, pages, entry.format);
        setBusy(`Drawing ${name}…`);
        const blob = await exportDesignPage({
          files: draft.files,
          page,
          size: entry.size,
          format: entry.format,
          transparent: entry.transparent,
        });
        downloadBlob(blob, name);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={goldButtonClass}
          onClick={() => download(files)}
          disabled={!!busy}
        >
          Download {files.length > 1 ? `all ${files.length}` : 'it'}
        </button>
        {files.length > 1 &&
          files.map(({ entry, page }) => (
            <button
              key={`${entry.size}-${page}`}
              type="button"
              className={buttonClass}
              onClick={() => download([{ entry, page }])}
              disabled={!!busy}
            >
              {entry.size}
              {pages > 1 ? ` p${page}` : ''} {entry.format}
            </button>
          ))}
      </div>
      {busy && <p className="text-xs text-white/50">{busy}</p>}
      {error && <ErrorBanner>{error}</ErrorBanner>}
    </div>
  );
}
