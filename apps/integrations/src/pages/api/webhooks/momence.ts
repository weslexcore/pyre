import {
  createWebhookLogger,
  setSubscriberTags,
  updateSubscriberAddress,
  upsertSubscriber,
  type WebhookTracer,
} from '@pyre/webhook-core';
import { inferBookingAttribution } from '@/lib/analytics/booking-attribution';
import { trackBookingEvent } from '@/lib/analytics/track-booking';
import { getDb } from '@/lib/db';
import { sendBookingConfirmationEmails } from '@/lib/email/triggers/booking-confirmation';
import { json } from '@/lib/http/route';
import { subscribeToMailingList } from '@/lib/mailing-list/subscribe';
import { fetchMomenceMember } from '@/lib/momence/members';
import { resolveSession } from '@/lib/momence-events';
import { handlePaymentTransaction } from '@/lib/purchases/capture';
import { handleReferralBooking, handleReferralCancellation } from '@/lib/referral/conversion';
import { dispatchTrigger } from '@/lib/triggers/dispatch';
import { instrumentWebhook, type TracedAPIRoute } from '@/lib/webhooks/instrument';
import {
  type MomenceAddressPayload,
  type MomenceCheckInPayload,
  type MomenceEventType,
  type MomenceMemberPayload,
  type MomencePaymentTransactionPayload,
  type MomenceReportRunPayload,
  verifyMomenceWebhook,
  WebhookVerificationError,
} from '@/lib/webhooks/momence';

export const prerender = false;

const log = createWebhookLogger('Momence');

const MEMBER_EVENTS: MomenceEventType[] = ['member-assigned', 'member-updated'];
const ADDRESS_EVENTS: MomenceEventType[] = [
  'member-address-created',
  'member-address-updated',
  'member-address-deleted',
];
const BOOKING_EVENTS: MomenceEventType[] = ['session-booked', 'session-booking-cancelled'];

interface MomenceBookingPayload {
  sessionId: number;
  sessionBookingId: number;
  payingMemberId: number;
  targetMemberId: number;
  isLateCancellation?: boolean;
  cancelledAt?: string;
}

async function handleBookingEvent(
  event: MomenceEventType,
  payload: MomenceBookingPayload,
  tracer: WebhookTracer
): Promise<void> {
  await tracer.span(
    'Log booking event',
    async () => {
      log.info(`${event}`, { payload });
    },
    {
      sessionId: payload.sessionId,
      sessionBookingId: payload.sessionBookingId,
      targetMemberId: payload.targetMemberId,
      ...(payload.isLateCancellation != null && { isLateCancellation: payload.isLateCancellation }),
      ...(payload.cancelledAt && { cancelledAt: payload.cancelledAt }),
    }
  );

  if (event === 'session-booked') {
    const member = await tracer.span(
      'Fetch Momence member',
      () => fetchMomenceMember(String(payload.targetMemberId)),
      { memberId: payload.targetMemberId }
    );

    const session = await tracer.span('Resolve session', () => resolveSession(payload.sessionId), {
      sessionId: payload.sessionId,
    });

    // Click→booking inference is best-effort by contract: inferBookingAttribution
    // never throws and self-limits its latency, so it cannot 500 the webhook or
    // trigger Momence retries.
    const attribution = await tracer.span(
      'Infer booking attribution',
      () => inferBookingAttribution(payload.sessionId),
      { sessionId: payload.sessionId }
    );

    await trackBookingEvent(tracer, 'booking_completed', member, session, payload, attribution);

    await sendBookingConfirmationEmails({
      sessionId: payload.sessionId,
      sessionBookingId: payload.sessionBookingId,
      member: { email: member.email, firstName: member.firstName },
      session,
      tracer,
    });

    // Journey triggers (best-effort by contract — dispatchTrigger never throws).
    await dispatchTrigger({
      type: 'session-booked',
      memberId: payload.targetMemberId,
      email: member.email,
      firstName: member.firstName,
      lastName: member.lastName,
      sessionId: payload.sessionId,
      sessionBookingId: payload.sessionBookingId,
      // Journeys time follow-ups from when the session ends.
      ...(session && { sessionStartsAt: session.isoDate, sessionEndsAt: session.endIso }),
    });

    // Referral conversion + reward consumption (best-effort by contract —
    // handleReferralBooking catches its own errors).
    await tracer.span(
      'Handle referral booking',
      () =>
        handleReferralBooking({
          sessionId: payload.sessionId,
          sessionBookingId: payload.sessionBookingId,
          targetMemberId: payload.targetMemberId,
          memberEmail: member.email,
        }),
      { targetMemberId: payload.targetMemberId }
    );
    return;
  }

  // Cancellation: confirmation emails are intentionally out of scope, but we still
  // track the event for funnel/churn analysis. Best-effort so it can never 500 the
  // webhook (which would trigger Momence retries).
  try {
    const member = await fetchMomenceMember(String(payload.targetMemberId));
    const session = await resolveSession(payload.sessionId);
    await trackBookingEvent(tracer, 'booking_cancelled', member, session, payload);
  } catch (error) {
    log.warn(`Failed to track booking_cancelled for booking ${payload.sessionBookingId}`, error);
  }

  // Flag a converted referral whose converting booking was cancelled (admin
  // decides on clawback). Catches its own errors.
  await handleReferralCancellation(payload.sessionBookingId);
}

async function handleMemberEvent(
  event: MomenceEventType,
  payload: MomenceMemberPayload,
  tracer: WebhookTracer
): Promise<void> {
  const { email, firstName, lastName, memberId } = payload;

  const member = await tracer.span('Fetch Momence member', () => fetchMomenceMember(memberId), {
    memberId,
  });

  await tracer.span(
    'Upsert Mailchimp subscriber',
    () =>
      upsertSubscriber({
        email,
        firstName,
        lastName,
        phone: member.phone,
        birthday: member.birthday,
      }),
    { email }
  );

  const tags = member.tags.map((name) => ({ name, status: 'active' as const }));
  if (event === 'member-assigned') {
    tags.push({ name: 'Active Guest', status: 'active' });
  }
  if (tags.length > 0) {
    await tracer.span('Set Mailchimp tags', () => setSubscriberTags(email, tags), {
      email,
      tags: tags.map((t) => t.name),
    });
  }

  // Every customer gets the newsletter, as they did on Mailchimp. Best-effort
  // so a database blip never 500s the webhook (Mailchimp already synced).
  const joined = await tracer.span(
    'Add to mailing list',
    () =>
      subscribeToMailingList({
        email,
        firstName,
        lastName,
        phone: member.phone,
        tags: member.tags,
        list: 'newsletter',
        source: 'momence',
      }),
    { email }
  );
  if (joined.outcome === 'unavailable') {
    log.warn(`Could not add ${email} to the mailing list: ${joined.reason}`);
  }
}

async function handleAddressEvent(
  event: MomenceEventType,
  payload: MomenceAddressPayload,
  tracer: WebhookTracer
): Promise<void> {
  const member = await tracer.span(
    'Fetch Momence member',
    () => fetchMomenceMember(payload.memberId),
    { memberId: payload.memberId }
  );

  if (event === 'member-address-deleted') {
    await tracer.span(
      'Clear Mailchimp address',
      () => updateSubscriberAddress(member.email, null),
      {
        email: member.email,
      }
    );
  } else {
    await tracer.span(
      'Update Mailchimp address',
      () =>
        updateSubscriberAddress(member.email, {
          addr1: payload.address,
          city: payload.city,
          zip: payload.zipcode,
          country: payload.country,
        }),
      { email: member.email, address: payload.address }
    );
  }
}

/**
 * A report run finished — if it's one the business-report sync is waiting on,
 * persist it right now instead of leaving it parked until a later tick polls.
 * A failure here throws, the route 500s, and Momence's retry gives the
 * (idempotent) persist another chance.
 */
async function handleReportRunCompleted(
  payload: MomenceReportRunPayload,
  tracer: WebhookTracer
): Promise<void> {
  const { processCompletedReportRun } = await import('@/lib/reports/sync');
  const result = await tracer.span(
    'Persist completed report run',
    () => processCompletedReportRun(payload.id),
    { runId: payload.id }
  );

  if (!result.matched) {
    // Runs also get created by hand in the Momence dashboard; nothing to do.
    log.info(`Report run ${payload.id} is not one we're waiting on — ignoring`);
    return;
  }
  log.info(`Report run ${payload.id} processed`, { ...result });
}

const ID_RE = /^\d{1,20}$/;

/**
 * A guest checked in. Momence keeps only the flag on the booking, so this is
 * the one chance to keep the time: /admin/guests/check-ins reads it as the
 * guest's check-in time (lib/guests/floor.ts). A failure throws so Momence's
 * retry gets another go; the write is idempotent.
 */
async function handleCheckIn(
  payload: MomenceCheckInPayload,
  timestamp: string,
  tracer: WebhookTracer
): Promise<void> {
  const bookingId = String(payload.sessionBookingId ?? '');
  const sessionId = String(payload.sessionId ?? '');
  if (!ID_RE.test(bookingId) || !ID_RE.test(sessionId)) {
    log.warn('Check-in without a booking or session id — ignoring', { payload });
    return;
  }
  const at = Date.parse(payload.checkedInAt);
  const fallback = Date.parse(timestamp);
  const checkedInAt = new Date(
    Number.isFinite(at) ? at : Number.isFinite(fallback) ? fallback : Date.now()
  ).toISOString();

  const db = getDb();
  if (!db) throw new Error('Storage unavailable');

  const { recordMomenceCheckIn } = await import('@/lib/guests/floor');
  const written = await tracer.span(
    'Record check-in time',
    () =>
      recordMomenceCheckIn(db, {
        bookingId,
        sessionId,
        memberId: String(payload.memberId ?? ''),
        checkedInAt,
      }),
    { bookingId, sessionId, checkedInAt }
  );
  log.info(
    written
      ? `Check-in time recorded for booking ${bookingId}`
      : `Booking ${bookingId} already has this or a floor-recorded check-in time — kept it`
  );
}

const handler: TracedAPIRoute = async ({ request }, tracer) => {
  try {
    const { event, payload, requestId, timestamp } = await tracer.span(
      'Verify webhook',
      () => verifyMomenceWebhook(request),
      {}
    );

    log.info(`Received event: ${event}`, { requestId, timestamp, payload });

    if (MEMBER_EVENTS.includes(event as MomenceEventType)) {
      await handleMemberEvent(event as MomenceEventType, payload as MomenceMemberPayload, tracer);
    } else if (ADDRESS_EVENTS.includes(event as MomenceEventType)) {
      await handleAddressEvent(event as MomenceEventType, payload as MomenceAddressPayload, tracer);
    } else if (BOOKING_EVENTS.includes(event as MomenceEventType)) {
      await handleBookingEvent(event as MomenceEventType, payload as MomenceBookingPayload, tracer);
    } else if (event === 'session-booking-checked-in') {
      await handleCheckIn(payload as MomenceCheckInPayload, timestamp, tracer);
    } else if (event === 'host-report-run-completed') {
      await handleReportRunCompleted(payload as MomenceReportRunPayload, tracer);
    } else if (event === 'payment-transaction-succeeded') {
      // Packs and memberships for the campaign report. Momence sends this for
      // every charge; the handler drops the ones that are not purchases.
      await handlePaymentTransaction((payload as MomencePaymentTransactionPayload).id, tracer);
    } else {
      log.info(`Ignoring unhandled event: ${event}`);
    }

    return json({ success: true });
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      log.error(`Verification failed: ${error.message}`);
      return json({ error: 'Unauthorized' }, error.statusCode);
    }

    log.error('Webhook processing failed', error);
    return json({ error: 'Internal server error' }, 500);
  }
};

export const POST = instrumentWebhook('momence', handler);
