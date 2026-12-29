import { toPlainText } from '@react-email/components';
import { escapeEmailHtml } from '@/lib/email/custom-html';
import { MAILING_ADDRESS } from './components/EmailFooter';
import { type EmailUtmSource, journeyLink, journeyLinkContent } from './components/utm';

// How a custom HTML newsletter or journey email goes out: the author's HTML
// as written, with its links tagged like a designed email's, the inbox preview
// line put in, and the postal address and unsubscribe link every marketing
// email must carry added at the end.

function tagLinks(html: string, link: (href: string) => string): string {
  return html.replace(
    /(<a\b[^>]*?\shref\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (_, start: string, double: string | undefined, single: string | undefined) => {
      const written = double ?? single ?? '';
      const href = written.replace(/&amp;/gi, '&').trim();
      const sent = link(href);
      return sent === href
        ? `${start}${double === undefined ? `'${written}'` : `"${written}"`}`
        : `${start}"${escapeEmailHtml(sent)}"`;
    }
  );
}

export function customHtmlEmail({
  html,
  preview,
  campaign,
  stepKey,
  utmSource = 'lifecycle',
  unsubscribeUrl,
}: {
  /** Fields already filled in. */
  html: string;
  preview: string;
  campaign: string;
  stepKey?: string;
  utmSource?: EmailUtmSource;
  unsubscribeUrl?: string;
}): { html: string; text: string } {
  const footer = [
    '<div style="padding:24px;text-align:center;font:12px/20px Arial,sans-serif;color:#6b6a63;background:#ffffff">',
    `Pyre LLC, ${MAILING_ADDRESS}`,
    ...(unsubscribeUrl
      ? [
          `<br><a href="${escapeEmailHtml(unsubscribeUrl)}" style="color:#6b6a63;text-decoration:underline">Unsubscribe</a>`,
        ]
      : []),
    '</div>',
  ].join('');
  const body = tagLinks(html, (href) =>
    journeyLink(href, campaign, journeyLinkContent(stepKey, href, href), utmSource)
  );
  const end = body.toLowerCase().lastIndexOf('</body>');
  const whole = end < 0 ? body + footer : body.slice(0, end) + footer + body.slice(end);
  const text = toPlainText(whole);
  if (!preview.trim()) return { html: whole, text };
  const line = `<div style="display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0">${escapeEmailHtml(preview)}</div>`;
  const start = /<body\b[^>]*>/i.exec(whole);
  const at = start ? start.index + start[0].length : 0;
  return { html: whole.slice(0, at) + line + whole.slice(at), text };
}
