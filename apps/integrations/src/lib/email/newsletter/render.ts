import { render } from '@react-email/components';
import { createElement } from 'react';
import { MAILING_ADDRESS } from '@/emails/components/EmailFooter';
import { customHtmlEmail } from '@/emails/custom-html';
import { plainEmail, plainEmailPage } from '@/emails/plain';
import { renderText } from '@/emails/render-text';
import { NewsletterEmail } from '@/emails/templates/NewsletterEmail';
import { isHtml } from '@/lib/email/custom-html';
import { fillEvents } from '@/lib/email/events/fill';
import type { BlockContent } from '@/lib/email/journeys/schema';
import { isPlain } from '@/lib/email/plain-text';
import {
  fillPlaceholders,
  hasPlaceholderInAddress,
  hasPlaceholders,
  newsletterProblems,
  toTemplateContent,
  UNSUBSCRIBE_PLACEHOLDER,
} from './content';

/** One issue rendered for everyone, with each person's details left as placeholders. */
export interface NewsletterTemplate {
  subject: string;
  html: string;
  text: string;
  /** Sent as `text` alone; `html` is only for previews. */
  plain: boolean;
}

/** One person's copy. */
export interface NewsletterCopy {
  subject: string;
  html: string;
  text: string;
  plain: boolean;
}

/** The parts of a copy that go to Resend. */
export function sentParts(copy: NewsletterCopy): { text: string; html?: string } {
  return copy.plain ? { text: copy.text } : { html: copy.html, text: copy.text };
}

export interface Recipient {
  firstName?: string | null;
  /** Their signed /api/unsubscribe link (buildUnsubscribeUrl). */
  unsubscribeUrl: string;
}

export class NewsletterContentError extends Error {
  constructor(readonly problems: string[]) {
    super(`Newsletter can't be sent: ${problems.join(' ')}`);
  }
}

/**
 * Renders an issue once, for every recipient. Refuses content that would go
 * out wrong (see newsletterProblems), and a render whose footer lost its
 * unsubscribe link or postal address: both are legal requirements, so a
 * template change that drops one stops the send rather than the compliance.
 */
export async function renderNewsletter(
  content: BlockContent,
  campaign: string,
  /** The editor preview renders a draft with problems too, and lists them beside it. */
  { allowProblems = false }: { allowProblems?: boolean } = {}
): Promise<NewsletterTemplate> {
  const problems = newsletterProblems(content);
  if (problems.length > 0 && !allowProblems) throw new NewsletterContentError(problems);

  const events = fillEvents(content, { samples: allowProblems, fallbacks: true });
  const body = toTemplateContent(events.content);
  const element = createElement(NewsletterEmail, {
    subject: body.subject,
    preview: body.preview,
    background: body.background,
    logo: body.logo,
    blocks: body.blocks,
    fills: events.fills,
    campaign,
    unsubscribeUrl: UNSUBSCRIBE_PLACEHOLDER,
  });
  const plain = isPlain(body);
  let html: string;
  let text: string;
  if (plain) {
    text = plainEmail({
      blocks: body.blocks,
      campaign,
      utmSource: 'newsletter',
      unsubscribeUrl: UNSUBSCRIBE_PLACEHOLDER,
    });
    html = plainEmailPage(text);
  } else if (isHtml(body)) {
    ({ html, text } = customHtmlEmail({
      html: body.html ?? '',
      preview: body.preview,
      campaign,
      utmSource: 'newsletter',
      unsubscribeUrl: UNSUBSCRIBE_PLACEHOLDER,
    }));
  } else {
    [html, text] = await Promise.all([render(element), renderText(element)]);
  }

  // newsletterProblems finds names that can't be in an address by reading the Markdown;
  // this checks the links the renderer made of it.
  if (!allowProblems && hasPlaceholderInAddress(html)) {
    throw new NewsletterContentError([
      "{{firstName}} can't be how a link or image address starts. Put it after a full address, or in the text.",
    ]);
  }

  const missing = [
    !html.includes(UNSUBSCRIBE_PLACEHOLDER) && 'unsubscribe link (HTML)',
    !text.includes(UNSUBSCRIBE_PLACEHOLDER) && 'unsubscribe link (plain text)',
    !html.includes(MAILING_ADDRESS) && 'postal address',
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`Newsletter footer is missing its ${missing.join(', ')}`);
  }

  return { subject: body.subject, html, text, plain };
}

/**
 * One person's copy of a rendered issue: the send, the editor preview and
 * test sends all go through here, so what staff see is what people get.
 */
export function personalize(template: NewsletterTemplate, recipient: Recipient): NewsletterCopy {
  const details = {
    firstName: recipient.firstName ?? undefined,
    unsubscribeUrl: recipient.unsubscribeUrl,
  };
  const copy = {
    subject: fillPlaceholders(template.subject, details, false),
    html: fillPlaceholders(template.html, details, true),
    text: fillPlaceholders(template.text, details, false),
    plain: template.plain,
  };
  if (hasPlaceholders(copy.subject) || hasPlaceholders(copy.html) || hasPlaceholders(copy.text)) {
    throw new Error('Newsletter copy still has an unfilled placeholder');
  }
  return copy;
}
