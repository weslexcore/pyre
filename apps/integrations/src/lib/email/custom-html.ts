// Custom HTML emails: a newsletter, journey email or template with
// `format: 'html'`, whose body is the author's own HTML (`html`) in place of
// blocks. The blocks a designed email had are kept but not sent, so going back
// loses nothing (src/emails/custom-html.ts draws what goes out). Client-safe.

export const isHtml = (content: { format?: string }): boolean => content.format === 'html';

/** Gmail cuts an email off at 102 KB, footer included. */
export const EMAIL_HTML_MAX = 95_000;

/** Why this HTML can't be an email, in plain words; null when it can. */
export function htmlProblem(html: string): string | null {
  const tag = /<\s*(script|iframe|object|embed|form|base)\b/i.exec(html)?.[1];
  if (tag) return `The HTML can't have a <${tag.toLowerCase()}> tag: inboxes block it.`;
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(html) || /=\s*["']?\s*javascript:/i.test(html)) {
    return "The HTML can't run scripts (onclick, javascript: links): inboxes block them.";
  }
  return null;
}

export const escapeEmailHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');

/** Every link and image address in the HTML. */
export function htmlAddresses(html: string): string[] {
  return [...html.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map(
    (match) => match[1] ?? match[2] ?? ''
  );
}

/** A page to start writing HTML in, holding the words the email had. */
export function starterHtml(words: string): string {
  const paragraphs = (words || 'Write your email here.')
    .split(/\n{2,}/)
    .map(
      (text) =>
        `      <p style="margin:0 0 16px">${escapeEmailHtml(text).replace(/\n/g, '<br>')}</p>`
    );
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
  </head>
  <body style="margin:0;background:#f5f1e9;color:#23221c;font:16px/26px Arial,sans-serif">
    <div style="max-width:560px;margin:0 auto;padding:32px 24px">
${paragraphs.join('\n')}
    </div>
  </body>
</html>
`;
}
