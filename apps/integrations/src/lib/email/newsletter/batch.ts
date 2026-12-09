import { randomUUID } from 'node:crypto';
import type { CreateBatchEmailOptions } from 'resend';
import { type NewsletterTemplate, personalize } from './render';

// The pure half of a newsletter send: one batch of copies, ready for Resend's
// batch endpoint (up to 100 emails a call). The send job (./send-job.ts) owns
// the database and the pacing.

/** The email_sends template key and Resend tag for every newsletter copy. */
export const NEWSLETTER_TEMPLATE = 'newsletter';

/** Resend's batch endpoint takes at most 100 emails a call. */
export const BATCH_SIZE = 100;

/** One person's copy of one issue, claimed in email_sends before it is sent. */
export function newsletterSendKey(newsletterId: string, email: string): string {
  return `${newsletterSendKeyPrefix(newsletterId)}${email.toLowerCase()}`;
}

/** What the send_key of every copy of one issue starts with. */
export function newsletterSendKeyPrefix(newsletterId: string): string {
  return `newsletter:${newsletterId}:`;
}

/**
 * A new batch's Resend idempotency key. It is saved on the batch's claims
 * (email_sends.batch_key), so a batch Resend never answered for is sent again
 * to the same people under the same key, whatever has happened to the mailing
 * list since. Resend keeps keys for 24 hours.
 */
export function newBatchKey(newsletterId: string): string {
  return `${batchKeyPrefix(newsletterId)}${randomUUID()}`;
}

/** What every batch key of one issue starts with. */
export function batchKeyPrefix(newsletterId: string): string {
  return `newsletter-${newsletterId}-`;
}

/**
 * What a failed batch call says about the batch:
 *   refused   Resend turned the request down, so nothing went out;
 *   key-used  Resend has this key with a different body, so an earlier call
 *             under it got through;
 *   unknown   no answer, or one that doesn't say (a timeout, a 5xx, the first
 *             call still running): the batch may or may not have gone out.
 */
export type BatchFailure = 'refused' | 'key-used' | 'unknown';

export function batchFailure(error: { name?: string; statusCode?: number | null }): BatchFailure {
  if (error.name === 'invalid_idempotent_request') return 'key-used';
  if (error.name === 'concurrent_idempotent_requests') return 'unknown';
  if (error.name && REFUSAL_NAMES.has(error.name)) return 'refused';
  // The status comes from Resend's error body, so it can be missing. 408 is a
  // timeout and 409 an idempotency conflict: neither is a clean no.
  const status = error.statusCode ?? 0;
  return status >= 400 && status < 500 && status !== 408 && status !== 409 ? 'refused' : 'unknown';
}

/** Resend's error names for a request it turned down before sending anything. */
const REFUSAL_NAMES = new Set([
  'validation_error',
  'missing_required_field',
  'invalid_parameter',
  'invalid_attachment',
  'invalid_from_address',
  'invalid_idempotency_key',
  'missing_api_key',
  'invalid_api_key',
  'restricted_api_key',
  'invalid_access',
  'invalid_region',
  'security_error',
  'not_found',
  'method_not_allowed',
  'rate_limit_exceeded',
  'daily_quota_exceeded',
  'monthly_quota_exceeded',
]);

export interface BatchRecipient {
  email: string;
  firstName?: string | null;
  unsubscribeUrl: string;
}

export interface BatchCopy {
  email: string;
  subject: string;
  payload: CreateBatchEmailOptions;
}

/** Each recipient's personal copy, with the one-click unsubscribe headers and tags. */
export function buildBatch(
  template: NewsletterTemplate,
  recipients: readonly BatchRecipient[],
  { from, campaign }: { from: string; campaign: string }
): BatchCopy[] {
  return recipients.map((recipient) => {
    const copy = personalize(template, recipient);
    return {
      email: recipient.email,
      subject: copy.subject,
      payload: {
        from,
        to: recipient.email,
        subject: copy.subject,
        html: copy.html,
        text: copy.text,
        headers: {
          'List-Unsubscribe': `<${recipient.unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        tags: [
          { name: 'template', value: NEWSLETTER_TEMPLATE },
          { name: 'kind', value: 'marketing' },
          { name: 'campaign', value: campaign },
        ],
      },
    };
  });
}

/**
 * Lines a permissive batch response up with the copies sent. Resend lists the
 * emails it refused by index and returns ids for the rest, in order. When the
 * counts don't add up, the ids are left off rather than pinned to the wrong
 * people (attribution then falls back to the tags).
 */
export function matchBatchResults(
  count: number,
  ids: readonly { id: string }[],
  errors: readonly { index: number; message: string }[]
): { id?: string; error?: string }[] {
  const refused = new Map(errors.map((e) => [e.index, e.message]));
  const accepted = count - refused.size;
  const aligned = ids.length === accepted;
  let next = 0;
  return Array.from({ length: count }, (_, i) => {
    const error = refused.get(i);
    if (error !== undefined) return { error };
    const id = aligned ? ids[next]?.id : undefined;
    next++;
    return id ? { id } : {};
  });
}
