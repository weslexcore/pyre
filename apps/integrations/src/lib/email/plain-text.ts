// Plain text emails: a newsletter, journey email or template with
// `format: 'plain'`. The words are sent exactly as typed, as the email's only
// part: no layout, photo, logo or Markdown (src/emails/plain.ts adds the
// footer). Client-safe, so the editor can turn a designed email into one.

import type { BlockContent, EmailBlock, EmailBlockInput } from '@/lib/email/journeys/schema';

export const isPlain = (content: { format?: string }): boolean => content.format === 'plain';

/** Markdown as someone would have typed it without: marks gone, links written out. */
export function markdownToPlain(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\(\s*<?([^\s)>]+)>?[^)]*\)/g, (_, label: string, url: string) =>
      label.trim() === url ? url : `${label} (${url})`
    )
    .replace(/<((?:https?:\/\/|mailto:)[^\s>]+)>/g, '$1')
    .replace(/^ {0,3}#{1,6}\s+/gm, '')
    .replace(/(\*\*|__|~~)(\S|\S.*?\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(\S|\S[^*\n]*?\S)\*(?![\w*])/gm, '$1$2')
    .replace(/(^|[^\w{])_(\S|\S[^_\n]*?\S)_(?![\w}])/gm, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1');
}

/** One block's words. `markdown` reads the blocks a designed email writes in Markdown. */
function blockWords(block: EmailBlockInput, markdown: (text: string) => string): string {
  switch (block.type) {
    case 'heading':
      return block.text;
    case 'paragraph':
    case 'signoff':
      return markdown(block.text);
    case 'list':
      return block.items
        .filter((item) => item.trim())
        .map((item) => `- ${markdown(item)}`)
        .join('\n');
    case 'button':
      return block.label && block.url ? `${block.label}: ${block.url}` : '';
    case 'divider':
      return '---';
    // A picture can't be sent as text. An event is turned into the blocks above
    // before an email is drawn (lib/email/events), and kept as it is until then.
    case 'image':
    case 'event':
      return '';
  }
}

/** The blocks' words, a blank line between each. */
export function plainWords(
  blocks: readonly EmailBlockInput[],
  markdown: (text: string) => string = (text) => text
): string {
  return blocks
    .map((block) => blockWords(block, markdown).trim())
    .filter(Boolean)
    .join('\n\n');
}

/** A new event block, or one from a designed email, with its Markdown taken out. */
export const plainEventBlock = <B extends Extract<EmailBlock, { type: 'event' }>>(block: B): B => ({
  ...block,
  text: markdownToPlain(block.text),
});

/** A designed email's words as a plain text one: one run of text, split only by its events. */
export function toPlainContent(content: BlockContent): BlockContent {
  const blocks: EmailBlock[] = [];
  let run: EmailBlock[] = [];
  const flush = () => {
    const text = plainWords(run, markdownToPlain);
    if (text) blocks.push({ type: 'paragraph', text });
    run = [];
  };
  for (const block of content.blocks) {
    if (block.type === 'event') {
      flush();
      blocks.push(plainEventBlock(block));
    } else {
      run.push(block);
    }
  }
  flush();
  if (blocks.length === 0) blocks.push({ type: 'paragraph', text: '' });
  // Text has no hidden preview line: inboxes show how the email starts.
  return { ...content, format: 'plain', preview: '', blocks };
}

/** Back to a designed email, keeping the words. */
export function toDesignedContent({ format: _, ...content }: BlockContent): BlockContent {
  return content;
}

/** Whether going to plain text drops something the author set, beyond how the words look. */
export function losesDesign(content: BlockContent): boolean {
  return content.blocks.some(
    (block) => block.type === 'image' || (block.type === 'event' && block.image)
  );
}
