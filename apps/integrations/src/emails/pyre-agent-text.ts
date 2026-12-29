import { markdownToPlain } from '@/lib/email/plain-text';
import type { PyreAgentEmailProps, PyreAgentReplyProps } from './types';

// Pyre Agent's emails are plain text, so they are not taken for one of ours to
// a customer or an alert from the dashboard: its words, then a short note on
// who a reply reaches and a link back to the conversation, for whoever can
// open it. The agent writes markdown, which is turned into text here.

const DIVIDER = '----------';

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, '|').trim());

const isTableRule = (line: string | undefined): boolean =>
  !!line && line.includes('-') && line.includes('|') && /^[\s|:-]+$/.test(line);

/**
 * A table a row at a time ("- Towels: On hand 38, Vendor Uline"): columns
 * only line up in a fixed-width font, which most inboxes do not use.
 */
function tableLines(header: string[], rows: string[][]): string[] {
  return rows.map((row) => {
    const rest = row
      .slice(1)
      .flatMap((value, i) => (value ? [`${header[i + 1] ?? ''} ${value}`.trim()] : []));
    return `- ${row[0] || header[0]}${rest.length > 0 ? `: ${rest.join(', ')}` : ''}`;
  });
}

/** The agent's markdown as plain text. Code is kept as it is. */
export function agentPlainText(markdown: string): string {
  const out: string[] = [];
  let prose: string[] = [];
  const flush = () => {
    if (prose.length > 0) out.push(markdownToPlain(prose.join('\n')));
    prose = [];
  };
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*(```|~~~)/.exec(lines[i])?.[1];
    if (fence) {
      flush();
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) out.push(lines[i]);
      continue;
    }
    if (lines[i].includes('|') && isTableRule(lines[i + 1])) {
      const header = cells(lines[i]);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]));
      i--;
      prose.push(...tableLines(header, rows));
      continue;
    }
    prose.push(lines[i]);
  }
  flush();
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const parts = (...blocks: (string | undefined | false)[]): string =>
  blocks.filter(Boolean).join('\n\n');

/** An email the agent wrote for someone (send_email). */
export function pyreAgentEmailText({
  senderName,
  bodyMd,
  routineTitle,
  replyReaches = 'sender',
  chatShared = false,
  conversationUrl,
}: PyreAgentEmailProps): string {
  const from = routineTitle
    ? `Sent by Pyre Agent from ${senderName}'s routine "${routineTitle}".`
    : `Sent by Pyre Agent for ${senderName}.`;
  const reply =
    replyReaches === 'sender'
      ? `Reply to reach ${senderName}.`
      : replyReaches === 'agent'
        ? 'Reply to carry on the conversation.'
        : `Reply to reach Pyre Agent and ${senderName}. Your reply is added to the conversation this came from${chatShared ? '' : ', which you cannot see'}.`;
  return parts(
    agentPlainText(bodyMd),
    DIVIDER,
    `${from} ${reply}`,
    chatShared && `${senderName} shared that conversation with you: you can read all of it.`,
    conversationUrl && `Open the conversation: ${conversationUrl}`
  );
}

/** The agent's answer to an email someone sent it. */
export function pyreAgentReplyText({
  bodyMd,
  pendingNote,
  sharedNote,
  conversationUrl,
}: PyreAgentReplyProps): string {
  return parts(
    agentPlainText(bodyMd),
    pendingNote,
    DIVIDER,
    'Sent by Pyre Agent. Reply to keep the conversation going.',
    sharedNote,
    conversationUrl && `Open the conversation: ${conversationUrl}`
  );
}
