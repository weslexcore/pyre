// /admin/email-templates/[key]: the words of one coded email (lib/email/
// templates). Edits a local draft of the subject, preview line and blocks,
// previews it with the template's sample data, and saves it as a new
// revision, compare-and-swap like a journey. Slots are the coded sections
// (booking details, shift lists): they can be moved, and optional ones
// removed, but their words come from code. Sends switch to the saved words
// at once (within the 30-second cache); the live/whitelist gate is unchanged.

import { useEffect, useMemo, useRef, useState } from 'react';
import { DetailHeader } from '@/components/admin/DetailHeader';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { BlockEditor, type EditorMergeField } from '@/components/admin/journeys/BlockEditor';
import { badgeClass, sectionHeading } from '@/components/admin/journeys/journeyUi';
import { SopDiff } from '@/components/admin/SopDiff';
import { buttonClass, compactInputClass, goldButtonClass } from '@/components/admin/ui';
import { ApiError, sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import { fmtDateTime } from '@/lib/client/format';
import type {
  TemplateDetailResponse,
  TemplatePreviewResponse,
} from '@/lib/email/templates/api-types';
import {
  type EditableTemplateKey,
  TEMPLATE_CATALOG,
  TEMPLATE_GROUP_LABELS,
} from '@/lib/email/templates/catalog';
import { type TemplateDoc, templateDocSchema } from '@/lib/email/templates/schema';
import { templateDocText } from '@/lib/email/templates/text';
import { DescriptionField } from './DescriptionField';

/** BlockEditor's shape: the preheader is its "preview", the rest flattened. */
interface Draft {
  subject: string;
  preview: string;
  background: string;
  logo?: string;
  blocks: TemplateDoc['content']['blocks'];
}

const toDraft = (doc: TemplateDoc): Draft => ({
  subject: doc.subject,
  preview: doc.preheader,
  background: doc.content.background,
  logo: doc.content.logo,
  blocks: doc.content.blocks,
});

const toDoc = (draft: Draft): TemplateDoc => ({
  subject: draft.subject,
  preheader: draft.preview,
  content: {
    background: draft.background,
    ...(draft.logo ? { logo: draft.logo } : {}),
    blocks: draft.blocks,
  } as TemplateDoc['content'],
});

const MERGE_TIP =
  "Fills in from this email's own data. {{field|text}} sends text when the field is empty. " +
  '{{#if field}}...{{else}}...{{/if}} keeps words only when a field has a value (yes/no fields are set when true).';

export function TemplateEditor({ templateKey }: { templateKey: EditableTemplateKey }) {
  const meta = TEMPLATE_CATALOG[templateKey];
  const url = `/api/admin/email-templates/${templateKey}`;
  const { data, error, reload, setData } = useCachedJson<TemplateDetailResponse>(url, {
    maxAgeMs: 5_000,
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ message: string; issues?: string[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const savedJson = data?.doc ? JSON.stringify(toDraft(data.doc)) : null;

  // Seed from the server copy, and re-seed when a newer revision arrives
  // while nothing is being edited.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-seed only when the server copy changes
  useEffect(() => {
    if (!data?.doc) return;
    const clean = draft === null || JSON.stringify(draft) === savedJsonAt.current;
    if (clean || baseRevision === null) {
      setDraft(toDraft(data.doc));
      setBaseRevision(data.revision);
    }
    savedJsonAt.current = savedJson;
  }, [data?.revision, savedJson]);
  const savedJsonAt = useRef<string | null>(null);

  const dirty = !!draft && savedJson !== null && JSON.stringify(draft) !== savedJson;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const mergeFields = useMemo<EditorMergeField[]>(
    () =>
      Object.entries(meta.fields).map(([key, field]) => ({
        key,
        label: field.flag ? `${field.label} (yes/no)` : field.label,
        sample: data?.sampleValues[key] || undefined,
      })),
    [meta, data?.sampleValues]
  );
  const slots = useMemo(
    () => Object.entries(meta.slots ?? {}).map(([name, slot]) => ({ name, ...slot })),
    [meta]
  );

  if (error) return <ErrorBanner>{error}</ErrorBanner>;
  if (!data) return <p className="text-sm text-white/40">Loading email...</p>;
  if (!data.doc) {
    return (
      <ErrorBanner>
        {data.docError
          ? `The saved words for this email are not valid (${data.docError}), so it sends from its code version.`
          : 'This email has no saved words yet (the migration that adds them has not run), so it sends from its code version.'}
      </ErrorBanner>
    );
  }
  if (!draft) return <p className="text-sm text-white/40">Loading email...</p>;

  const readOnly = !data.canEdit;

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      // Plain fetch rather than sendJson: a 400 carries the list of problems.
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doc: toDoc(draft), baseRevision, note }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) {
        setSaveError({ message: body.error ?? `HTTP ${res.status}`, issues: body.issues });
        return;
      }
      setNote('');
      setNotice('Saved. Emails sent from now on use these words.');
      setDraft(null);
      setBaseRevision(null);
      await reload();
    } catch (e) {
      setSaveError({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <DetailHeader
        back={{ href: '/admin/email-templates', label: 'All email templates' }}
        title={<h2 className="text-xl font-semibold text-[var(--pyre-creme)]">{meta.label}</h2>}
        meta={
          <p className="mt-0.5 text-xs text-white/50">
            {TEMPLATE_GROUP_LABELS[meta.group]} · <span className="font-mono">{templateKey}</span> ·
            revision {data.revision}
            {data.updatedAt && ` · saved ${fmtDateTime(data.updatedAt)}`}
            {data.updatedBy && ` by ${data.updatedBy}`}{' '}
            <span className={badgeClass(data.live ? 'on' : 'test')}>
              {data.live ? 'live' : 'gated'}
            </span>
          </p>
        }
        actions={
          !readOnly && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                className={`${compactInputClass} w-56`}
                placeholder="What changed (optional)"
                aria-label="What changed"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <button
                type="button"
                className={buttonClass}
                disabled={!dirty || saving}
                onClick={() => data.doc && setDraft(toDraft(data.doc))}
              >
                Discard
              </button>
              <button
                type="button"
                className={goldButtonClass}
                disabled={!dirty || saving}
                onClick={() => void save()}
              >
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          )
        }
      />

      <DescriptionField
        templateId={templateKey}
        value={data.description}
        onSaved={(description) => setData((prev) => (prev ? { ...prev, description } : prev))}
      />
      {meta.warning && <ErrorBanner>{meta.warning}</ErrorBanner>}
      {readOnly && (
        <p className="rounded border border-white/10 bg-white/5 px-3 py-2 text-sm text-white/60">
          Staff emails are edited by admins only. You can read the words and the preview here.
        </p>
      )}
      {notice && <p className="text-sm text-emerald-400">{notice}</p>}
      {saveError && (
        <ErrorBanner>
          {saveError.message}
          {saveError.issues && (
            <ul className="mt-1 list-disc pl-5">
              {saveError.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
        </ErrorBanner>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <fieldset disabled={readOnly} className="min-w-0">
          <BlockEditor
            content={draft}
            onChange={setDraft}
            campaign=""
            stepKey={templateKey}
            mergeFields={mergeFields}
            mergeTip={MERGE_TIP}
            slots={slots}
            trackLinks={false}
            autoBackground={
              meta.autoBackground ? 'Each session type sends with its own background.' : undefined
            }
          />
        </fieldset>
        <div className="xl:sticky xl:top-4 xl:self-start">
          <TemplatePreview
            templateKey={templateKey}
            doc={toDoc(draft)}
            viewerEmail={data.viewerEmail}
          />
        </div>
      </div>

      <section className="flex flex-col gap-2">
        <button
          type="button"
          className={`${sectionHeading} self-start hover:text-white/70`}
          aria-expanded={showHistory}
          onClick={() => setShowHistory(!showHistory)}
        >
          History ({data.revisions.length}) {showHistory ? '-' : '+'}
        </button>
        {showHistory && (
          <ul className="flex flex-col gap-2">
            {data.revisions.map((rev, i) => {
              const parsed = templateDocSchema.safeParse(rev.doc);
              const previous = data.revisions[i + 1];
              const before = previous ? templateDocSchema.safeParse(previous.doc) : null;
              return (
                <li key={rev.revision} className="rounded border border-white/10 p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <span className="font-mono">#{rev.revision}</span> ·{' '}
                      {fmtDateTime(rev.createdAt)}
                      {rev.editedBy && ` · ${rev.editedBy}`}
                      {rev.note && <span className="text-white/60"> · {rev.note}</span>}
                    </span>
                    {!readOnly && parsed.success && rev.revision !== data.revision && (
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() => {
                          setDraft(toDraft(parsed.data));
                          setNotice(
                            `Loaded revision ${rev.revision} into the editor. Save to bring it back.`
                          );
                        }}
                      >
                        Load into editor
                      </button>
                    )}
                  </div>
                  {parsed.success && before?.success && (
                    <SopDiff
                      before={templateDocText(before.data)}
                      after={templateDocText(parsed.data)}
                      context={2}
                      className="max-h-64"
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function TemplatePreview({
  templateKey,
  doc,
  viewerEmail,
}: {
  templateKey: string;
  doc: TemplateDoc;
  viewerEmail: string;
}) {
  const [preview, setPreview] = useState<TemplatePreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testTo, setTestTo] = useState(viewerEmail);
  const [testState, setTestState] = useState<string | null>(null);
  const seq = useRef(0);
  const docJson = JSON.stringify(doc);

  useEffect(() => {
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const result = await sendJson<TemplatePreviewResponse>(
          `/api/admin/email-templates/${templateKey}/preview`,
          'POST',
          { doc: JSON.parse(docJson) }
        );
        if (mine !== seq.current) return;
        setPreview(result);
        setError(null);
      } catch (e) {
        if (mine !== seq.current) return;
        setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [templateKey, docJson]);

  const sendTest = async () => {
    setTestState('Sending...');
    try {
      const result = await sendJson<{ to: string }>(
        `/api/admin/email-templates/${templateKey}/test-send`,
        'POST',
        { doc, to: testTo }
      );
      setTestState(`Sent to ${result.to}`);
    } catch (e) {
      setTestState(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-xs text-white/40">Filled with sample data.</p>
      {error && <ErrorBanner mono>{error}</ErrorBanner>}
      {preview && (
        <>
          <p className="truncate text-sm">
            <span className="font-mono text-[10px] uppercase tracking-wide text-white/40">
              Subject{' '}
            </span>
            {preview.subject}
          </p>
          {preview.issues.length > 0 && (
            <ErrorBanner mono>
              Can't be saved yet:
              <ul className="mt-1 list-disc pl-5">
                {preview.issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            </ErrorBanner>
          )}
          <iframe
            title="Email preview"
            srcDoc={preview.html}
            sandbox=""
            className="h-[640px] w-full rounded border border-white/10 bg-white"
          />
        </>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          className={`${compactInputClass} min-w-0 flex-1`}
          value={testTo}
          onChange={(e) => setTestTo(e.target.value)}
          aria-label="Send a test to"
        />
        <button type="button" className={buttonClass} onClick={() => void sendTest()}>
          Send test
        </button>
      </div>
      {testState && <p className="font-mono text-xs text-white/50">{testState}</p>}
    </div>
  );
}
