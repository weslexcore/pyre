// One template, opened from its card: what it is for, whether it is live, and
// the email as it would arrive. An email the app sends is drawn with sample
// data (its props, folded away until wanted) and can be sent as a test.

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import {
  buttonClass,
  compactInputClass,
  pillClass,
  sectionHeading,
} from '@/components/admin/journeys/journeyUi';
import { SideDrawer } from '@/components/admin/SideDrawer';
import { sendJson } from '@/lib/client/api';
import type { BuiltInTemplate, TemplateListItem } from '@/lib/email/templates/api-types';
import { DescriptionField } from './DescriptionField';
import { errorText, STARTERS_URL, StatusBadge, TemplateActions } from './templatesUi';

interface Drawn {
  subject: string;
  html: string;
}

/** Draws the email from what `url` is sent, again whenever that changes. */
function useDrawn(url: string, body: unknown): { drawn: Drawn | null; error: string | null } {
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const json = JSON.stringify(body);
  useEffect(() => {
    const mine = ++seq.current;
    sendJson<Drawn>(url, 'POST', JSON.parse(json)).then(
      (result) => {
        if (mine !== seq.current) return;
        setDrawn(result);
        setError(null);
      },
      (e) => {
        if (mine === seq.current) setError(errorText(e));
      }
    );
    return () => {
      seq.current++;
    };
  }, [url, json]);
  return { drawn, error };
}

function EmailFrame({ drawn, error }: { drawn: Drawn | null; error: string | null }) {
  return (
    <div className="flex flex-col gap-2">
      {error && <ErrorBanner mono>{error}</ErrorBanner>}
      {drawn ? (
        <>
          <p className="break-words text-sm">
            <span className="font-mono text-[10px] uppercase tracking-wide text-white/40">
              Subject{' '}
            </span>
            {drawn.subject}
          </p>
          {/* Empty sandbox: styles render, scripts in the email don't. */}
          <iframe
            title="Email preview"
            srcDoc={drawn.html}
            sandbox=""
            className="h-[65vh] w-full rounded border border-white/10 bg-white"
          />
        </>
      ) : (
        !error && <p className="text-sm text-white/40">Loading preview...</p>
      )}
    </div>
  );
}

export function TemplateDrawer({
  template,
  sessionTypes,
  viewerEmail,
  gateDisabled,
  error,
  onDescribed,
  onSetLive,
  onDelete,
  canClose,
  onClose,
}: {
  template: TemplateListItem;
  sessionTypes: string[];
  viewerEmail: string;
  /** The live switch can't be used: it is saving, or can't be read. */
  gateDisabled: boolean;
  /** Why the last change here didn't save. */
  error: string | null;
  onDescribed: (description: string) => void;
  /** true or false sets it here; null goes back to how the app is set up. */
  onSetLive: (live: boolean | null) => void;
  onDelete: () => void;
  canClose: () => boolean;
  onClose: () => void;
}) {
  return (
    <SideDrawer
      title={template.name}
      meta={
        <>
          <StatusBadge template={template} />
          {template.kind === 'builtin' && (
            <span className="font-mono text-[11px] text-white/45">
              To {template.group.toLowerCase()} · {template.id}
            </span>
          )}
        </>
      }
      actions={<TemplateActions template={template} onDelete={onDelete} />}
      canClose={canClose}
      onClose={onClose}
    >
      <div className="flex flex-col gap-4">
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <DescriptionField
          templateId={template.id}
          value={template.description}
          onSaved={onDescribed}
        />
        {template.kind === 'starter' ? (
          <>
            <p className="text-sm text-white/60">
              Start a newsletter or a journey email from this with "Start from a template" in its
              editor. It never sends by itself.
            </p>
            <StarterPreview content={template.content} />
          </>
        ) : (
          <>
            {template.writtenOn && (
              <p className="text-sm text-white/60">
                Its words are written in{' '}
                <a href={template.writtenOn.href} className="underline hover:text-white">
                  {template.writtenOn.label}
                </a>
                .
              </p>
            )}
            <LiveSwitch template={template} disabled={gateDisabled} onSetLive={onSetLive} />
            <BuiltInPreview
              template={template}
              sessionTypes={template.id === 'confirmation' ? sessionTypes : []}
              viewerEmail={viewerEmail}
            />
          </>
        )}
      </div>
    </SideDrawer>
  );
}

function StarterPreview({ content }: { content: unknown }) {
  return <EmailFrame {...useDrawn(`${STARTERS_URL}/preview`, { content })} />;
}

function LiveSwitch({
  template,
  disabled,
  onSetLive,
}: {
  template: BuiltInTemplate;
  disabled: boolean;
  onSetLive: (live: boolean | null) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-white/10 bg-white/[0.03] p-3">
      <p className="min-w-0 text-sm text-white/70">
        {template.live
          ? 'Live: sends to everyone it is meant for.'
          : 'Gated: sends only to the whitelist.'}
      </p>
      <div className="flex flex-wrap gap-2">
        {template.liveSource === 'db' && (
          <button
            type="button"
            className={buttonClass}
            disabled={disabled}
            title="Go back to how the app is set up, rather than the choice made here"
            onClick={() => onSetLive(null)}
          >
            Use default
          </button>
        )}
        <button
          type="button"
          className={buttonClass}
          disabled={disabled}
          onClick={() => onSetLive(!template.live)}
        >
          {template.live ? 'Gate it' : 'Make it live'}
        </button>
      </div>
    </div>
  );
}

function BuiltInPreview({
  template,
  sessionTypes,
  viewerEmail,
}: {
  template: BuiltInTemplate;
  /** Offered as presets; the booking confirmation's words differ by them. */
  sessionTypes: string[];
  viewerEmail: string;
}) {
  const sample = JSON.stringify(template.props, null, 2);
  // What the box says, and the last of it that was drawn.
  const [text, setText] = useState(sample);
  const [props, setProps] = useState(template.props);
  const [invalid, setInvalid] = useState<string | null>(null);
  const { drawn, error } = useDrawn('/api/admin/email-preview', { template: template.id, props });

  const apply = (next: string) => {
    setText(next);
    try {
      setProps(JSON.parse(next));
      setInvalid(null);
    } catch (e) {
      setInvalid(`Not valid JSON: ${errorText(e)}`);
    }
  };

  return (
    <>
      <EmailFrame drawn={drawn} error={error} />
      <SendTest template={template.id} props={props} viewerEmail={viewerEmail} />
      <Folded title="Props">
        <p className="text-xs text-white/45">
          The sample data the preview and the test are filled with. A real send has its own.
        </p>
        {sessionTypes.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {sessionTypes.map((sessionType) => (
              <button
                key={sessionType}
                type="button"
                className={pillClass(props.sessionType === sessionType)}
                aria-pressed={props.sessionType === sessionType}
                onClick={() => apply(JSON.stringify({ ...props, sessionType }, null, 2))}
              >
                {sessionType}
              </button>
            ))}
          </div>
        )}
        <textarea
          className={`${compactInputClass} w-full resize-y font-mono text-xs leading-relaxed`}
          rows={14}
          spellCheck={false}
          aria-label="Props"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {invalid && <ErrorBanner mono>{invalid}</ErrorBanner>}
        <div className="flex gap-2">
          <button type="button" className={buttonClass} onClick={() => apply(text)}>
            Update preview
          </button>
          <button type="button" className={buttonClass} onClick={() => apply(sample)}>
            Reset
          </button>
        </div>
      </Folded>
    </>
  );
}

function SendTest({
  template,
  props,
  viewerEmail,
}: {
  template: string;
  props: Record<string, unknown>;
  viewerEmail: string;
}) {
  const [to, setTo] = useState(viewerEmail);
  const [state, setState] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const send = async () => {
    setSending(true);
    setState('Sending...');
    try {
      const sent = await sendJson<{ to: string }>('/api/admin/email-test-send', 'POST', {
        template,
        props,
        to: to.trim(),
      });
      setState(`Sent to ${sent.to}`);
    } catch (e) {
      setState(errorText(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <input
          type="email"
          className={`${compactInputClass} min-w-0 flex-1`}
          aria-label="Send a test to"
          placeholder="you@pyresauna.com"
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
        <button
          type="button"
          className={buttonClass}
          disabled={sending || !to.trim()}
          onClick={() => void send()}
        >
          Send test
        </button>
      </div>
      {state && (
        <p role="status" className="font-mono text-xs text-white/50">
          {state}
        </p>
      )}
    </div>
  );
}

/** A part of the drawer that starts folded. */
function Folded({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <section className="border-t border-white/10 pt-3">
      <button
        type="button"
        className={`${sectionHeading} flex w-full items-center gap-1.5 hover:text-white/70`}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
        {title}
      </button>
      <div id={bodyId} hidden={!open} className={open ? 'mt-3 flex flex-col gap-3' : ''}>
        {children}
      </div>
    </section>
  );
}
