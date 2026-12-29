import type { EmailBlockInput } from '@/lib/email/journeys/schema';
import { plainWords } from '@/lib/email/plain-text';
import { MAILING_ADDRESS } from './components/EmailFooter';
import { type EmailUtmSource, journeyLink } from './components/utm';

// How a plain text newsletter or journey email goes out: its words as typed,
// then the postal address and unsubscribe link every marketing email must carry.

const URL_RE = /https?:\/\/[^\s<>"{}]+/g;

/**
 * Links to our site and Momence, tagged like a designed email's. The reader
 * sees the whole address, so it carries only what attribution needs: the
 * campaign, and for a journey its step.
 */
function tagLinks(text: string, campaign: string, step: string, source: EmailUtmSource): string {
  return text.replace(URL_RE, (match) => {
    const end = /[.,;:!?)\]'*]+$/.exec(match)?.[0] ?? '';
    const url = match.slice(0, match.length - end.length);
    return journeyLink(url, campaign, step, source) + end;
  });
}

export function plainEmail({
  blocks,
  campaign,
  stepKey = '',
  utmSource = 'lifecycle',
  unsubscribeUrl,
}: {
  /** Fields and events already filled in. */
  blocks: readonly EmailBlockInput[];
  campaign: string;
  stepKey?: string;
  utmSource?: EmailUtmSource;
  unsubscribeUrl?: string;
}): string {
  return [
    tagLinks(plainWords(blocks), campaign, stepKey, utmSource),
    [
      '--',
      `Pyre LLC, ${MAILING_ADDRESS}`,
      ...(unsubscribeUrl ? [`Unsubscribe: ${unsubscribeUrl}`] : []),
    ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The text as an inbox shows it, for the dashboard's previews. Never sent. */
export function plainEmailPage(text: string): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!doctype html><html><body style="margin:0;background:#fff;color:#222"><pre style="margin:0;padding:24px;font:15px/1.6 -apple-system,'Segoe UI',Roboto,Arial,sans-serif;white-space:pre-wrap;overflow-wrap:anywhere">${escaped}</pre></body></html>`;
}
