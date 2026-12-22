import { htmlAddresses, isHtml } from '@/lib/email/custom-html';
import { isUnpicked } from '@/lib/email/events/fill';
import { isEventFieldKey, isMergeFieldKey, tokensIn } from '@/lib/email/journeys/merge-fields';
import type { BlockContent } from '@/lib/email/journeys/schema';
import { isPlain, plainWords } from '@/lib/email/plain-text';

// Newsletter content is written in the same blocks as a journey email. It is
// rendered ONCE per issue with placeholders, and each person's copy is that
// render with their name and unsubscribe link filled in (./render.ts). So:
//   - only the first name can be filled in: credits, expiry dates and the rest
//     come from Momence at send time and only work in journeys;
//   - a field can't make one person's copy skip, as a journey step does, so
//     every field needs a fallback ({{firstName|there}});
//   - no fields inside link or image addresses, where a name would need URL
//     encoding and could break the link.
// Event fields ({{eventTitle}}) are the same for everyone, so they are written
// in before that (lib/email/events) and only need the email to have an event.
// Pure, so the editor can show the same problems the send would refuse.

/** Where each person's unsubscribe link goes in the shared render. */
export const UNSUBSCRIBE_PLACEHOLDER = '{{{UNSUBSCRIBE_URL}}}';

const FIRST_NAME_PLACEHOLDER_RE = /\{\{\{first_name\|([^}]*)\}\}\}/g;
const TOKEN_RE = /\{\{\s*([a-zA-Z]+)\s*(?:\|([^}]*))?\}\}/g;

type Located = { where: string; text: string; isAddress?: boolean; inEvent?: boolean };

// Link and image addresses written inside Markdown text: [x](url) and
// ![x](url), reference definitions ([x]: url), <autolinks>, and bare URLs
// (GFM links those too). A field in any of them would end up in an href.
// An address in <angle brackets> may hold spaces, so those run to the bracket.
const MARKDOWN_ADDRESS_RES = [
  /\]\(\s*<([^>\n]*)>/g,
  /\]\(\s*<?([^\s)>]+)/g,
  /^\s{0,3}\[[^\]]+\]:\s*<([^>\n]*)>/gm,
  /^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm,
  /<((?:https?:\/\/|mailto:)[^\s>]+)>/g,
  /((?:https?:\/\/|www\.)[^\s<)\]]+)/g,
];

/**
 * Every address Markdown text links to, so fields in them can be refused.
 * Fields are read as the send reads them (TOKEN_RE, spaces and fallback
 * included) and written back bare before the addresses are picked out: a
 * field with a space in it, {{ firstName|my friend }}, would otherwise cut the
 * address short at the space and hide the field from the check.
 */
function markdownAddresses(text: string): string[] {
  const bare = text.replace(TOKEN_RE, (_, key: string) => `{{${key}}}`);
  return MARKDOWN_ADDRESS_RES.flatMap((re) => [...bare.matchAll(re)].map((m) => m[1]));
}

/**
 * Whether a rendered issue has a name placeholder inside a link or image
 * address, as written or URL-encoded. The check above reads Markdown with
 * patterns; this reads what the Markdown renderer actually produced, so
 * whatever the patterns miss is still refused before anything is sent. An
 * encoded placeholder is never filled in: it would go out as it is.
 */
export function hasPlaceholderInAddress(html: string): boolean {
  return (
    /(?:%7B){2,3}first_name/i.test(html) ||
    /\b(?:href|src)\s*=\s*"[^"]*(?:\{|&#x7B;|&#123;){2,3}first_name/i.test(html)
  );
}

/** A run of Markdown text: the text itself, and each address it links to. */
function markdownParts(where: string, text: string): Located[] {
  return [
    { where, text },
    ...markdownAddresses(text).map((address) => ({
      where: `${where} link`,
      text: address,
      isAddress: true,
    })),
  ];
}

function locate(content: BlockContent): Located[] {
  const out: Located[] = [
    { where: 'the subject', text: content.subject },
    ...(isPlain(content) ? [] : [{ where: 'the preview line', text: content.preview }]),
  ];
  if (isHtml(content)) {
    const html = content.html ?? '';
    out.push({ where: 'the HTML', text: html });
    for (const text of htmlAddresses(html)) {
      out.push({ where: 'a link or image address in the HTML', text, isAddress: true });
    }
    return out;
  }
  content.blocks.forEach((block, i) => {
    const where = `block ${i + 1} (${block.type})`;
    switch (block.type) {
      case 'heading':
        out.push({ where, text: block.text });
        break;
      case 'paragraph':
      case 'signoff':
        out.push(...markdownParts(where, block.text));
        break;
      case 'list':
        for (const item of block.items) out.push(...markdownParts(where, item));
        break;
      case 'button':
        out.push({ where, text: block.label });
        out.push({ where: `${where} link`, text: block.url, isAddress: true });
        break;
      case 'image':
        out.push({ where, text: block.alt });
        out.push({ where: `${where} image address`, text: block.src, isAddress: true });
        if (block.href) out.push({ where: `${where} link`, text: block.href, isAddress: true });
        break;
      case 'event':
        out.push(
          ...[
            { where, text: block.title },
            ...markdownParts(where, block.text),
            { where, text: block.buttonLabel },
          ].map((part) => ({ ...part, inEvent: true }))
        );
        break;
      case 'divider':
        break;
    }
  });
  return out;
}

/** What stops this content going out as a newsletter, in plain words. Empty when it can. */
export function newsletterProblems(content: BlockContent): string[] {
  const problems: string[] = [];
  const empty = isHtml(content)
    ? !content.html?.trim()
    : isPlain(content)
      ? !content.blocks.some((block) => block.type === 'event') && !plainWords(content.blocks)
      : content.blocks.length === 0;
  if (empty) problems.push('The newsletter has no content yet.');
  if (!content.subject.trim()) problems.push('The newsletter needs a subject.');
  const blocks = isHtml(content) ? [] : content.blocks;
  blocks.forEach((block, i) => {
    if (block.type === 'event' && isUnpicked(block)) {
      problems.push(`Block ${i + 1} (event) has no ${block.tags ? 'tag' : 'event'} picked yet.`);
    }
  });
  const eventBlocks = blocks.filter((b) => b.type === 'event');
  const hasEvent = eventBlocks.length > 0;
  // Every block goes by tag and, when last looked up, none found an event.
  const foundNone = hasEvent && eventBlocks.every((b) => b.tags?.length && b.events?.length === 0);
  for (const { where, text, isAddress, inEvent } of locate(content)) {
    for (const { key, hasFallback } of tokensIn(text)) {
      const field = `{{${key}}}`;
      if (isEventFieldKey(key)) {
        if (!hasEvent) {
          problems.push(
            isHtml(content)
              ? `${field} in ${where} can't be filled in: a custom HTML email has no Event block. Write the event's details in.`
              : `${field} in ${where} needs an event: add an Event block to the email.`
          );
        } else if (isAddress && key !== 'eventLink' && key !== 'eventImage') {
          problems.push(
            `${field} can't go in ${where}. Use {{eventLink}} or {{eventImage}} there.`
          );
        } else if (foundNone && !inEvent && !hasFallback) {
          problems.push(
            `${field} in ${where} has no event to fill it: no upcoming event has the tags chosen. Give it a fallback, like {{${key}|...}}, or take it out.`
          );
        }
      } else if (!isMergeFieldKey(key)) {
        problems.push(`${field} in ${where} is not a merge field.`);
      } else if (key !== 'firstName') {
        problems.push(
          `${field} in ${where} only works in journeys. A newsletter can only fill in {{firstName}}.`
        );
      } else if (isAddress) {
        problems.push(`${field} can't go in ${where}. Use it in the text of the email.`);
      } else if (!hasFallback) {
        problems.push(
          `${field} in ${where} needs a fallback for people with no name on file, like {{${key}|there}}.`
        );
      }
    }
  }
  return [...new Set(problems)];
}

/** Content with merge fields swapped for the placeholders the shared render keeps. */
export function toTemplateContent(content: BlockContent): BlockContent {
  const swap = (text: string) =>
    text.replace(TOKEN_RE, (token, key: string, fallback: string | undefined) =>
      key === 'firstName' ? `{{{first_name|${(fallback ?? '').trim()}}}}` : token
    );
  return {
    ...content,
    subject: swap(content.subject),
    preview: swap(content.preview),
    ...(isHtml(content) && { html: swap(content.html ?? '') }),
    blocks: content.blocks.map((block) => {
      switch (block.type) {
        case 'heading':
        case 'paragraph':
        case 'signoff':
          return { ...block, text: swap(block.text) };
        case 'list':
          return { ...block, items: block.items.map(swap) };
        case 'button':
          return { ...block, label: swap(block.label) };
        case 'image':
          return { ...block, alt: swap(block.alt) };
        default:
          return block;
      }
    }),
  };
}

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');

/**
 * A name as it may appear in an email: one line, trimmed, not absurdly long,
 * and without braces. Names come from Momence, where anyone can type
 * anything; one carrying a placeholder ({{{first_name|…) would survive the
 * fill, and personalize() would refuse that person's whole batch.
 */
export function cleanFirstName(name: string | null | undefined): string | undefined {
  const clean = (name ?? '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return clean || undefined;
}

/**
 * Fills one placeholder string. `html` escapes the name for HTML; the
 * fallback was rendered by React, so in HTML it is already escaped.
 */
export function fillPlaceholders(
  text: string,
  { firstName, unsubscribeUrl }: { firstName?: string; unsubscribeUrl: string },
  html: boolean
): string {
  const name = cleanFirstName(firstName);
  return text
    .replace(FIRST_NAME_PLACEHOLDER_RE, (_, fallback: string) =>
      name ? (html ? escapeHtml(name) : name) : fallback
    )
    .split(UNSUBSCRIBE_PLACEHOLDER)
    .join(html ? escapeHtml(unsubscribeUrl) : unsubscribeUrl);
}

/** True while any placeholder is left unfilled. */
export function hasPlaceholders(text: string): boolean {
  return text.includes(UNSUBSCRIBE_PLACEHOLDER) || /\{\{\{first_name\|/.test(text);
}
