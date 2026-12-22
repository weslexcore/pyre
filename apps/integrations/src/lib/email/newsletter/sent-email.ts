// One email someone was sent, to look at from their profile. Resend has it for
// 30 days; after that a newsletter can still be made again from its issue, and
// nothing else can. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Resend } from 'resend';
import { blockContentSchema } from '@/lib/email/journeys/schema';
import { isEditableTemplateKey, TEMPLATE_CATALOG } from '@/lib/email/templates/catalog';
import type { SentEmailResponse } from './api-types';
import { personalize, renderNewsletter } from './render';

/**
 * Whether someone who holds the Subscribers page may read an email. Staff mail
 * (an incident, a shift) also goes to people who are on the list, and only an
 * admin may read somebody else's.
 */
export function mayReadEmail(template: string, isAdmin: boolean): boolean {
  if (isAdmin || template === 'newsletter' || template === 'journey') return true;
  return isEditableTemplateKey(template) && TEMPLATE_CATALOG[template].group !== 'staff';
}

/**
 * An email's links lead to its reader's own pages: unsubscribing them, or
 * confirming something as them. They are taken off before anyone else sees it.
 */
export function withoutLinks(html: string): string {
  return html.replace(/<(?!link\b)[a-z][^\s>]*(?:"[^"]*"|'[^']*'|[^'">])*>/gi, (tag) =>
    tag.replace(/\s(?:xlink:)?href\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  );
}

/** The same for text: an address keeps its page, and loses what says whose it is. */
export function withoutTokens(text: string): string {
  return text.replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, '$1');
}

export type SentEmail =
  | { ok: true; email: SentEmailResponse }
  | { ok: false; status: 403 | 404 | 502; error: string };

export async function loadSentEmail(
  db: SupabaseClient,
  resend: Resend | null,
  id: string,
  isAdmin: boolean
): Promise<SentEmail> {
  const { data, error } = await db
    .from('email_sends')
    .select('email, template, status, resend_id, send_key')
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`Could not read the send log: ${error.message}`);
  const send = data as {
    email: string;
    template: string;
    status: string;
    resend_id: string | null;
    send_key: string | null;
  } | null;
  if (send?.status !== 'sent') return { ok: false, status: 404, error: 'Email not found' };
  if (!mayReadEmail(send.template, isAdmin)) {
    return { ok: false, status: 403, error: 'Only an admin can read staff email.' };
  }

  let unreachable = !resend;
  if (resend && send.resend_id) {
    const kept = await resend.emails.get(send.resend_id);
    if (kept.data && (kept.data.html || kept.data.text)) {
      const { subject, html, text } = kept.data;
      return {
        ok: true,
        email: {
          subject,
          html: html ? withoutLinks(html) : null,
          text: text ? withoutTokens(text) : null,
          rebuilt: false,
        },
      };
    }
    if (kept.error && kept.error.name !== 'not_found') {
      console.error(`[Subscribers] Resend, email ${send.resend_id}: ${kept.error.message}`);
      unreachable = true;
    }
  }

  const issue = send.template === 'newsletter' && (await rebuildNewsletter(db, send));
  if (issue) return { ok: true, email: issue };
  return unreachable
    ? { ok: false, status: 502, error: "Resend can't be reached right now. Try again shortly." }
    : {
        ok: false,
        status: 404,
        error: 'Resend keeps emails for 30 days, and no longer has this one.',
      };
}

/** The copy of an issue this address got, from the issue as it is saved. */
async function rebuildNewsletter(
  db: SupabaseClient,
  send: { email: string; send_key: string | null }
): Promise<SentEmailResponse | null> {
  const id = /^newsletter:([0-9a-f-]{36}):/.exec(send.send_key ?? '')?.[1];
  if (!id) return null;
  const [issue, subscriber] = await Promise.all([
    db.from('newsletters').select('content, campaign').eq('id', id).maybeSingle(),
    db.from('newsletter_subscribers').select('first_name').eq('email', send.email).maybeSingle(),
  ]);
  const failed = issue.error ?? subscriber.error;
  if (failed) throw new Error(`Could not read the newsletter: ${failed.message}`);
  const content = blockContentSchema.safeParse(issue.data?.content);
  if (!issue.data || !content.success) return null;
  const template = await renderNewsletter(content.data, issue.data.campaign as string, {
    allowProblems: true,
  });
  const copy = personalize(template, {
    firstName: (subscriber.data?.first_name as string | null) ?? undefined,
    unsubscribeUrl: '#',
  });
  return {
    subject: copy.subject,
    html: copy.plain ? null : withoutLinks(copy.html),
    text: copy.plain ? withoutTokens(copy.text) : null,
    rebuilt: true,
  };
}
