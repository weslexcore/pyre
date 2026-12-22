// The open conversation's name in the chat's top bar. Clicking it turns it
// into a field: Enter or leaving the field keeps the new name, Escape puts
// the old one back. A routine's conversation is named after the routine and
// is not renamed here.
import { useState } from 'react';
import { TYPED_TITLE_MAX_LENGTH } from '@/lib/knowledge/history';

const titleClass = 'min-w-0 flex-1 truncate text-left text-sm font-semibold text-white/85';

export function ConversationTitle({
  title,
  editable,
  onRename,
}: {
  title: string | null;
  editable: boolean;
  onRename: (title: string) => void;
}) {
  const [editing, setEditing] = useState(false);

  if (!title) return <span className="flex-1" />;
  if (!editable) {
    return (
      <p className={titleClass} title={title}>
        {title}
      </p>
    );
  }
  if (!editing) {
    return (
      <button
        type="button"
        className={`${titleClass} hover:text-white`}
        title="Rename this conversation"
        onClick={() => setEditing(true)}
      >
        {title}
      </button>
    );
  }
  return (
    <input
      // biome-ignore lint/a11y/noAutofocus: the field only exists because the title was just pressed
      autoFocus
      aria-label="Conversation name"
      className="min-w-0 flex-1 rounded border border-white/30 bg-white/5 px-2 py-0.5 text-sm font-semibold text-[var(--pyre-creme)] focus:outline-none"
      defaultValue={title}
      maxLength={TYPED_TITLE_MAX_LENGTH}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        setEditing(false);
        onRename(e.currentTarget.value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          // Leaves with the old name, so the blur that follows changes nothing.
          e.currentTarget.value = title;
          e.currentTarget.blur();
        }
      }}
    />
  );
}
