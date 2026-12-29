// Shared bits for the /admin/email-templates list and its drawer.

import { EditIcon, TrashIcon } from '@/components/admin/ChatIcons';
import { IconTip } from '@/components/admin/IconTip';
import { badgeClass } from '@/components/admin/journeys/journeyUi';
import { iconButtonClass } from '@/components/admin/ui';
import type { TemplateListItem } from '@/lib/email/templates/api-types';
import { templateHref } from '@/lib/email/templates/catalog';

export const TEMPLATES_URL = '/api/admin/email-templates';
export const STARTERS_URL = '/api/admin/email-starters';

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const TEMPLATE_FILTERS = ['All', 'Live', 'Gated', 'Starters'] as const;
export type TemplateFilter = (typeof TEMPLATE_FILTERS)[number];

/** A short status, the badge tone it shows in, and what it means. */
export function templateStatus(template: TemplateListItem): {
  text: string;
  tone: 'on' | 'off' | 'test';
  hint: string;
} {
  if (template.kind === 'starter') {
    return {
      text: 'Starter',
      tone: 'off',
      hint: 'A starting point for a newsletter or a journey email. Never sends by itself.',
    };
  }
  return template.live
    ? { text: 'Live', tone: 'on', hint: 'Sends to everyone it is meant for.' }
    : { text: 'Gated', tone: 'test', hint: 'Sends only to the whitelist.' };
}

export function matchesFilter(template: TemplateListItem, filter: TemplateFilter): boolean {
  switch (filter) {
    case 'All':
      return true;
    case 'Starters':
      return template.kind === 'starter';
    default:
      return templateStatus(template).text === filter;
  }
}

/** Every word is in its name, what it is for, who gets it or its key. */
export function matchesSearch(template: TemplateListItem, query: string): boolean {
  const text = [
    template.name,
    template.description,
    ...(template.kind === 'builtin' ? [template.group, template.id] : [template.content.subject]),
  ]
    .join(' ')
    .toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export function StatusBadge({ template }: { template: TemplateListItem }) {
  const status = templateStatus(template);
  return (
    <>
      {template.kind === 'starter' && template.content.format && (
        <span className={badgeClass('off')}>
          {template.content.format === 'plain' ? 'Plain text' : 'HTML'}
        </span>
      )}
      <span className={badgeClass(status.tone)} title={status.hint}>
        {status.text}
      </span>
    </>
  );
}

/**
 * Edit and Delete, on the card and in the drawer. An email written on another
 * page or one this person may not change has no Edit; only a template someone
 * made can be deleted, since the app sends the others.
 */
export function TemplateActions({
  template,
  onDelete,
}: {
  template: TemplateListItem;
  onDelete: () => void;
}) {
  return (
    <>
      {template.canEdit && (
        <IconTip label="Edit">
          <a
            href={templateHref(template.id)}
            className={iconButtonClass}
            aria-label={`Edit ${template.name}`}
          >
            <EditIcon />
          </a>
        </IconTip>
      )}
      {template.kind === 'starter' && (
        <IconTip label="Delete">
          <button
            type="button"
            className={`${iconButtonClass} hover:!border-[var(--pyre-red)]/60 hover:!text-[var(--pyre-red)]`}
            aria-label={`Delete ${template.name}`}
            onClick={onDelete}
          >
            <TrashIcon />
          </button>
        </IconTip>
      )}
    </>
  );
}
