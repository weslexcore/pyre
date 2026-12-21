// One artifact, drawn. The page the agent wrote runs in a sandboxed frame
// inside our shell (lib/pyre-agent/artifact-frame), which leaves it no
// network and no way into the dashboard; this component is the other end of
// its one line out. It hands the shell the page, answers the page's reads
// through /api/admin/agent-artifacts (as the person looking, never the
// owner), sizes the frame to the page, decides what a clicked link may do,
// and shows any error the page's script hit.

import { useEffect, useRef, useState } from 'react';
import {
  ARTIFACT_SHELL_URL,
  artifactDocument,
  artifactLinkTarget,
  parseArtifactMessage,
} from '@/lib/pyre-agent/artifact-frame';
import { toggleArtifactTask } from '@/lib/pyre-agent/artifact-types';
import { goToPage } from '@/lib/pyre-agent/open-page';
import { reloadViews } from './useArtifact';

const API_URL = '/api/admin/agent-artifacts';
/** A page that asks for more than this in a minute is told to slow down. */
const MAX_READS_PER_MINUTE = 40;

interface Props {
  artifactId: string;
  title: string;
  html: string;
  /** Fill the space given (a panel, the full page) instead of growing with the page. */
  fill?: boolean;
  /** When growing with the page: the tallest it gets before it scrolls inside. */
  maxHeight?: number;
  /** Bump to make the page read its data again (the Refresh button). */
  refreshKey?: number;
  /** Its owner is looking: the checkboxes of its markdown task lists are live. */
  canEdit?: boolean;
}

export function ArtifactFrame({
  artifactId,
  title,
  html,
  fill = false,
  maxHeight = 460,
  refreshKey = 0,
  canEdit = false,
}: Props) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [shellReady, setShellReady] = useState(false);
  const [height, setHeight] = useState(160);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const reads = useRef<number[]>([]);
  const idRef = useRef(artifactId);
  idRef.current = artifactId;
  const htmlRef = useRef(html);
  htmlRef.current = html;
  const drawn = useRef(html);
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  /** Ticks are saved one after another: each is an edit of the page before it. */
  const ticks = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    const post = (message: unknown) => {
      frameRef.current?.contentWindow?.postMessage(message, window.location.origin);
    };
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      if (event.origin !== window.location.origin) return;
      const message = parseArtifactMessage(event.data);
      if (!message) return;
      switch (message.type) {
        case 'pyre:shell-ready':
          // Every time, not only the first: a frame moved in the document
          // (the docked chat rides along between pages) loads its shell again.
          drawn.current = htmlRef.current;
          post({
            type: 'pyre:render',
            doc: artifactDocument(htmlRef.current, canEditRef.current),
          });
          setShellReady(true);
          break;
        case 'pyre:height':
          setHeight(message.height);
          break;
        case 'pyre:error':
          setScriptError(message.message);
          break;
        case 'pyre:open': {
          const target = artifactLinkTarget(message.href);
          // A page opened with a query can act on it (a search, a view, a
          // form), so a link that carries one is confirmed first, like an
          // outside link: the artifact's markup is not necessarily the viewer's.
          if (
            target?.kind === 'dashboard' &&
            (!target.url.includes('?') ||
              window.confirm(`Open this dashboard page?\n\n${target.url}`))
          ) {
            goToPage(target.url);
          } else if (
            target?.kind === 'external' &&
            window.confirm(`Open this link in a new tab?\n\n${target.url}`)
          ) {
            window.open(target.url, '_blank', 'noopener,noreferrer');
          }
          break;
        }
        case 'pyre:read': {
          const now = Date.now();
          reads.current = reads.current.filter((at) => now - at < 60_000);
          if (reads.current.length >= MAX_READS_PER_MINUTE) {
            post({
              type: 'pyre:data',
              id: message.id,
              ok: false,
              error: 'Too many reads in a minute; this page is asking too often.',
            });
            break;
          }
          reads.current.push(now);
          void (async () => {
            try {
              const res = await fetch(API_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  action: 'read',
                  id: idRef.current,
                  source: message.source,
                  input: message.input,
                }),
              });
              const body = (await res.json().catch(() => ({}))) as {
                data?: unknown;
                error?: string;
              };
              post(
                res.ok
                  ? { type: 'pyre:data', id: message.id, ok: true, data: body.data }
                  : {
                      type: 'pyre:data',
                      id: message.id,
                      ok: false,
                      error: body.error ?? `The read failed (HTTP ${res.status})`,
                    }
              );
            } catch {
              post({ type: 'pyre:data', id: message.id, ok: false, error: 'The read failed' });
            }
          })();
          break;
        }
        case 'pyre:task': {
          if (!canEditRef.current) break;
          // The frame already shows the tick. The page's text is changed to
          // match, here and on the server, so the page that comes back is the
          // one on screen and is not drawn again.
          const next = toggleArtifactTask(
            drawn.current,
            message.block,
            message.index,
            message.checked
          );
          if (next === null) break;
          drawn.current = next;
          const id = idRef.current;
          ticks.current = ticks.current.then(async () => {
            try {
              const res = await fetch(API_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  action: 'check',
                  id,
                  block: message.block,
                  index: message.index,
                  checked: message.checked,
                }),
              });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              reloadViews(id);
            } catch {
              // Not saved: draw the page as it really is.
              setScriptError('That tick could not be saved.');
              drawn.current = htmlRef.current;
              post({
                type: 'pyre:render',
                doc: artifactDocument(htmlRef.current, canEditRef.current),
              });
              reloadViews(id);
            }
          });
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // The page changed under an open frame: hand the shell the new one.
  useEffect(() => {
    if (!shellReady || drawn.current === html) return;
    drawn.current = html;
    setScriptError(null);
    frameRef.current?.contentWindow?.postMessage(
      { type: 'pyre:render', doc: artifactDocument(html, canEdit) },
      window.location.origin
    );
  }, [shellReady, html, canEdit]);

  useEffect(() => {
    if (!shellReady || refreshKey === 0) return;
    setScriptError(null);
    frameRef.current?.contentWindow?.postMessage({ type: 'pyre:refresh' }, window.location.origin);
  }, [shellReady, refreshKey]);

  return (
    <div className={fill ? 'flex min-h-0 flex-1 flex-col' : ''}>
      <iframe
        ref={frameRef}
        src={ARTIFACT_SHELL_URL}
        title={title}
        data-testid="artifact-frame"
        className={`block w-full rounded-md border-0 bg-[var(--pyre-black)] ${fill ? 'min-h-0 flex-1' : ''}`}
        style={fill ? undefined : { height: Math.max(80, Math.min(height, maxHeight)) }}
      />
      {scriptError && (
        <p
          role="alert"
          data-testid="artifact-error"
          className="mt-1.5 text-xs text-[var(--pyre-red)]"
        >
          This page hit an error: {scriptError}
        </p>
      )}
    </div>
  );
}
