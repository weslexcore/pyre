// /admin/email-templates/<id>: a template someone made. Its name and the email
// a newsletter or journey step starts from, in the block editor, with a live
// preview. Saved by hand, against the version it was opened at.

import { useEffect, useRef, useState } from 'react';
import { SaveIcon, TrashIcon } from '@/components/admin/ChatIcons';
import { confirmAction } from '@/components/admin/ConfirmDialog';
import { DetailHeader } from '@/components/admin/DetailHeader';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import { BlockEditor } from '@/components/admin/journeys/BlockEditor';
import { iconButtonClass, inputClass } from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson } from '@/lib/client/cachedJson';
import { MERGE_FIELDS } from '@/lib/email/journeys/merge-fields';
import type { BlockContent } from '@/lib/email/journeys/schema';
import type {
  StarterDetailResponse,
  StarterDto,
  StarterPreviewResponse,
} from '@/lib/email/templates/api-types';
import { DescriptionField } from './DescriptionField';
import { errorText, STARTERS_URL, TEMPLATES_URL } from './templatesUi';

/** The one field both newsletters and journey emails can fill in. */
const FIELDS = [{ key: 'firstName', ...MERGE_FIELDS.firstName }];

interface Draft {
  name: string;
  content: BlockContent;
}

const draftOf = ({ name, content }: StarterDto): Draft => ({ name, content });

export function StarterEditor({ starterId }: { starterId: string }) {
  const url = `${STARTERS_URL}/${starterId}`;
  const [saved, setSaved] = useState<StarterDto | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let left = false;
    sendJson<StarterDetailResponse>(url, 'GET').then(
      ({ starter, description }) => {
        if (left) return;
        setDescription(description);
        setSaved(starter);
        setDraft(draftOf(starter));
      },
      (e) => {
        if (!left) setError(errorText(e));
      }
    );
    return () => {
      left = true;
    };
  }, [url]);

  const dirty = !!saved && !!draft && JSON.stringify(draft) !== JSON.stringify(draftOf(saved));
  const deleted = useRef(false);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (!deleted.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (!saved || !draft) {
    return error ? (
      <ErrorBanner>{error}</ErrorBanner>
    ) : (
      <p className="text-sm text-white/40">Loading template...</p>
    );
  }

  const forget = () => {
    invalidateJson(TEMPLATES_URL);
    invalidateJson(STARTERS_URL);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const { starter } = await sendJson<{ starter: StarterDto }>(url, 'PATCH', {
        ...draft,
        baseUpdatedAt: saved.updatedAt,
      });
      forget();
      setSaved(starter);
      // What was typed while it saved stays, as an unsaved change.
      setDraft((now) => (now === draft ? draftOf(starter) : now));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const sure = await confirmAction({
      title: `Delete "${saved.name}"?`,
      body: 'Newsletters and journey emails already started from it stay as they are.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!sure) return;
    try {
      await sendJson(url, 'DELETE');
      deleted.current = true;
      forget();
      window.location.href = '/admin/email-templates';
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <DetailHeader
        back={{ href: '/admin/email-templates', label: 'All templates' }}
        title={
          <input
            className={`${inputClass} w-full max-w-md`}
            aria-label="Template name"
            maxLength={80}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        }
        actions={
          <div className="flex items-center gap-2">
            <span role="status" className="text-xs text-white/45">
              {saving ? 'Saving...' : dirty ? 'Unsaved changes' : 'All changes saved'}
            </span>
            <IconTip label="Delete template">
              <button
                type="button"
                className={`${iconButtonClass} hover:!border-[var(--pyre-red)]/60 hover:!text-[var(--pyre-red)]`}
                aria-label="Delete template"
                onClick={() => void remove()}
              >
                <TrashIcon />
              </button>
            </IconTip>
            <IconTip label="Save">
              <button
                type="button"
                className={iconButtonClass}
                aria-label="Save"
                disabled={!dirty || saving}
                onClick={() => void save()}
              >
                <SaveIcon />
              </button>
            </IconTip>
          </div>
        }
      />
      <p className="text-sm text-white/60">
        A starting point for newsletters and journey emails. Changing it later doesn't change emails
        already started from it.
      </p>
      <DescriptionField templateId={starterId} value={description} onSaved={setDescription} />
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <div className="grid gap-6 xl:grid-cols-2">
        <BlockEditor
          content={draft.content}
          onChange={(content) => setDraft({ ...draft, content })}
          campaign=""
          stepKey="template"
          mergeFields={FIELDS}
          trackLinks={false}
          logoPicker
          formatPicker
          events="template"
        />
        <div className="min-w-0 xl:sticky xl:top-4 xl:self-start">
          <Preview content={draft.content} />
        </div>
      </div>
    </div>
  );
}

function Preview({ content }: { content: BlockContent }) {
  const [preview, setPreview] = useState<StarterPreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const json = JSON.stringify(content);

  useEffect(() => {
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const next = await sendJson<StarterPreviewResponse>(`${STARTERS_URL}/preview`, 'POST', {
          content: JSON.parse(json),
        });
        if (mine !== seq.current) return;
        setPreview(next);
        setError(null);
      } catch (e) {
        if (mine === seq.current) setError(errorText(e));
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [json]);

  return (
    <div className="flex flex-col gap-2">
      {error && <ErrorBanner mono>{error}</ErrorBanner>}
      {preview && (
        <>
          <p className="truncate text-sm">
            <span className="font-mono text-[10px] uppercase tracking-wide text-white/40">
              Subject{' '}
            </span>
            {preview.subject}
          </p>
          <iframe
            title="Email preview"
            srcDoc={preview.html}
            sandbox=""
            className="h-[640px] w-full rounded border border-white/10 bg-white"
          />
        </>
      )}
    </div>
  );
}
