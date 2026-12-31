// Connected apps (/admin/ask/apps): the address to add to an AI app of one's
// own, the apps connected now, the changes they suggested that still wait,
// and the record of everything they did as the person. An admin can switch
// the apps and the record to everyone's; changes are only ever one's own to
// apply.

import { useCallback, useEffect, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { sendJson } from '@/lib/client/api';
import { fmtDateTime, timeAgo } from '@/lib/client/relativeTime';
import type { Activity, CallView, ConnectedAppView } from '@/lib/connected-apps/activity';
import { changeHref } from '@/lib/connected-apps/links';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { AgentActions } from './AgentActions';
import { confirmAction } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { buttonClass, cardClass, goldButtonClass, } from './ui';
import { useDecideAction } from './useDecideAction';

const API = '/api/admin/connected-apps';

type Answer = Activity & { people: PeopleNames };
type Who = 'me' | 'everyone';

const headingClass = 'font-mono text-xs uppercase tracking-wide text-[var(--pyre-gold)]';

/** What was asked for, short enough for a line; the whole of it is in the details. */
function inputLine(input: Record<string, unknown>): string {
  return Object.entries(input)
    .filter(([key]) => key !== 'rationale')
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(', ');
}

/** What happened to it: for a suggested change, whether the person applied it. */
export function outcomeOf(call: CallView, name: string): string {
  if (call.outcome === 'failed') return `Refused: ${call.error ?? 'no reason given'}`;
  if (call.outcome === 'started') return 'Did not finish';
  if (!call.action) return 'Read';
  const { status, decidedAt } = call.action;
  const when = decidedAt ? ` ${fmtDateTime(decidedAt)}` : '';
  if (status === 'applied') return `Suggested; ${name} applied it${when}`;
  if (status === 'dismissed') return `Suggested; ${name} dismissed it${when}`;
  return `Suggested; waiting for ${name}`;
}

export function ConnectedApps({ address, isAdmin }: { address: string; isAdmin: boolean }) {
  const [who, setWho] = useState<Who>('me');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async (whose: Who) => {
    setError(null);
    try {
      setAnswer(await sendJson<Answer>(`${API}?who=${whose}`, 'GET'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your apps');
    }
  }, []);
  useEffect(() => void load(who), [load, who]);

  const {
    workingId,
    error: decideError,
    apply,
    dismiss,
  } = useDecideAction((action) => {
    // A change that was refused stays, with the reason; a decided one is done.
    if (action.status === 'applied' || action.status === 'dismissed') void load(who);
    else
      setAnswer(
        (now) =>
          now && {
            ...now,
            waiting: now.waiting.map((w) => (w.id === action.id ? { ...w, ...action } : w)),
          }
      );
  });

  const more = async () => {
    const last = answer?.calls.at(-1);
    if (!last) return;
    setLoadingMore(true);
    try {
      const older = await sendJson<Answer>(
        `${API}?who=${who}&before=${encodeURIComponent(last.at)}`,
        'GET'
      );
      setAnswer(
        (now) =>
          now && {
            ...now,
            calls: [...now.calls, ...older.calls],
            more: older.more,
            people: { ...now.people, ...older.people },
          }
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load more');
    } finally {
      setLoadingMore(false);
    }
  };

  const disconnect = async (app: ConnectedAppView) => {
    const sure = await confirmAction({
      title: `Disconnect ${app.name}?`,
      body: 'It stops working at once. What it did stays on the record, and it can be connected again.',
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!sure) return;
    try {
      await sendJson(`${API}?id=${app.id}`, 'DELETE');
      await load(who);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not disconnect it');
    }
  };

  const nameOf = (email: string) => personName(email, answer?.people);

  return (
    <div className="space-y-6">
      <section className={cardClass} aria-labelledby="connect-app-heading">
        <h2 id="connect-app-heading" className={headingClass}>
          Connect an app
        </h2>
        <p className="mt-2 text-sm text-white/70">
          In your AI app, add a custom connector (also called a remote MCP server) with this
          address. It opens Pyre for you to sign in and approve.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <code className="break-all rounded bg-white/5 px-2 py-1.5 text-sm text-[var(--pyre-creme)]">
            {address}
          </code>
          <CopyButton value={address} label="Copy address" />
        </div>
        <p className="mt-3 text-xs text-white/50">
          It sees what you can see. It can suggest changes, but only you can apply them, here in
          Pyre. Everything it does as you is recorded below.
        </p>
      </section>

      {(error || decideError) && <ErrorBanner>{error ?? decideError}</ErrorBanner>}

      {answer && answer.waiting.length > 0 && (
        <section className={cardClass} aria-labelledby="waiting-heading">
          <h2 id="waiting-heading" className={headingClass}>
            Waiting for you
          </h2>
          <AgentActions
            actions={answer.waiting}
            workingId={workingId}
            onApply={apply}
            onDismiss={dismiss}
          />
        </section>
      )}

      {isAdmin && (
        <fieldset className="flex gap-2">
          <legend className="sr-only">Whose apps to show</legend>
          {(['me', 'everyone'] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              aria-pressed={who === choice}
              className={who === choice ? goldButtonClass : buttonClass}
              onClick={() => setWho(choice)}
            >
              {choice === 'me' ? 'Mine' : 'Everyone'}
            </button>
          ))}
        </fieldset>
      )}

      <section className={cardClass} aria-labelledby="apps-heading">
        <h2 id="apps-heading" className={headingClass}>
          Connected now
        </h2>
        {!answer ? (
          !error && <p className="mt-3 text-xs text-white/40">Loading</p>
        ) : answer.apps.length === 0 ? (
          <p className="mt-3 text-sm text-white/50">No apps are connected.</p>
        ) : (
          <ul className="mt-3 divide-y divide-white/10">
            {answer.apps.map((app) => (
              <li key={app.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="break-words text-sm text-[var(--pyre-creme)]">
                    {app.name}
                    {who === 'everyone' && (
                      <span className="text-white/50"> as {nameOf(app.ownerEmail)}</span>
                    )}
                  </p>
                  <p className="text-xs text-white/50">
                    Connected {timeAgo(app.connectedAt)}
                    {app.lastUsedAt ? `, last used ${timeAgo(app.lastUsedAt)}` : ', not used yet'}
                  </p>
                </div>
                <button
                  type="button"
                  className={buttonClass}
                  aria-label={`Disconnect ${app.name}`}
                  onClick={() => void disconnect(app)}
                >
                  Disconnect
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={cardClass} aria-labelledby="activity-heading">
        <h2 id="activity-heading" className={headingClass}>
          What they did
        </h2>
        {answer && answer.calls.length === 0 && (
          <p className="mt-3 text-sm text-white/50">Nothing yet.</p>
        )}
        {answer && answer.calls.length > 0 && (
          <ul className="mt-3 divide-y divide-white/10">
            {answer.calls.map((call) => (
              <li key={call.id} className="py-2">
                <p className="break-words text-sm text-[var(--pyre-creme)]">
                  {call.appName}
                  {who === 'everyone' && (
                    <span className="text-white/50"> as {nameOf(call.ownerEmail)}</span>
                  )}
                  : {call.action ? call.action.summary : call.title}
                </p>
                <p className="break-words text-xs text-white/50">
                  <time dateTime={call.at}>{fmtDateTime(call.at)}</time>
                  {'. '}
                  {outcomeOf(call, who === 'me' ? 'you' : nameOf(call.ownerEmail))}
                  {call.action && who === 'me' && (
                    <>
                      {'. '}
                      <a className="underline hover:text-white" href={changeHref(call.action.id)}>
                        Open the change
                      </a>
                    </>
                  )}
                </p>
                {Object.keys(call.input).length > 0 && (
                  <details className="mt-1 text-xs text-white/40">
                    <summary className="cursor-pointer truncate">{inputLine(call.input)}</summary>
                    <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words">
                      {JSON.stringify(call.input, null, 2)}
                    </pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
        {answer?.more && (
          <button
            type="button"
            className={`mt-3 ${buttonClass}`}
            disabled={loadingMore}
            onClick={() => void more()}
          >
            {loadingMore ? 'Loading' : 'Older'}
          </button>
        )}
      </section>
    </div>
  );
}
