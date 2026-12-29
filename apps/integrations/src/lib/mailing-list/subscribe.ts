import { waitUntil } from '@vercel/functions';
import { getDb } from '@/lib/db';
import { isSignupSource } from '@/lib/email/journeys/schema';
import { dispatchTrigger } from '@/lib/triggers/dispatch';
import { saveFromMomence, storedPhone } from './from-momence';

// The mailing list: newsletter_subscribers in Supabase. Joined from the
// landing page forms (the footer form, the promo popup, partner and
// link-in-bio pages, the volunteer page, relayed by the landing page's
// /api/mailing-list route, which owns the abuse checks), and by every Momence
// customer through the member webhook, as they were on Mailchimp.
//
// Joining never lifts a suppression: the form has no double opt-in, so a
// sign-up can't prove the owner of the address asked to come back, and anyone
// could type in someone else's. The newsletter send skips suppressed
// addresses, and the form gives everyone the same answer, so it never reveals
// who has opted out.
//
// An address new to a list fires the mailing-list-joined trigger, which can
// start a journey (a welcome email). It runs after the answer has gone out
// (waitUntil), so the form never waits on Momence or Resend, and its outcome
// never changes the answer. Someone staff add on the Subscribers page counts as
// a sign-up (source added_by_staff). A repeat sign-up fires nothing, and neither do
// Momence customers (source momence) or imports: they didn't sign up.

export const MAILING_LISTS = ['newsletter', 'volunteer'] as const;
export type MailingList = (typeof MAILING_LISTS)[number];

export function isMailingList(value: unknown): value is MailingList {
  return typeof value === 'string' && (MAILING_LISTS as readonly string[]).includes(value);
}

export type SubscribeOutcome =
  | { outcome: 'subscribed' }
  | { outcome: 'unavailable'; reason: string };

export interface SubscribeInput {
  email: string;
  list: MailingList;
  /** Where they joined: website_form, promo_popup, momence… ([a-z0-9_-], 60 max). */
  source: string;
  firstName?: string;
  lastName?: string;
  /** Known for Momence customers; the forms ask for none. */
  phone?: string;
  /** A Momence customer's tags, all of them: they replace the ones on the list. */
  tags?: string[];
}

export async function subscribeToMailingList({
  email,
  list,
  source,
  firstName,
  lastName,
  phone,
  tags,
}: SubscribeInput): Promise<SubscribeOutcome> {
  const db = getDb();
  if (!db) {
    console.error('[Mailing list] Supabase not configured');
    return { outcome: 'unavailable', reason: 'no-db' };
  }

  // Volunteers get the newsletter too, as they did on Mailchimp.
  const lists = list === 'volunteer' ? ['newsletter', 'volunteer'] : ['newsletter'];
  const { data, error } = await db.rpc('newsletter_subscribe', {
    p_email: email.trim().toLowerCase(),
    p_lists: lists,
    p_source: source.toLowerCase(),
    p_first_name: firstName ?? null,
    p_last_name: lastName ?? null,
    p_phone: storedPhone(phone),
  });
  if (error) {
    console.error(`[Mailing list] Could not add ${email}: ${error.message}`);
    return { outcome: 'unavailable', reason: 'db-error' };
  }

  console.info(`[Mailing list] ${email} joined ${list} via ${source}`);

  if (tags) {
    // They are on the list either way; the daily refresh reads the tags again.
    await saveFromMomence(db, {
      [email.trim().toLowerCase()]: { phone: storedPhone(phone), tags },
    }).catch((e) =>
      console.error(`[Mailing list] ${email}: ${e instanceof Error ? e.message : e}`)
    );
  }

  // The lists this sign-up added; none for a repeat sign-up.
  const added = Array.isArray(data) ? data.filter(isMailingList) : [];
  if (added.length > 0 && isSignupSource(source)) {
    waitUntil(
      dispatchTrigger({
        type: 'mailing-list-joined',
        email: email.trim().toLowerCase(),
        lists: added,
        source: source.toLowerCase(),
        ...(firstName && { firstName }),
        ...(lastName && { lastName }),
      })
    );
  }
  return { outcome: 'subscribed' };
}
