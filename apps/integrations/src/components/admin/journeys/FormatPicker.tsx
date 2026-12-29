// How an email is written: designed from blocks, as plain text, or as the
// author's own HTML. Changing it carries the words over, and going back to a
// designed email brings its blocks back as they were.

import { useId, useRef } from 'react';
import { confirmAction } from '@/components/admin/ConfirmDialog';
import { starterHtml } from '@/lib/email/custom-html';
import type { BlockContent } from '@/lib/email/journeys/schema';
import {
  losesDesign,
  markdownToPlain,
  plainWords,
  toDesignedContent,
  toPlainContent,
} from '@/lib/email/plain-text';

type Format = 'designed' | 'plain' | 'html';

const FORMATS: [Format, string, string][] = [
  ['designed', 'Designed', 'Blocks in the Pyre look, with photos and buttons.'],
  ['plain', 'Plain text', 'Just your words, like a note from a person.'],
  ['html', 'Custom HTML', 'Your own HTML, from scratch or another tool.'],
];

/** The words in some HTML, a blank line between its paragraphs. */
function wordsOf(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  for (const style of body.querySelectorAll('style, title')) style.remove();
  for (const line of body.querySelectorAll('br')) line.replaceWith('\n');
  for (const block of body.querySelectorAll('p, div, h1, h2, h3, h4, li, tr')) block.append('\n\n');
  return (body.textContent ?? '')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The email with words in its blocks: from its HTML when it was only ever written as that. */
function withWords(content: BlockContent): BlockContent {
  if (content.format !== 'html' || !content.html || plainWords(content.blocks) !== '') {
    return content;
  }
  // An event may only be there to fill the HTML's fields, so the words come
  // too, unless the HTML is still the page made from these blocks.
  if (content.blocks.length > 0 && content.html === starterHtml('')) return content;
  const events = content.blocks.filter((block) => block.type === 'event');
  return { ...content, blocks: [{ type: 'paragraph', text: wordsOf(content.html) }, ...events] };
}

export function FormatPicker({
  content,
  onChange,
}: {
  content: BlockContent;
  onChange: (next: BlockContent) => void;
}) {
  const name = useId();
  // The designed email a plain text one was made from, to go back to while
  // its text is untouched.
  const before = useRef<{ designed: BlockContent; plain: string } | null>(null);
  const current: Format = content.format ?? 'designed';

  const choose = async (next: Format) => {
    if (next === current) return;
    if (next === 'html') {
      const html = content.html ?? starterHtml(plainWords(content.blocks, markdownToPlain));
      onChange({ ...content, format: 'html', html });
      return;
    }
    const source = withWords(content);
    if (next === 'designed') {
      const kept = before.current;
      const untouched = kept && kept.plain === JSON.stringify(content.blocks);
      onChange(
        toDesignedContent(
          untouched
            ? { ...content, blocks: kept.designed.blocks, preview: kept.designed.preview }
            : source
        )
      );
      return;
    }
    if (losesDesign(source)) {
      const sure = await confirmAction({
        title: 'Change to plain text?',
        body: 'The words and links stay. Pictures are left out.',
        confirmLabel: 'Change to plain text',
      });
      if (!sure) return;
    }
    const plain = toPlainContent(source);
    before.current = { designed: source, plain: JSON.stringify(plain.blocks) };
    onChange(plain);
  };

  return (
    <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Email format">
      {FORMATS.map(([value, title, text]) => (
        <label
          key={value}
          className={`cursor-pointer rounded border p-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--pyre-gold)]/60 ${
            current === value
              ? 'border-[var(--pyre-gold)]/70 bg-[var(--pyre-gold)]/10'
              : 'border-white/10 hover:border-white/30'
          }`}
        >
          <input
            type="radio"
            className="sr-only"
            name={name}
            checked={current === value}
            onChange={() => void choose(value)}
          />
          <span className="block text-sm font-medium text-[var(--pyre-creme)]">{title}</span>
          <span className="mt-0.5 block text-xs text-white/50">{text}</span>
        </label>
      ))}
    </div>
  );
}
