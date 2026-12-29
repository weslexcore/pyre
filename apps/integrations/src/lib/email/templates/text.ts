// A template's words as plain lines, for diffs (revision history, the
// suggestion card). Client-safe.

import type { EmailBlock } from '../journeys/schema';
import type { TemplateDoc } from './schema';

type AnyBlock = TemplateDoc['content']['blocks'][number] | EmailBlock;

function blockLines(block: AnyBlock): string[] {
  switch (block.type) {
    case 'heading':
      return [`# ${block.text}`];
    case 'paragraph':
      return block.text.split('\n');
    case 'list':
      return block.items.map((item) => `- ${item}`);
    case 'button':
      return [`[button] ${block.label} -> ${block.url}`];
    case 'divider':
      return ['---'];
    case 'image':
      return [`[image] ${block.alt || block.src}`];
    case 'signoff':
      return [`[sign-off] ${block.text}`];
    case 'event':
      return [
        `[event] ${block.tags ? `next ${block.limit} tagged ${block.tags.join(' or ') || '(none chosen)'}` : (block.event?.title ?? block.eventId ?? 'not picked yet')}${block.image ? '' : ' (no picture)'}`,
        ...(block.title ? [`# ${block.title}`] : []),
        ...block.text.split('\n'),
        ...(block.buttonLabel ? [`[button] ${block.buttonLabel}`] : []),
      ];
    case 'slot':
      return [`[section: ${block.name}]`];
    default:
      return [];
  }
}

export function templateDocText(doc: TemplateDoc): string {
  return [
    `Subject: ${doc.subject}`,
    `Preview: ${doc.preheader}`,
    `Background: ${doc.content.background}`,
    '',
    ...doc.content.blocks.flatMap((block) => [...blockLines(block), '']),
  ]
    .join('\n')
    .trimEnd();
}
