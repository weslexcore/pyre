// "Start from a template", over the block editor of a newsletter or a journey
// email: replaces the email with a copy of a template someone made on
// /admin/email-templates. Nothing shows until there is one.

import { confirmAction } from '@/components/admin/ConfirmDialog';
import { compactSelectClass } from '@/components/admin/ui';
import { useCachedJson } from '@/lib/client/cachedJson';
import type { BlockContent } from '@/lib/email/journeys/schema';
import type { StarterListResponse } from '@/lib/email/templates/api-types';
import { STARTERS_URL } from './templatesUi';

export function StarterPicker({ onPick }: { onPick: (content: BlockContent) => void }) {
  const { data } = useCachedJson<StarterListResponse>(STARTERS_URL);
  if (!data || data.starters.length === 0) return null;

  const pick = async (id: string) => {
    const starter = data.starters.find((entry) => entry.id === id);
    if (!starter) return;
    const sure = await confirmAction({
      title: `Start from "${starter.name}"?`,
      body: 'It replaces the subject and everything written in this email.',
      confirmLabel: 'Replace',
    });
    if (sure) onPick(starter.content);
  };

  return (
    <select
      className={`${compactSelectClass} w-full sm:w-auto sm:self-start`}
      aria-label="Start from a template"
      value=""
      onChange={(e) => void pick(e.target.value)}
    >
      <option value="">Start from a template...</option>
      {data.starters.map((starter) => (
        <option key={starter.id} value={starter.id}>
          {starter.name}
        </option>
      ))}
    </select>
  );
}
