// A template's words as plain lines, for diffs (revision history, the
// suggestion card). Client-safe.

import type { TemplateDoc } from './schema';

type AnyBlock = TemplateDoc['content']['blocks'][number];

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
