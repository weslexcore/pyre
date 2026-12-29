import type { EmailPropsByTemplate, EmailTemplateKey } from '@/emails/types';
import { getEmailGate } from './dev-mode';
import { getResend } from './resend';
import { attachResendId, claimSend, recordSend, releaseSend } from './send-log';
import { isSuppressed } from './suppression';
import { composeEmail } from './templates/render';
import { buildUnsubscribeUrl } from './unsubscribe-token';

export type SendResult =
  | { status: 'sent'; id?: string }
  | { status: 'skipped'; reason: string }
  | { status: 'suppressed'; reason: string };

export type EmailKind = 'transactional' | 'marketing';

export interface SendTemplateArgs<K extends EmailTemplateKey> {
  to: string;
  /**
   * CC recipients delivered on the same message (e.g. Pyre staff copied on
   * partner-facing verification email). Not consulted for suppression or the
   * dev-mode whitelist — only `to` gates the send — and not part of send_key
   * idempotency.
   */
  cc?: string | string[];
  /**
   * Where a reply goes instead of the from address (e.g. the conversation a
   * Pyre Agent email came from, and the person it was written for). Not gated: it never receives this send.
   */
  replyTo?: string | string[];
  /**
   * The From address for this send instead of RESEND_FROM (e.g. Pyre Agent's
   * own mailbox, AGENT_EMAIL_ADDRESS). Must be on a domain verified for
   * sending in Resend.
   */
  from?: string;
  /**
   * Extra headers for this send (e.g. In-Reply-To and References, so the
   * agent's reply threads under the email it answers). Merged under the
   * headers sendTemplate sets itself, which win.
   */
  headers?: Record<string, string>;
  template: K;
  props: EmailPropsByTemplate[K];
  /**
   * 'transactional' (default): booking confirmations etc. — always allowed.
   * 'marketing': journeys/campaigns — checked against the suppression list,
   * sent with List-Unsubscribe headers and an injected unsubscribeUrl prop.
   */
  kind?: EmailKind;
  /**
   * Long-horizon dedupe key claimed in email_sends BEFORE sending (unique
   * index). Use for once-per-lifetime / once-per-window sends. Short-horizon
   * webhook-retry dedupe stays with lib/email/idempotency.ts.
   */
  sendKey?: string;
  /** Attribution recorded in the send log and attached as Resend tags. */
  memberId?: number;
  journeyId?: string;
  stepId?: string;
  campaign?: string;
  /** Journey revision that produced this send (recorded in the send log). */
  journeyRevision?: number;
  /**
   * Restrict delivery to whitelisted addresses even if the template is live
   * (journeys in test mode).
   */
  whitelistOnly?: boolean;
}

/**
 * The single choke point ALL email passes through. Applies the dev-mode
 * whitelist gate, the marketing suppression check, send-log dedupe/audit,
 * renders the registered React Email template, and sends via Resend. Returns a
 * structured result so callers can record it in a tracer span (sent / skipped /
 * suppressed) rather than throwing on no-ops. (One sanctioned exception:
 * /api/admin/email-test-send calls Resend directly — admin-gated, [TEST]
 * subject, tagged kind=test so it can't masquerade as production mail.)
 */
export async function sendTemplate<K extends EmailTemplateKey>({
  to,
  cc,
  replyTo,
  from: fromOverride,
  headers: extraHeaders,
  template,
  props,
  kind = 'transactional',
  sendKey,
  memberId,
  journeyId,
  stepId,
  campaign,
  journeyRevision,
  whitelistOnly = false,
}: SendTemplateArgs<K>): Promise<SendResult> {
  const resend = getResend();
  if (!resend) {
    console.warn(`[Email] Resend not configured — skipping ${template} to ${to}`);
    return { status: 'skipped', reason: 'resend-not-configured' };
  }

  // Templates that aren't live (env EMAIL_LIVE_TEMPLATES pattern, overridable
  // per-template from /admin/email-templates) only deliver to whitelisted
  // addresses — emails still in development stay dark for real recipients.
  const emailGate = await getEmailGate();
  const devGated = whitelistOnly || !emailGate.isLive(template);
  if (devGated && !emailGate.isAllowed(to)) {
    console.info(`[Email] Template not live: suppressing ${template} to ${to} (not whitelisted)`);
    return { status: 'suppressed', reason: 'template-not-live' };
  }

  // CC addresses go through the same dev-mode gate individually so a test send
  // can never copy a real partner contact.
  const ccList = cc == null ? [] : Array.isArray(cc) ? cc : [cc];
  const effectiveCc = devGated ? ccList.filter((addr) => emailGate.isAllowed(addr)) : ccList;

  // The words: the template's email_templates row (edited on
  // /admin/email-templates), else its code component — see composeEmail.
  // Composed after the marketing unsubscribe link is known, below; the
  // subject is needed now for the send log.
  let composed = await composeEmail(template, props);
  const subject = composed.subject;

  const logEntry = {
    email: to,
    memberId,
    template,
    kind,
    journeyId,
    stepId,
    campaign,
    sendKey,
    ...(journeyRevision !== undefined && { subject, journeyRevision }),
  };

  let unsubscribeUrl: string | undefined;
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };

  if (kind === 'marketing') {
    // Suppression fails CLOSED (no store -> suppressed); compliance beats reach.
    if (await isSuppressed(to)) {
      console.info(`[Email] ${to} is suppressed — not sending ${template}`);
      await recordSend(logEntry, 'suppressed');
      return { status: 'suppressed', reason: 'unsubscribed' };
    }

    unsubscribeUrl = buildUnsubscribeUrl(to);
    if (!unsubscribeUrl) {
      // A marketing email without a working unsubscribe link is a compliance
      // bug, not a degraded mode — refuse to send.
      console.error(`[Email] No UNSUBSCRIBE_SECRET/CRON_SECRET — cannot send marketing email`);
      return { status: 'skipped', reason: 'unsubscribe-url-unavailable' };
    }
    headers['List-Unsubscribe'] = `<${unsubscribeUrl}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }

  // Claim the dedupe key before sending; a conflict means another run got here
  // first (or already succeeded in the past).
  let claimedId: string | undefined;
  if (sendKey) {
    const claim = await claimSend(logEntry);
    if (claim.outcome === 'duplicate') {
      return { status: 'skipped', reason: 'already-sent' };
    }
    if (claim.outcome === 'unavailable') {
      // Without the log we cannot guarantee once-only semantics — don't send.
      return { status: 'skipped', reason: 'send-log-unavailable' };
    }
    claimedId = claim.id;
  }

  const from = fromOverride ?? import.meta.env.RESEND_FROM ?? 'Pyre <hello@pyresauna.com>';

  // Marketing templates declare unsubscribeUrl in their props; injecting it here
  // means no call site can forget it. Harmless extra prop for transactional.
  if (unsubscribeUrl) {
    composed = await composeEmail(template, {
      ...props,
      unsubscribeUrl,
    } as EmailPropsByTemplate[K]);
  }

  const tags = [
    { name: 'template', value: template },
    { name: 'kind', value: kind },
    ...(journeyId ? [{ name: 'journey', value: journeyId }] : []),
    ...(stepId ? [{ name: 'step', value: stepId }] : []),
    ...(campaign ? [{ name: 'campaign', value: campaign }] : []),
  ];

  try {
    const { data, error } = await resend.emails.send({
      from,
      to,
      ...(effectiveCc.length > 0 && { cc: effectiveCc }),
      ...(replyTo && { replyTo }),
      subject,
      ...(composed.plainText !== undefined
        ? { text: composed.plainText }
        : composed.html
          ? { html: composed.html, ...(composed.text && { text: composed.text }) }
          : { react: composed.react }),
      ...(Object.keys(headers).length > 0 && { headers }),
      tags,
    });

    if (error) {
      throw new Error(`Resend send failed for ${template}: ${error.message ?? String(error)}`);
    }

    if (claimedId) {
      await attachResendId(claimedId, data?.id);
    } else {
      await recordSend(logEntry, 'sent', data?.id);
    }

    return { status: 'sent', id: data?.id };
  } catch (error) {
    // Free the claim so a later sweep can retry (at-most-once semantics).
    if (claimedId) await releaseSend(claimedId);
    // Durable failure record for the admin dashboard — without the send_key so
    // the retry path stays open (the claim above is the only dedupe holder).
    await recordSend(
      { ...logEntry, sendKey: undefined },
      'failed',
      undefined,
      error instanceof Error ? error.message : String(error)
    );
    throw error;
  }
}
