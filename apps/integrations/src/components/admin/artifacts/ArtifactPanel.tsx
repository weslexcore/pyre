// An artifact with its bar of controls, filling the space it is given: the
// body of the side panel (ArtifactPeek) and of the full page (ArtifactPage).

import { useEffect, useRef, useState } from 'react';
import { sendJson } from '@/lib/client/api';
import { timeAgo } from '@/lib/client/relativeTime';
import {
  ARTIFACT_KIND_LABELS,
  ARTIFACT_MAX_TITLE,
  type ArtifactSummary,
  type ArtifactView,
  expiryLabel,
} from '@/lib/pyre-agent/artifact-types';
import { RefreshIcon } from '../ChatIcons';
import {
  artifactButtonClass,
  ChatAboutArtifact,
  KeepButton,
  PinArtifact,
  PrintArtifact,
  ShareArtifact,
} from './ArtifactControls';
import { ArtifactFrame } from './ArtifactFrame';
import { announceArtifactsChanged } from './artifactEvents';
import { ARTIFACTS_API, type ArtifactState } from './useArtifact';

interface Props {
  state: ArtifactState;
  /** The id of the heading, for the dialog that holds it. */
  titleId?: string;
  /** Controls for the right end of the bar (Full page and Close, or Delete). */
  end?: (artifact: ArtifactView) => React.ReactNode;
  /** The artifact's own page: its name is the page's heading, so it is set larger. */
  large?: boolean;
}

/**
 * The artifact's name. Its owner clicks it to change it in place: Enter or
 * leaving the field saves, Escape puts it back.
 */
function ArtifactTitle({
  artifact,
  titleId,
  large,
  onChange,
}: {
  artifact: ArtifactView;
  titleId?: string;
  large?: boolean;
  onChange: (next: Partial<ArtifactView>) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const editing = draft !== null;
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const size = large ? 'text-2xl font-semibold sm:text-3xl' : 'text-base';
  const save = async () => {
    const title = (draft ?? '').trim();
    if (!title || title === artifact.title) {
      setDraft(null);
      setError(null);
      return;
    }
    setSaving(true);
    try {
      const result = await sendJson<{ artifact: ArtifactSummary }>(ARTIFACTS_API, 'POST', {
        id: artifact.id,
        action: 'rename',
        title,
      });
      onChange(result.artifact);
      announceArtifactsChanged();
      setDraft(null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not rename it');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <h2 id={titleId} className={`${size} text-[var(--pyre-creme)]`}>
        {artifact.role !== 'owner' ? (
          <span className="block truncate">{artifact.title}</span>
        ) : editing ? (
          <input
            ref={inputRef}
            aria-label="Artifact name"
            value={draft}
            maxLength={ARTIFACT_MAX_TITLE}
            disabled={saving}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => void save()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void save();
              } else if (event.key === 'Escape') {
                // Only the edit is given up (ArtifactPeek leaves Escape in a field alone).
                event.stopPropagation();
                setDraft(null);
                setError(null);
              }
            }}
            className="-mx-1.5 w-full rounded border border-[var(--pyre-gold)]/50 bg-white/5 px-1.5 text-[var(--pyre-creme)] outline-none focus:border-[var(--pyre-gold)]"
          />
        ) : (
          <button
            type="button"
            title="Rename"
            onClick={() => setDraft(artifact.title)}
            className="-mx-1.5 block max-w-full cursor-text truncate rounded px-1.5 text-left hover:bg-white/5 focus-visible:bg-white/5"
          >
            {artifact.title}
          </button>
        )}
      </h2>
      {error && (
        <p role="alert" className="mt-1 text-xs text-[var(--pyre-red)]">
          {error}
        </p>
      )}
    </>
  );
}

export function ArtifactPanel({ state, titleId, end, large }: Props) {
  const { artifact, error, loading, patch } = state;
  const [refreshKey, setRefreshKey] = useState(0);
  if (!artifact) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-white/50">
        {loading ? 'Opening the artifact' : (error ?? 'This artifact is no longer available.')}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="artifact-panel">
      <header className="relative flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-white/10 px-4 py-2.5">
        {/* A row of its own on a phone: the buttons that come in late move nothing. */}
        <div className="min-w-0 grow basis-full sm:basis-0">
          <p className="font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
            {ARTIFACT_KIND_LABELS[artifact.kind]}
            <span className="text-white/40">
              {artifact.role === 'viewer' ? ` · by ${artifact.ownerName}` : ''} · updated{' '}
              {timeAgo(artifact.updatedAt)}
              {artifact.archived ? ' · archived' : ''}
            </span>
            {artifact.role === 'owner' && artifact.expiresAt && (
              <span className="text-[var(--pyre-gold)]/80">
                {' '}
                · not kept, {expiryLabel(artifact.expiresAt).toLowerCase()}
              </span>
            )}
          </p>
          <ArtifactTitle artifact={artifact} titleId={titleId} large={large} onChange={patch} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className={artifactButtonClass}
            aria-label="Refresh"
            title="Read its data again"
            onClick={() => setRefreshKey((key) => key + 1)}
          >
            <RefreshIcon className="h-4 w-4" />
          </button>
          <KeepButton artifact={artifact} onChange={patch} />
          <ShareArtifact artifact={artifact} onChange={patch} />
          <PrintArtifact artifact={artifact} />
          <ChatAboutArtifact artifact={artifact} />
          <PinArtifact artifact={artifact} />
          {end?.(artifact)}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        <ArtifactFrame
          artifactId={artifact.id}
          title={artifact.title}
          html={artifact.html}
          refreshKey={refreshKey}
          canEdit={artifact.role === 'owner'}
          fill
        />
      </div>
    </div>
  );
}
