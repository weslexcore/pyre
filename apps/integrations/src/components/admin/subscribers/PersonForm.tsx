// Edits someone's name and phone number, inside their profile.

import { useEffect, useId, useRef, useState } from 'react';
import { CloseIcon, SaveIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import { Field } from '@/components/admin/journeys/Field';
import { iconButtonClass, inputClass } from '@/components/admin/ui';
import { formatPhone, phoneOf } from '@/lib/boards/validate';
import { sendJson } from '@/lib/client/api';
import type { PersonDto } from '@/lib/email/newsletter/api-types';

const KEPT =
  "What you save here is kept when Momence sends its own. Empty the field to go back to Momence's.";

const FIELDS = [
  { key: 'firstName', label: 'First name', type: 'text' },
  { key: 'lastName', label: 'Last name', type: 'text' },
  { key: 'phone', label: 'Phone', type: 'tel' },
] as const;

export function PersonForm({
  person,
  onSaved,
  onCancel,
}: {
  person: PersonDto;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const id = useId();
  const firstRef = useRef<HTMLInputElement>(null);
  const [before] = useState({
    firstName: person.firstName,
    lastName: person.lastName,
    phone: person.phone ? formatPhone(phoneOf(person.phone) ?? person.phone) : '',
  });
  const [values, setValues] = useState(before);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only what changed is sent: the rest stays Momence's to update.
  const changed = FIELDS.filter(({ key }) => values[key].trim() !== before[key]);

  useEffect(() => firstRef.current?.focus({ preventScroll: true }), []);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await sendJson('/api/admin/subscribers/person', 'PATCH', {
        email: person.email,
        ...Object.fromEntries(changed.map(({ key }) => [key, values[key]])),
      });
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  return (
    <form
      aria-label="Edit details"
      className="flex flex-col gap-4 rounded border border-white/10 bg-white/[0.03] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map(({ key, label, type }, index) => (
          <Field key={key} label={label} htmlFor={`${id}-${key}`} tip={KEPT}>
            <input
              ref={index === 0 ? firstRef : undefined}
              id={`${id}-${key}`}
              type={type}
              className={inputClass}
              value={values[key]}
              maxLength={100}
              autoComplete="off"
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
            />
          </Field>
        ))}
      </div>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <div className="flex justify-end gap-2">
        <IconTip label="Cancel">
          <button
            type="button"
            aria-label="Cancel"
            className={iconButtonClass}
            disabled={saving}
            onClick={onCancel}
          >
            <CloseIcon />
          </button>
        </IconTip>
        <IconTip label={saving ? 'Saving' : 'Save'}>
          <button
            type="submit"
            aria-label="Save"
            aria-busy={saving}
            className={`${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`}
            disabled={saving || changed.length === 0}
          >
            <SaveIcon />
          </button>
        </IconTip>
      </div>
    </form>
  );
}
