// Types a new tag, or picks one of ours already in use.

import { useId, useState } from 'react';
import { PlusIcon } from '@/components/admin/ChatIcons';
import { IconTip } from '@/components/admin/IconTip';
import { compactInputClass, iconButtonClass } from '@/components/admin/ui';
import { useCachedJson } from '@/lib/client/cachedJson';
import type { OwnTagsResponse } from '@/lib/email/newsletter/api-types';

export const TAGS_API = '/api/admin/subscribers/tags';

export function TagForm({
  busy,
  onAdd,
}: {
  busy: boolean;
  /** Whether it was added: what was typed stays if not. */
  onAdd: (tag: string) => Promise<boolean>;
}) {
  const id = useId();
  const [tag, setTag] = useState('');
  const { data } = useCachedJson<OwnTagsResponse>(TAGS_API, { freshMs: 0 });
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (tag.trim() && (await onAdd(tag.trim()))) setTag('');
      }}
    >
      <input
        className={`${compactInputClass} w-36`}
        aria-label="New tag"
        placeholder="Add a tag"
        maxLength={60}
        list={`${id}-tags`}
        autoComplete="off"
        value={tag}
        onChange={(e) => setTag(e.target.value)}
      />
      <datalist id={`${id}-tags`}>
        {data?.tags.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <IconTip label="Add tag">
        <button
          type="submit"
          aria-label="Add tag"
          className={iconButtonClass}
          disabled={busy || !tag.trim()}
        >
          <PlusIcon />
        </button>
      </IconTip>
    </form>
  );
}
