// The artifacts an answer made or changed, drawn under it in the chat: the
// page itself, live, with what to do next. Open puts it beside whatever page
// the person is on (ArtifactPeek); Full page goes to its own address. Until
// its owner keeps it, an artifact lives only in this conversation.

import { ARTIFACT_KIND_LABELS, artifactHref, expiryLabel } from '@/lib/pyre-agent/artifact-types';
import { ExpandIcon, SidebarIcon } from '../ChatIcons';
import {
  artifactButtonClass,
  ChatAboutArtifact,
  KeepButton,
  PinArtifact,
  PrintArtifact,
  ShareArtifact,
} from './ArtifactControls';
import { ArtifactFrame } from './ArtifactFrame';
import { FULL_PAGE_ATTR, openArtifactBeside } from './artifactEvents';
import { useArtifact } from './useArtifact';

function ArtifactCard({ id }: { id: string }) {
  const { artifact, error, loading, patch } = useArtifact(id);
  if (loading && !artifact) {
    return (
      <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-6 text-center text-xs text-white/40">
        Opening the artifact
      </div>
    );
  }
  if (!artifact) {
    return (
      <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-3 text-xs text-white/45">
        {error ?? 'This artifact is no longer available.'}
      </div>
    );
  }
  return (
    <article
      data-testid="artifact-card"
      aria-label={artifact.title}
      className="overflow-visible rounded-lg border border-white/15 bg-white/[0.03]"
    >
      <header className="relative flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
        {/* A row of its own on a phone: the buttons that come in late move nothing. */}
        <div className="min-w-0 grow basis-full sm:basis-0">
          <p className="font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
            {ARTIFACT_KIND_LABELS[artifact.kind]}
            {artifact.role === 'viewer' && (
              <span className="text-white/40"> · by {artifact.ownerName}</span>
            )}
          </p>
          <h3 className="truncate text-sm text-[var(--pyre-creme)]">{artifact.title}</h3>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <KeepButton artifact={artifact} onChange={patch} />
          <ShareArtifact artifact={artifact} onChange={patch} />
          <PrintArtifact artifact={artifact} />
          <ChatAboutArtifact artifact={artifact} />
          <PinArtifact artifact={artifact} />
          <button
            type="button"
            className={artifactButtonClass}
            aria-label="Open"
            title="Open it beside the page you are on"
            onClick={() => openArtifactBeside(artifact.id)}
          >
            <SidebarIcon className="h-4 w-4" />
          </button>
          <a
            href={artifactHref(artifact.id)}
            {...{ [FULL_PAGE_ATTR]: '' }}
            className={artifactButtonClass}
            aria-label="Full page"
            title="Open it as a full page"
          >
            <ExpandIcon className="h-4 w-4" />
          </a>
        </div>
      </header>
      <div className="border-t border-white/10 p-1.5">
        <ArtifactFrame
          artifactId={artifact.id}
          title={artifact.title}
          html={artifact.html}
          canEdit={artifact.role === 'owner'}
        />
      </div>
      {artifact.role === 'owner' && artifact.expiresAt && (
        <p className="border-t border-white/10 px-3 py-1.5 text-[11px] text-white/40">
          Not kept: {expiryLabel(artifact.expiresAt).toLowerCase()}. Keep it to come back to it and
          share it.
        </p>
      )}
    </article>
  );
}

export function AgentArtifacts({ ids }: { ids: string[] }) {
  if (ids.length === 0) return null;
  return (
    <section className="mt-3 space-y-2" aria-label="Artifacts">
      {ids.map((id) => (
        <ArtifactCard key={id} id={id} />
      ))}
    </section>
  );
}
