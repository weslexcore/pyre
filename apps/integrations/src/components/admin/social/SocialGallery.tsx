// /admin/social: every design, grouped by kind, with a thumbnail of its first
// page. "New design" asks the assistant (lib/social/assist) for a first
// version from a short brief, saves it, and opens it in the editor. "Bring
// in existing designs" imports the ones that were files in apps/social.

import { useMemo, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import {
  buttonClass,
  cardClass,
  compactInputClass,
  compactSelectClass,
  goldButtonClass,
  inputClass,
  labelClass,
  selectClass,
} from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { fmtDateTime } from '@/lib/client/format';
import {
  DEFAULT_SIZES,
  DESIGN_KINDS,
  type DesignKind,
  KIND_LABELS,
  SIZE_KEYS,
  SIZES,
  type SizeKey,
} from '@/lib/social/sizes';
import { DesignFrame } from './DesignFrame';
import type { DesignProposalJson, DesignSummaryJson, SaveResponse } from './types';

const LIST_URL = '/api/admin/social/designs?files=1';

type ListedDesign = DesignSummaryJson & { files?: { html: string; css: string } };

const KIND_NOUN: Record<DesignKind, string> = {
  post: 'post',
  story: 'story',
  menu: 'menu',
  card: 'card',
  sign: 'sign',
  flyer: 'flyer',
  template: 'template',
};

interface ImportResult {
  added: string[];
  skipped: string[];
  notImportable: string[];
  failed: { slug: string; error: string }[];
}

export function SocialGallery({ assistAvailable }: { assistAvailable: boolean }) {
  const { data, error, reload, loading } = useCachedJson<{ designs: ListedDesign[] }>(LIST_URL, {
    maxAgeMs: 10_000,
  });
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<DesignKind | ''>('');
  const [showNew, setShowNew] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const designs = data?.designs ?? [];
  const groups = useMemo(() => {
    const words = query.trim().toLowerCase();
    const shown = designs.filter(
      (d) =>
        (!kindFilter || d.kind === kindFilter) &&
        (!words || `${d.title} ${d.slug} ${d.description}`.toLowerCase().includes(words))
    );
    return DESIGN_KINDS.map((kind) => ({
      kind,
      designs: shown.filter((d) => d.kind === kind),
    })).filter((group) => group.designs.length > 0);
  }, [designs, query, kindFilter]);

  async function importExisting() {
    setImporting(true);
    setActionError(null);
    try {
      const result = await sendJson<ImportResult>('/api/admin/social/import', 'POST', {});
      setImportResult(result);
      invalidateJson('/api/admin/social');
      reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={goldButtonClass}
          onClick={() => setShowNew((v) => !v)}
          aria-expanded={showNew}
        >
          New design
        </button>
        <input
          type="search"
          className={`${compactInputClass} min-w-48 flex-1 sm:flex-none`}
          placeholder="Find a design"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Find a design"
        />
        <select
          className={compactSelectClass}
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value as DesignKind | '')}
          aria-label="Kind"
        >
          <option value="">Every kind</option>
          {DESIGN_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {KIND_LABELS[kind]}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={buttonClass}
          onClick={importExisting}
          disabled={importing}
          title="Adds the posts, menus, signs and cards that were made in the social authoring tool. Designs already here are left alone."
        >
          {importing ? 'Bringing them in…' : 'Bring in existing designs'}
        </button>
      </div>

      {showNew && (
        <NewDesignPanel
          assistAvailable={assistAvailable}
          templates={designs.filter((d) => d.kind === 'template')}
          onClose={() => setShowNew(false)}
        />
      )}

      {actionError && <ErrorBanner>{actionError}</ErrorBanner>}
      {importResult && <ImportSummary result={importResult} />}
      {error && <ErrorBanner>Failed to load the designs: {error}</ErrorBanner>}
      {loading && <p className="text-sm text-white/50">Loading…</p>}
      {data && designs.length === 0 && (
        <p className="text-sm text-white/60">
          No designs yet. Make one with New design, or bring in the ones from the social authoring
          tool.
        </p>
      )}

      {groups.map((group) => (
        <section key={group.kind} className="flex flex-col gap-3">
          <h2 className="font-mono text-xs uppercase tracking-wide text-white/50">
            {KIND_LABELS[group.kind]}
          </h2>
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {group.designs.map((design) => (
              <li key={design.id}>
                <a
                  href={design.previewPath}
                  className="group flex flex-col gap-2 rounded p-1 hover:bg-white/5"
                >
                  {design.files ? (
                    <DesignFrame
                      files={design.files}
                      page={1}
                      size={design.sizes[0]?.size ?? 'square'}
                      transparent={design.sizes[0]?.transparent}
                      title={design.title}
                      maxHeight={220}
                    />
                  ) : (
                    <div className="aspect-square rounded border border-white/10" />
                  )}
                  <span className="text-sm text-[var(--pyre-creme)] group-hover:underline">
                    {design.title}
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-wide text-white/40">
                    {design.sizes.map((s) => s.size).join(' · ')}
                    {design.pages > 1 ? ` · ${design.pages} pages` : ''} ·{' '}
                    {fmtDateTime(design.updatedAt)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ImportSummary({ result }: { result: ImportResult }) {
  return (
    <div className={`${cardClass} flex flex-col gap-1 text-sm text-white/70`}>
      <p>
        {result.added.length
          ? `Added ${result.added.length}: ${result.added.join(', ')}.`
          : 'Nothing new to add.'}
        {result.skipped.length ? ` ${result.skipped.length} were already here.` : ''}
      </p>
      {result.notImportable.length > 0 && (
        <p className="text-white/50">
          Not brought in yet, because they build themselves from a data file:{' '}
          {result.notImportable.join(', ')}.
        </p>
      )}
      {result.failed.map((f) => (
        <p key={f.slug} className="text-[var(--pyre-red)]">
          {f.slug}: {f.error}
        </p>
      ))}
    </div>
  );
}

function NewDesignPanel({
  assistAvailable,
  templates,
  onClose,
}: {
  assistAvailable: boolean;
  templates: ListedDesign[];
  onClose: () => void;
}) {
  const [kind, setKind] = useState<DesignKind>('post');
  const [sizes, setSizes] = useState<SizeKey[]>(DEFAULT_SIZES.post);
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [template, setTemplate] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function pickKind(next: DesignKind) {
    setKind(next);
    setSizes(DEFAULT_SIZES[next]);
  }

  function toggleSize(size: SizeKey) {
    setSizes((current) =>
      current.includes(size) ? current.filter((s) => s !== size) : [...current, size]
    );
  }

  async function create() {
    setError(null);
    if (sizes.length === 0) {
      setError('Pick at least one size.');
      return;
    }
    const sizeEntries = sizes.map((size) => ({ size, format: 'png' as const }));
    try {
      const base = templates.find((t) => t.slug === template);
      let files = base?.files;
      let designTitle = title.trim();
      let note = base ? `Copied from ${base.title}` : 'Created';
      if (brief.trim()) {
        setBusy('Designing… this can take up to a minute.');
        const { proposal } = await sendJson<{ proposal: DesignProposalJson }>(
          '/api/admin/social/assist',
          'POST',
          {
            mode: base ? 'revise' : 'create',
            brief: brief.trim(),
            kind,
            sizes: sizeEntries,
            title: designTitle || undefined,
            files: base?.files,
          }
        );
        files = proposal.files;
        designTitle = designTitle || proposal.title;
        note = proposal.changeNote || `Created with AI: ${brief.trim().slice(0, 200)}`;
      }
      if (!files) {
        setError(
          assistAvailable
            ? 'Say what to make, or pick a template to start from.'
            : 'Pick a template to start from.'
        );
        setBusy(null);
        return;
      }
      setBusy('Saving…');
      const saved = await sendJson<SaveResponse>('/api/admin/social/designs', 'POST', {
        title: designTitle || `New ${KIND_NOUN[kind]}`,
        kind,
        sizes: sizeEntries,
        files,
        templateSlug: base?.slug,
        note,
      });
      invalidateJson('/api/admin/social');
      window.location.href = saved.previewPath;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  }

  return (
    <div className={`${cardClass} flex flex-col gap-4`}>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="flex flex-col">
          <span className={labelClass}>Kind</span>
          <select
            className={selectClass}
            value={kind}
            onChange={(e) => pickKind(e.target.value as DesignKind)}
          >
            {DESIGN_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_NOUN[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col sm:col-span-2">
          <span className={labelClass}>Title (optional)</span>
          <input
            className={inputClass}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Winter hours sign"
            maxLength={200}
          />
        </label>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className={labelClass}>Sizes</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {SIZE_KEYS.map((size) => (
            <label key={size} className="flex items-center gap-1.5 text-xs text-white/70">
              <input
                type="checkbox"
                checked={sizes.includes(size)}
                onChange={() => toggleSize(size)}
              />
              {SIZES[size].label}
            </label>
          ))}
        </div>
      </fieldset>

      {templates.length > 0 && (
        <label className="flex flex-col">
          <span className={labelClass}>Start from a template (optional)</span>
          <select
            className={selectClass}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
          >
            <option value="">No template</option>
            {templates.map((t) => (
              <option key={t.slug} value={t.slug}>
                {t.title}
              </option>
            ))}
          </select>
        </label>
      )}

      {assistAvailable ? (
        <label className="flex flex-col">
          <span className={labelClass}>What should it say and look like?</span>
          <textarea
            className={`${inputClass} min-h-28`}
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            maxLength={4000}
            placeholder="A square post for our New Year's Day plunge: Jan 1, 9am to noon, free coffee, creme background with a red headline."
          />
        </label>
      ) : (
        <p className="text-sm text-white/50">
          The design assistant is not set up on this deployment, so new designs start from a
          template.
        </p>
      )}

      {error && <ErrorBanner>{error}</ErrorBanner>}
      <div className="flex items-center gap-2">
        <button type="button" className={goldButtonClass} onClick={create} disabled={!!busy}>
          {brief.trim() ? 'Make it' : 'Create'}
        </button>
        <button type="button" className={buttonClass} onClick={onClose} disabled={!!busy}>
          Cancel
        </button>
        {busy && <span className="text-xs text-white/50">{busy}</span>}
      </div>
    </div>
  );
}
