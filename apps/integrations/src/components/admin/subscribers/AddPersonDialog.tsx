// Puts one person on the mailing list by hand.

import { useId, useRef, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { Field } from '@/components/admin/journeys/Field';
import { Modal, modalPanelClass } from '@/components/admin/Modal';
import { buttonClass, goldButtonClass, inputClass } from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';

const FIELDS = [
  { key: 'firstName', label: 'First name', type: 'text' },
  { key: 'lastName', label: 'Last name', type: 'text' },
  { key: 'email', label: 'Email', type: 'email' },
  { key: 'phone', label: 'Phone (optional)', type: 'tel' },
] as const;

export function AddPersonDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (email: string) => void;
}) {
  const id = useId();
  const firstRef = useRef<HTMLInputElement>(null);
  const [person, setPerson] = useState({ firstName: '', lastName: '', email: '', phone: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await sendJson('/api/admin/subscribers', 'POST', person);
      onAdded(person.email.trim().toLowerCase());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  return (
    <Modal
      labelledBy={`${id}-heading`}
      onClose={onClose}
      initialFocus={firstRef}
      panelClassName={`${modalPanelClass} max-h-[90dvh] max-w-md overflow-y-auto`}
    >
      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id={`${id}-heading`} className="text-lg font-semibold">
          Add a person
        </h2>
        {FIELDS.map(({ key, label, type }, index) => (
          <Field key={key} label={label} htmlFor={`${id}-${key}`}>
            <input
              ref={index === 0 ? firstRef : undefined}
              id={`${id}-${key}`}
              type={type}
              className={inputClass}
              value={person[key]}
              maxLength={key === 'email' ? 254 : 100}
              required={key === 'email'}
              autoComplete="off"
              onChange={(e) => setPerson({ ...person, [key]: e.target.value })}
            />
          </Field>
        ))}
        <p className="text-xs text-white/45">
          They will get the welcome email, if its journey is on, and every newsletter from now on.
          Only add people who asked to hear from us.
        </p>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <div className="flex justify-end gap-2">
          <button type="button" className={buttonClass} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className={goldButtonClass}
            disabled={saving || !person.email.trim()}
          >
            {saving ? 'Adding...' : 'Add'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
