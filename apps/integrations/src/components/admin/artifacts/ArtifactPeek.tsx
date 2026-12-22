// An artifact opened from wherever the person is, the way a task is
// (boards/CardPeek). Mounted once in AdminLayout: a plain click on a link to
// an artifact anywhere in admin (an answer in the chat, the library, a
// message) opens it in a panel over the side of the current page instead of
// leaving it, and so does the chat card's Open button. A modified click (new
// tab), a link marked for the full page, and the artifact's own page are
// left alone. Full page in the panel goes to its address. On the full Pyre
// Agent page with room to spare, it opens beside the chat instead
// (ArtifactBeside).

import { useEffect, useId, useState } from 'react';
import { artifactHref } from '@/lib/pyre-agent/artifact-types';
import { CloseIcon, ExpandIcon } from '../ChatIcons';
import { artifactButtonClass } from './ArtifactControls';
import { ArtifactPanel } from './ArtifactPanel';
import {
  artifactIdOfHref,
  FULL_PAGE_ATTR,
  OPEN_ARTIFACT_EVENT,
  openInSplit,
} from './artifactEvents';
import { useArtifact } from './useArtifact';

export function ArtifactPeek() {
  const [id, setId] = useState<string | null>(null);

  useEffect(() => {
    // Capture phase, ahead of the ClientRouter's own link handler.
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (
        !link ||
        link.hasAttribute('download') ||
        link.hasAttribute(FULL_PAGE_ATTR) ||
        (link.target && link.target !== '_self')
      ) {
        return;
      }
      const target = artifactIdOfHref(link.href, window.location.origin);
      // Already on its page: the link is just a link.
      if (!target || artifactIdOfHref(window.location.href, window.location.origin) === target) {
        return;
      }
      event.preventDefault();
      if (!openInSplit(target)) setId(target);
    };
    const onOpen = (event: Event) => {
      const target = (event as CustomEvent<unknown>).detail;
      if (typeof target === 'string' && !openInSplit(target)) setId(target);
    };
    // Going to another page (Full page, a link inside it) closes the panel.
    const onNavigate = () => setId(null);
    document.addEventListener('click', onClick, true);
    window.addEventListener(OPEN_ARTIFACT_EVENT, onOpen);
    document.addEventListener('astro:before-preparation', onNavigate);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener(OPEN_ARTIFACT_EVENT, onOpen);
      document.removeEventListener('astro:before-preparation', onNavigate);
    };
  }, []);

  return id ? <PeekPanel key={id} id={id} onClose={() => setId(null)} /> : null;
}

function PeekPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const state = useArtifact(id);
  const titleId = useId();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Escape in a field (renaming it) gives up the edit, not the panel.
      if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement)) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-end overflow-clip sm:items-stretch">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-black/70"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="artifact-peek"
        className="relative flex h-[92vh] w-full flex-col overflow-hidden rounded-t-lg border border-white/15 bg-[var(--pyre-black)] shadow-xl sm:h-auto sm:max-w-3xl sm:rounded-none sm:rounded-l-lg"
      >
        <ArtifactPanel
          state={state}
          titleId={titleId}
          end={(artifact) => (
            <>
              <a
                href={artifactHref(artifact.id)}
                {...{ [FULL_PAGE_ATTR]: '' }}
                className={artifactButtonClass}
                aria-label="Full page"
                title="Open it as a full page"
              >
                <ExpandIcon className="h-4 w-4" />
              </a>
              <button
                type="button"
                aria-label="Close"
                title="Close"
                className={artifactButtonClass}
                onClick={onClose}
              >
                <CloseIcon className="h-4 w-4" />
              </button>
            </>
          )}
        />
        {!state.artifact && (
          <button
            type="button"
            aria-label="Close"
            title="Close"
            className="absolute right-2 top-2 rounded border border-white/10 p-1 text-white/60 hover:border-white/30 hover:text-white"
            onClick={onClose}
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
