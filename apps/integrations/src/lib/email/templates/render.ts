import { render } from '@react-email/components';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { EMAIL_TEMPLATES } from '@/emails/registry';
import { renderText } from '@/emails/render-text';
import { TemplateEmail } from '@/emails/templates/TemplateEmail';
import type { EmailPropsByTemplate, EmailTemplateKey } from '@/emails/types';
import { fillContent } from '../journeys/merge-fields';
import type { EmailBlock } from '../journeys/schema';
import { type EditableTemplateKey, isEditableTemplateKey } from './catalog';
import { expandConditionals, isSetValue } from './conditionals';
import { markdownFills } from './markdown';
import { AUTO_BACKGROUND, type TemplateBlock, type TemplateDoc } from './schema';
import { loadTemplateDoc } from './store';

// Turning a coded email's stored words into the email a send delivers: the
// template's own `editable.values` fill the fields, {{#if}} picks the words
// that apply, and the slots draw the coded sections. composeEmail() is what
// sendTemplate() calls: the stored words when the row is there and renders,
// else the code component, so a missing or broken row never stops an email.
// Server-only.

type Props<K extends EmailTemplateKey> = EmailPropsByTemplate[K];

function mapStrings(block: TemplateBlock, fn: (s: string) => string): TemplateBlock {
  switch (block.type) {
    case 'heading':
    case 'paragraph':
    case 'signoff':
      return { ...block, text: fn(block.text) };
    case 'list':
      return { ...block, items: block.items.map(fn) };
    case 'button':
      return { ...block, label: fn(block.label), url: fn(block.url) };
    case 'image':
      return {
        ...block,
        src: fn(block.src),
        alt: fn(block.alt),
        ...(block.href !== undefined && { href: fn(block.href) }),
      };
    default:
      return block;
  }
}

/** A block left with no words once filled is dropped, rather than sent as an empty line. */
function tidy(block: TemplateBlock): TemplateBlock | null {
  switch (block.type) {
    case 'heading':
    case 'paragraph':
    case 'signoff':
      return block.text.trim() ? block : null;
    case 'list': {
      const items = block.items.filter((item) => item.trim());
      return items.length > 0 ? { ...block, items } : null;
    }
    case 'button':
      return block.label.trim() && block.url.trim() ? block : null;
    case 'image':
      return block.src.trim() ? block : null;
    default:
      return block;
  }
}

export interface BuiltTemplateEmail {
  subject: string;
  preview: string;
  element: ReactElement;
  /** The field values it was filled from. */
  values: Record<string, string>;
}

/** The email these words make for these props. Throws on words that don't parse. */
export function buildTemplateEmail<K extends EditableTemplateKey>(
  key: K,
  props: Props<K>,
  doc: TemplateDoc
): BuiltTemplateEmail {
  const editable = EMAIL_TEMPLATES[key].editable;
  if (!editable) throw new Error(`${key} has no editable words`);
  const values = editable.values(props);
  const isSet = (field: string) => isSetValue(values[field]);
  const expand = (s: string) => expandConditionals(s, isSet);

  const fills = markdownFills();
  const { content } = fillContent(
    {
      subject: expand(doc.subject),
      preview: expand(doc.preheader),
      blocks: doc.content.blocks.map((b) => mapStrings(b, expand)),
    },
    values,
    { markdown: fills.hold }
  );
  const blocks = content.blocks.flatMap((b) => tidy(b) ?? []);

  const slots: Record<string, ReactNode> = {};
  for (const block of blocks) {
    if (block.type === 'slot') slots[block.name] = editable.slots?.[block.name]?.(props) ?? null;
  }
  const background =
    doc.content.background === AUTO_BACKGROUND
      ? (editable.background?.(props) ?? 'clouds')
      : doc.content.background;
  const unsubscribeUrl = (props as { unsubscribeUrl?: unknown }).unsubscribeUrl;

  const element = createElement(TemplateEmail, {
    preview: content.preview.replace(/\s+/g, ' ').trim(),
    background,
    logo: doc.content.logo,
    blocks: blocks as (EmailBlock | Extract<TemplateBlock, { type: 'slot' }>)[],
    slots,
    fills: fills.values,
    unsubscribeUrl: typeof unsubscribeUrl === 'string' ? unsubscribeUrl : undefined,
  });
  return {
    subject: content.subject.replace(/\s+/g, ' ').trim(),
    preview: content.preview.replace(/\s+/g, ' ').trim(),
    element,
    values,
  };
}

export interface ComposedEmail {
  subject: string;
  /** The email as a React element (what Resend renders when no html is given). */
  react: ReactElement;
  /** Pre-rendered from the stored words, so a render error falls back before sending. */
  html?: string;
  text?: string;
  /**
   * Set when the send asked for no template (the registry entry's plainText):
   * the email is these words alone, sent as its only part.
   */
  plainText?: string;
  /** Whose words: the email_templates row, or the code component. */
  source: 'database' | 'code';
  revision?: number;
}

function fromCode<K extends EmailTemplateKey>(template: K, props: Props<K>): ComposedEmail {
  const entry = EMAIL_TEMPLATES[template];
  const plainText = entry.plainText?.(props);
  return {
    subject: entry.subject(props),
    react: createElement(entry.Component as (p: Props<K>) => ReactNode, props) as ReactElement,
    ...(typeof plainText === 'string' && { plainText }),
    ...entry.customHtml?.(props),
    source: 'code',
  };
}

/**
 * The subject and body a send delivers: the stored words for a template that
 * has them, else (no row, a row that doesn't parse, a render that throws) the
 * code component, logged so a fallback is noticed.
 */
export async function composeEmail<K extends EmailTemplateKey>(
  template: K,
  props: Props<K>
): Promise<ComposedEmail> {
  if (!isEditableTemplateKey(template) || !EMAIL_TEMPLATES[template].editable) {
    return fromCode(template, props);
  }
  let record: Awaited<ReturnType<typeof loadTemplateDoc>> = null;
  try {
    record = await loadTemplateDoc(template);
  } catch (e) {
    console.warn(`[Email] template fallback: ${template} words not loaded (${String(e)})`);
  }
  if (!record) {
    console.warn(
      `[Email] template fallback: ${template} has no usable row, sending the code version`
    );
    return fromCode(template, props);
  }
  try {
    const built = buildTemplateEmail(template, props as Props<typeof template>, record.doc);
    const [html, text] = await Promise.all([render(built.element), renderText(built.element)]);
    return {
      subject: built.subject || fromCode(template, props).subject,
      react: built.element,
      html,
      text,
      source: 'database',
      revision: record.revision,
    };
  } catch (e) {
    console.error(
      `[Email] template fallback: ${template} revision ${record.revision} did not render, sending the code version:`,
      e
    );
    return fromCode(template, props);
  }
}
