// Pyre Agent's own mailbox: the pure parts. The address comes from
// AGENT_EMAIL_ADDRESS (e.g. agent@agent.pyresauna.com, a subdomain whose MX
// points at Resend Inbound). The agent sends from it, and each email
// conversation gets its own Reply-To, agent+<token>@…, so a reply finds its
// conversation by the token rather than by the subject line
// (lib/pyre-agent/inbound-email has the flow).
//
// Everything that decides whether an email received there may start the
// agent is here, and pure, so it is tested on its own:
//   - whether the sender is who the From line says (Authentication-Results
//     written by a mail server we trust, never one the sender could add);
//   - whether it is an auto-reply, a bounce or list mail (never answered, so
//     two robots cannot mail each other forever);
//   - the new words in a reply, without the quoted thread under them.
// Server-only.

import { randomBytes } from 'node:crypto';

export interface AgentMailbox {
  /** agent@agent.pyresauna.com */
  address: string;
  local: string;
  domain: string;
  /** "Pyre Agent <agent@…>", the From of everything the agent sends. */
  from: string;
}

const ADDRESS_RE = /^([a-z0-9._-]+)@([a-z0-9.-]+\.[a-z]{2,})$/;

function env(name: string): string | undefined {
  // process.env fallback: a variable added in Vercel after the cached build
  // only exists at runtime (as the Resend webhook does for its secret).
  const value = (import.meta.env as Record<string, string | undefined>)[name] ?? process.env[name];
  return value?.trim() || undefined;
}

/** The mailbox from its address and display name; null when the address is not usable. */
export function mailboxFrom(address: string | undefined, name?: string): AgentMailbox | null {
  const normalized = (address ?? '').trim().toLowerCase();
  const match = ADDRESS_RE.exec(normalized);
  // A plus in the configured address would collide with the thread tokens.
  if (!match) return null;
  const display = (name ?? 'Pyre Agent').replace(/[<>"\r\n]/g, '').trim() || 'Pyre Agent';
  return {
    address: normalized,
    local: match[1],
    domain: match[2],
    from: `${display} <${normalized}>`,
  };
}

/** The configured mailbox, or null when the agent has no address of its own (the feature is off). */
export function agentMailbox(): AgentMailbox | null {
  return mailboxFrom(env('AGENT_EMAIL_ADDRESS'), env('AGENT_EMAIL_NAME'));
}

/**
 * Mail servers whose Authentication-Results are trusted (the authserv-id at
 * the start of the header, e.g. "amazonses.com"). Only the receiving side
 * writes one of these; a sender can add any header it likes, so a result
 * from anywhere else is ignored.
 */
export function trustedAuthServIds(): string[] {
  return (env('AGENT_EMAIL_AUTHSERV_IDS') ?? '')
    .split(',')
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean);
}

/** A fresh, unguessable Reply-To token. */
export function newThreadToken(): string {
  return randomBytes(18).toString('base64url');
}

const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** The Reply-To address that brings replies back into a thread. */
export function threadAddress(mailbox: AgentMailbox, token: string): string {
  return `${mailbox.local}+${token}@${mailbox.domain}`;
}

/** The bare address in "Name <a@b>" (or a bare a@b), lowercased; '' when there is none. */
export function bareAddress(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  const angled = /<([^<>\s]+@[^<>\s]+)>/.exec(text);
  const candidate = (angled ? angled[1] : text).trim().toLowerCase();
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(candidate) ? candidate : '';
}

export function domainOf(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

export type AgentRecipient = { addressed: false } | { addressed: true; token: string | null };

/**
 * Whether one of the recipients is the agent, and the thread token when it
 * was written to a thread address. The token is case-sensitive; the rest of
 * the address is not.
 */
export function agentRecipient(mailbox: AgentMailbox, recipients: string[]): AgentRecipient {
  let addressed = false;
  for (const raw of recipients) {
    const address = bareAddress(raw);
    if (!address || domainOf(address) !== mailbox.domain) continue;
    const local = address.slice(0, address.lastIndexOf('@'));
    if (local === mailbox.local) {
      addressed = true;
      continue;
    }
    if (local.startsWith(`${mailbox.local}+`)) {
      // The original case of the token, from the raw text.
      const original = /\+([A-Za-z0-9_-]+)@/.exec(raw)?.[1] ?? '';
      if (TOKEN_RE.test(original)) return { addressed: true, token: original };
      addressed = true;
    }
  }
  return addressed ? { addressed: true, token: null } : { addressed: false };
}

/**
 * Headers from the raw message, in order (unfolded), so a result written by
 * the receiving server can be told from one the sender put further down.
 */
export function parseRawHeaders(raw: string): [string, string][] {
  const end = raw.search(/\r?\n\r?\n/);
  const block = (end === -1 ? raw : raw.slice(0, end)).replace(/\r\n/g, '\n');
  const out: [string, string][] = [];
  for (const line of block.split('\n')) {
    if (/^[ \t]/.test(line) && out.length > 0) {
      out[out.length - 1][1] += ` ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    out.push([line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()]);
  }
  return out;
}

/** Every value of a header, case-insensitive, from either shape Resend gives. */
export function headerValues(
  headers: [string, string][] | Record<string, string | string[]> | null | undefined,
  name: string
): string[] {
  if (!headers) return [];
  const key = name.toLowerCase();
  if (Array.isArray(headers)) return headers.filter(([n]) => n === key).map(([, v]) => v);
  const out: string[] = [];
  for (const [n, v] of Object.entries(headers)) {
    if (n.toLowerCase() !== key) continue;
    for (const value of Array.isArray(v) ? v : [v]) {
      // Repeated headers may arrive joined by newlines.
      out.push(...String(value).split(/\r?\n(?=\S)/));
    }
  }
  return out.map((v) => v.trim()).filter(Boolean);
}

/** Whether `domain` is `from` or one of its subdomains, or the other way round (relaxed alignment). */
function aligned(domain: string, fromDomain: string): boolean {
  const d = domain.toLowerCase().replace(/\.$/, '');
  return d === fromDomain || d.endsWith(`.${fromDomain}`) || fromDomain.endsWith(`.${d}`);
}

export type SenderCheck =
  | { ok: true; method: 'dmarc' | 'dkim' | 'spf' }
  | { ok: false; reason: string };

/**
 * Whether the From domain is authenticated, by an Authentication-Results
 * header a trusted server wrote: DMARC pass, or else DKIM or SPF pass on a
 * domain aligned with the From. Fails closed: no trusted result, or any
 * DMARC fail, is a refusal. The reason names the servers that were seen, so
 * the right authserv-id can be configured from a rejected test email.
 */
export function checkSender(
  authResults: string[],
  fromAddress: string,
  trusted: string[]
): SenderCheck {
  if (!fromAddress) return { ok: false, reason: 'no From address' };
  const fromDomain = domainOf(fromAddress);
  const seen: string[] = [];
  const results: string[] = [];
  for (const header of authResults) {
    const id = header.split(';')[0]?.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (id) seen.push(id);
    if (trusted.includes(id)) results.push(header.toLowerCase());
  }
  if (trusted.length === 0) {
    return {
      ok: false,
      reason: `no trusted mail server configured (AGENT_EMAIL_AUTHSERV_IDS); seen: ${seen.join(', ') || 'none'}`,
    };
  }
  if (results.length === 0) {
    return {
      ok: false,
      reason: `no Authentication-Results from a trusted server; seen: ${seen.join(', ') || 'none'}`,
    };
  }

  const methods: { method: string; result: string; props: string }[] = [];
  for (const header of results) {
    for (const part of header.split(';').slice(1)) {
      const match = /^\s*(dmarc|dkim|spf)\s*=\s*([a-z]+)(.*)$/s.exec(part);
      if (match) methods.push({ method: match[1], result: match[2], props: match[3] });
    }
  }
  const prop = (props: string, name: string) =>
    new RegExp(`${name.replace('.', '\\.')}=("?)([^\\s";]+)\\1`).exec(props)?.[2] ?? '';

  if (methods.some((m) => m.method === 'dmarc' && m.result === 'fail')) {
    return { ok: false, reason: 'DMARC failed' };
  }
  for (const m of methods) {
    if (m.method !== 'dmarc' || m.result !== 'pass') continue;
    const header = prop(m.props, 'header.from');
    if (!header || aligned(header, fromDomain)) return { ok: true, method: 'dmarc' };
  }
  for (const m of methods) {
    if (m.method !== 'dkim' || m.result !== 'pass') continue;
    const d = prop(m.props, 'header.d') || domainOf(prop(m.props, 'header.i'));
    if (d && aligned(d, fromDomain)) return { ok: true, method: 'dkim' };
  }
  for (const m of methods) {
    if (m.method !== 'spf' || m.result !== 'pass') continue;
    const mailFrom = prop(m.props, 'smtp.mailfrom');
    const d = mailFrom.includes('@') ? domainOf(mailFrom) : mailFrom;
    if (d && aligned(d, fromDomain)) return { ok: true, method: 'spf' };
  }
  return { ok: false, reason: 'no aligned DMARC, DKIM or SPF pass' };
}

/**
 * Why an email must not be answered by a person-like reply: it is automated
 * (an out-of-office, a bounce, list or bulk mail) or comes from the agent
 * itself. Null for a message a person wrote.
 */
export function automatedReason(
  headers: [string, string][] | Record<string, string | string[]> | null,
  fromAddress: string,
  mailbox: AgentMailbox
): string | null {
  if (fromAddress && domainOf(fromAddress) === mailbox.domain) return 'from-agent';
  const local = fromAddress.slice(0, fromAddress.lastIndexOf('@'));
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?)([+.-]|$)/.test(local)) {
    return 'system-sender';
  }
  const one = (name: string) => headerValues(headers, name)[0]?.toLowerCase() ?? '';
  const autoSubmitted = one('auto-submitted');
  if (autoSubmitted && autoSubmitted !== 'no') return 'auto-submitted';
  if (/^(bulk|junk|list|auto_reply)$/.test(one('precedence'))) return 'bulk';
  if (one('list-id') || one('list-unsubscribe')) return 'list-mail';
  if (
    one('x-autoreply') ||
    one('x-autorespond') ||
    one('x-auto-response-suppress').includes('all')
  ) {
    return 'auto-reply';
  }
  return null;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Readable text from an HTML-only email: blocks to lines, tags gone, quoted history dropped. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '')
    .replace(/<div class="?gmail_quote[\s\S]*$/i, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
      if (code.startsWith('#x')) return String.fromCodePoint(Number.parseInt(code.slice(2), 16));
      if (code.startsWith('#')) return String.fromCodePoint(Number.parseInt(code.slice(1), 10));
      return ENTITIES[code.toLowerCase()] ?? whole;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Lines where a mail client starts the quoted thread under a reply. */
const QUOTE_HEADERS = [
  /^On .{1,200}wrote:\s*$/,
  /^-{2,}\s*Original Message\s*-{2,}/i,
  /^-{2,}\s*Forwarded message\s*-{2,}/i,
  /^_{10,}\s*$/,
  /^From: .+$/,
];

/** The new words of a reply: everything above the quoted thread, quote lines dropped. */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // "On Mon, Dec 21, 2026 at 9:00 AM Pyre Agent <agent@…>" can wrap onto
    // the next line before "wrote:".
    const joined = `${line} ${lines[i + 1] ?? ''}`.trim();
    if (QUOTE_HEADERS.some((re) => re.test(line.trim()))) break;
    if (/^On .{1,200}$/.test(line.trim()) && /^On .{1,200}wrote:\s*$/.test(joined)) break;
    if (/^\s*>/.test(line)) continue;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

/** "Re: …" once, however many replies deep. */
export function replySubject(subject: string): string {
  const base = subject.replace(/\s+/g, ' ').trim();
  if (!base) return 'Re: Your email to Pyre Agent';
  return /^re:/i.test(base) ? base : `Re: ${base}`;
}

/** A Message-ID in angle brackets, or null when it is not one. */
export function messageIdOf(raw: string | null | undefined): string | null {
  const text = (raw ?? '').trim();
  if (!text || text.length > 900 || /[\s]/.test(text)) return null;
  return text.startsWith('<') ? text : `<${text}>`;
}

/** In-Reply-To and References for a reply to `messageId`, under the thread so far. */
export function threadingHeaders(
  earlier: string[],
  messageId: string | null
): Record<string, string> {
  if (!messageId) return {};
  // The newest few: References only needs to tie the reply into the thread.
  const references = [...earlier.filter((id) => id !== messageId), messageId].slice(-10);
  return { 'In-Reply-To': messageId, References: references.join(' ') };
}
