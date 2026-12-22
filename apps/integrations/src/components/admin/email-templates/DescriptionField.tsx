// What a template is for, in the drawer and on its edit page: the words its
// card shows, changed in place and saved on their own.

import { useId, useState } from 'react';
import { EditIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import { buttonClass, goldButtonClass, iconButtonClass, inputClass } from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson } from '@/lib/client/cachedJson';
import { TEMPLATE_DESCRIPTION_MAX } from '@/lib/email/templates/api-types';
import { errorText, TEMPLATES_URL } from './templatesUi';

export function DescriptionField({
  templateId,
  value,
  onSaved,
}: {
  templateId: string;
  value: string;
  onSaved: (description: string) => void;
}) {
  /** What is being typed; null while it is only shown. */
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();

  const stop = () => {
    setDraft(null);
    setError(null);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await sendJson<{ description: string }>(TEMPLATES_URL, 'PATCH', {
        id: templateId,
        description: draft,
      });
      invalidateJson(TEMPLATES_URL);
      onSaved(saved.description);
      setDraft(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  if (draft === null) {
    return (
      <div className="flex items-start justify-between gap-3">
        <p className={`min-w-0 break-words text-sm ${value ? 'text-white/60' : 'text-white/40'}`}>
          {value || 'No description yet.'}
        </p>
        <IconTip label="Edit description">
          <button
            type="button"
            className={iconButtonClass}
            aria-label="Edit description"
            onClick={() => setDraft(value)}
          >
            <EditIcon />
          </button>
        </IconTip>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <textarea
        // biome-ignore lint/a11y/noAutofocus: opened by pressing Edit description
        autoFocus
        rows={3}
        className={`${inputClass} w-full leading-relaxed`}
        aria-label="Description"
        aria-describedby={hintId}
        maxLength={TEMPLATE_DESCRIPTION_MAX}
        value={draft}
        disabled={saving}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          // Leaves the drawer around it open.
          e.stopPropagation();
          stop();
        }}
      />
      <p id={hintId} className="text-xs text-white/45">
        Shown on the template's card. It is never part of the email.
      </p>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <div className="flex gap-2">
        <button
          type="button"
          className={goldButtonClass}
          disabled={saving}
          onClick={() => void save()}
        >
          {saving ? 'Saving...' : 'Save description'}
        </button>
        <button type="button" className={buttonClass} disabled={saving} onClick={stop}>
          Cancel
        </button>
      </div>
    </div>
  );
}
