// One artifact, drawn. The page the agent wrote runs in a sandboxed frame
// inside our shell (lib/pyre-agent/artifact-frame), which leaves it no
// network and no way into the dashboard; this component is the other end of
// its one line out. It hands the shell the page, answers the page's reads
// through /api/admin/agent-artifacts (as the person looking, never the
// owner), puts the changes it asks to make to the person (pyre.write: as
// them, confirmed here unless their auto-approve covers the kind), sizes the
// frame to the page, decides what a clicked link may do,
// and shows any error the page's script hit.

import { useEffect, useRef, useState } from 'react';
import {
  ARTIFACT_SHELL_URL,
  type ArtifactPrinting,
  type ArtifactPrintState,
  artifactDocument,
  artifactLinkTarget,
  parseArtifactMessage,
} from '@/lib/pyre-agent/artifact-frame';
import { artifactPrintNowHref, toggleArtifactTask } from '@/lib/pyre-agent/artifact-types';
import { goToPage } from '@/lib/pyre-agent/open-page';
import { reloadViews } from './useArtifact';

const API_URL = '/api/admin/agent-artifacts';
/** A page that asks for more than this in a minute is told to slow down. */
const MAX_READS_PER_MINUTE = 40;
/** Changes are made by people pressing things: more than this in a minute is a page misbehaving. */
const MAX_WRITES_PER_MINUTE = 20;

/** A change the page asked to make, waiting for the person to confirm it. */
interface PendingWrite {
  id: number;
  kind: string;
  input: Record<string, unknown>;
  label: string;
  summary: string;
  details: string[];
}

type WriteReply =
  | { confirm: { kind: string; label: string; summary: string; details: string[] } }
  | { done: { label: string; href: string | null; warning: string | null } };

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
  /**
   * The copy for paper (ArtifactPrint): drawn black on white, as tall as it
   * is, and only to be read, so nothing on it changes anything.
   */
  printing?: ArtifactPrinting;
  /** Bump to open the print dialog for it, once it is drawn. */
  printKey?: number;
  /** What became of it: the print page says so, as a dialog that stays shut does not. */
  onPrintState?: (state: ArtifactPrintState) => void;
}

export function ArtifactFrame({
  artifactId,
  title,
  html,
  fill = false,
  maxHeight = 460,
  refreshKey = 0,
  canEdit = false,
  printing,
  printKey = 0,
  onPrintState,
}: Props) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [shellReady, setShellReady] = useState(false);
  /** The page itself has loaded and listens (the shell says nothing of its own). */
  const [pageReady, setPageReady] = useState(false);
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
  const printingRef = useRef(printing);
  printingRef.current = printing;
  const onPrintStateRef = useRef(onPrintState);
  onPrintStateRef.current = onPrintState;
  /** Ticks are saved one after another: each is an edit of the page before it. */
  const ticks = useRef<Promise<void>>(Promise.resolve());
  const writes = useRef<number[]>([]);
  /** Changes waiting for the person to say yes, oldest first. */
  const [confirming, setConfirming] = useState<PendingWrite[]>([]);
  const [deciding, setDeciding] = useState(false);

  const post = (message: unknown) => {
    frameRef.current?.contentWindow?.postMessage(message, window.location.origin);
  };

  /** One change to the server; a confirmed one is made, otherwise it may come back asking. */
  const sendWrite = async (
    kind: string,
    input: Record<string, unknown>,
    confirmed: boolean
  ): Promise<WriteReply> => {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'write', id: idRef.current, kind, input, confirmed }),
    });
    const body = (await res.json().catch(() => ({}))) as WriteReply & { error?: string };
    if (!res.ok) throw new Error(body.error ?? `The change failed (HTTP ${res.status})`);
    return body;
  };

  /** Hand the page the outcome of its change, and have it read its data again when it went. */
  const settleWrite = (id: number, reply: WriteReply | Error) => {
    if (reply instanceof Error) {
      post({ type: 'pyre:data', id, ok: false, error: reply.message });
    } else if ('done' in reply) {
      post({ type: 'pyre:data', id, ok: true, data: reply.done });
      post({ type: 'pyre:refresh' });
    }
  };

  const decide = async (write: PendingWrite, yes: boolean) => {
    if (!yes) {
      setConfirming((list) => list.filter((w) => w !== write));
      post({ type: 'pyre:data', id: write.id, ok: false, error: 'Cancelled' });
      return;
    }
    setDeciding(true);
    try {
      settleWrite(write.id, await sendWrite(write.kind, write.input, true));
    } catch (error) {
      settleWrite(write.id, error instanceof Error ? error : new Error('The change failed'));
    } finally {
      setDeciding(false);
      setConfirming((list) => list.filter((w) => w !== write));
    }
  };

  // The handlers below are set up once; these keep them on the current closures.
  const sendWriteRef = useRef(sendWrite);
  sendWriteRef.current = sendWrite;
  const settleWriteRef = useRef(settleWrite);
  settleWriteRef.current = settleWrite;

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
        case 'pyre:ready':
          setPageReady(true);
          break;
        case 'pyre:print':
          // A Print button of the page's own. Only a press opens a tab: the
          // page's script could ask at any time.
          if (!printingRef.current && navigator.userActivation?.isActive !== false) {
            window.open(artifactPrintNowHref(idRef.current), '_blank', 'noopener');
          }
          break;
        case 'pyre:print-state':
          onPrintStateRef.current?.(message.state);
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
        case 'pyre:write': {
          if (printingRef.current) {
            post({
              type: 'pyre:data',
              id: message.id,
              ok: false,
              error: 'This is the copy for printing. Open the artifact to make changes.',
            });
            break;
          }
          const now = Date.now();
          writes.current = writes.current.filter((at) => now - at < 60_000);
          if (writes.current.length >= MAX_WRITES_PER_MINUTE) {
            post({
              type: 'pyre:data',
              id: message.id,
              ok: false,
              error: 'Too many changes in a minute; this page is asking too often.',
            });
            break;
          }
          writes.current.push(now);
          void (async () => {
            try {
              const reply = await sendWriteRef.current(message.kind, message.input, false);
              if ('confirm' in reply) {
                setConfirming((list) => [
                  ...list,
                  { ...reply.confirm, id: message.id, kind: message.kind, input: message.input },
                ]);
              } else {
                settleWriteRef.current(message.id, reply);
              }
            } catch (error) {
              settleWriteRef.current(
                message.id,
                error instanceof Error ? error : new Error('The change failed')
              );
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

  /**
   * The shell has loaded, so it is listening: hand it the page. Every load,
   * not only the first: a frame moved in the document (the docked chat rides
   * along between pages) loads its shell again. The load event, and not a
   * message from the shell: a message sent before the listener above was in
   * place was lost on a busy page, and the artifact stayed blank.
   */
  const drawShell = () => {
    drawn.current = htmlRef.current;
    setPageReady(false);
    post({
      type: 'pyre:render',
      doc: artifactDocument(htmlRef.current, canEditRef.current, printingRef.current),
      print: printingRef.current !== undefined,
    });
    setShellReady(true);
  };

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

  const printed = useRef(0);
  useEffect(() => {
    if (!pageReady || printed.current === printKey) return;
    printed.current = printKey;
    frameRef.current?.contentWindow?.postMessage({ type: 'pyre:print' }, window.location.origin);
  }, [pageReady, printKey]);

  return (
    <div className={fill ? 'flex min-h-0 flex-1 flex-col' : ''}>
      <iframe
        ref={frameRef}
        src={ARTIFACT_SHELL_URL}
        onLoad={drawShell}
        title={title}
        data-testid="artifact-frame"
        className={`block w-full border-0 ${printing ? 'bg-white' : 'rounded-md bg-[var(--pyre-black)]'} ${fill ? 'min-h-0 flex-1' : ''}`}
        style={fill ? undefined : { height: Math.max(80, Math.min(height, maxHeight)) }}
      />
      {confirming[0] && (
        <ConfirmWrite
          write={confirming[0]}
          waiting={confirming.length - 1}
          busy={deciding}
          onDecide={(yes) => void decide(confirming[0], yes)}
        />
      )}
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

/**
 * A change the artifact asked to make, put to the person on the dashboard
 * page itself, where the artifact cannot reach: what it would do, and Apply
 * or Cancel. Their auto-approve decides which kinds skip this.
 */
function ConfirmWrite({
  write,
  waiting,
  busy,
  onDecide,
}: {
  write: PendingWrite;
  waiting: number;
  busy: boolean;
  onDecide: (yes: boolean) => void;
}) {
  return (
    <div
      role="alertdialog"
      aria-label={`Confirm: ${write.summary}`}
      data-testid="artifact-confirm"
      className="mt-1.5 shrink-0 rounded-lg border border-[var(--pyre-gold)]/40 bg-[var(--pyre-gold)]/10 px-3 py-2.5"
    >
      <p className="font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
        This page wants to make a change as you · {write.label}
        {waiting > 0 && <span className="text-white/40"> · {waiting} more waiting</span>}
      </p>
      <p className="mt-0.5 text-sm text-[var(--pyre-creme)]">{write.summary}</p>
      {write.details.length > 0 && (
        <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-xs text-white/70">
          {write.details.map((line) => (
            <li key={line} className="whitespace-pre-wrap">
              {line}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(true)}
          className="rounded border border-[var(--pyre-gold)]/60 bg-[var(--pyre-gold)]/15 px-3 py-1 font-mono text-xs uppercase tracking-wide text-[var(--pyre-gold)] transition-colors hover:border-[var(--pyre-gold)] disabled:opacity-40"
        >
          {busy ? 'Applying…' : 'Apply'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(false)}
          className="rounded border border-white/10 bg-white/5 px-3 py-1 font-mono text-xs uppercase tracking-wide text-white/60 transition-colors hover:border-white/30 hover:text-white disabled:opacity-40"
        >
          Cancel
        </button>
        <a
          href="/admin/ask/settings"
          className="text-[11px] text-white/40 underline hover:text-white"
        >
          Approval settings
        </a>
      </div>
    </div>
  );
}
