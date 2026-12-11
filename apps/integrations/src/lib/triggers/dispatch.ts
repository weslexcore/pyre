import { createWebhookLogger } from '@pyre/webhook-core';
import type { MailingList } from '@/lib/mailing-list/subscribe';
import type { PurchaseKind } from '@/lib/purchases/classify';

const log = createWebhookLogger('Triggers');

// Tiny internal event bus. Producers: the Momence webhook route (bookings),
// lib/purchases/capture.ts (payment-transaction-succeeded, one event per
// pack or membership line item) and lib/mailing-list/subscribe.ts (an address
// joining a mailing list for the first time). The only consumer is the journey engine's
// event-driven enrollment — kept behind a lazy import so webhook cold starts
// don't pay for the engine until a trigger actually fires.

export interface BookingTriggerEvent {
  type: 'session-booked' | 'session-booking-cancelled';
  memberId: number;
  email: string;
  firstName: string;
  lastName: string;
  sessionId: number;
  sessionBookingId: number;
  /** ISO times of the booked session, when the events feed resolved it. */
  sessionStartsAt?: string;
  sessionEndsAt?: string;
}

export interface PurchaseTriggerEvent {
  type: 'purchase';
  memberId: number;
  email: string;
  firstName: string;
  lastName: string;
  saleId: number;
  itemType: string;
  itemName: string;
  /** catalog item id — for memberships this is the membership id */
  saleItemId: number;
  unitPrice: string;
  kind: PurchaseKind;
}

/**
 * An address joined a mailing list it was not on. Only an email: most
 * sign-ups are not Momence customers, so there is no member id.
 */
export interface MailingListTriggerEvent {
  type: 'mailing-list-joined';
  email: string;
  /** The lists this sign-up added (a volunteer joins both). */
  lists: MailingList[];
  /** Where they signed up: website_form, promo_popup, volunteer, momence… */
  source: string;
  firstName?: string;
  lastName?: string;
}

export type TriggerEvent = BookingTriggerEvent | PurchaseTriggerEvent | MailingListTriggerEvent;
export type TriggerEventType = TriggerEvent['type'];

// Best-effort: trigger fan-out must never fail the producer (a webhook 500
// would cause Momence retries; a poller crash would stall the cursor; a
// sign-up form must answer the same whatever happens here).
export async function dispatchTrigger(event: TriggerEvent): Promise<void> {
  try {
    const { enrollFromEvent } = await import('@/lib/email/journeys/engine');
    await enrollFromEvent(event);
  } catch (error) {
    const who = 'memberId' in event ? `member ${event.memberId}` : event.email;
    log.warn(`Trigger dispatch failed for ${event.type} (${who})`, error);
  }
}
