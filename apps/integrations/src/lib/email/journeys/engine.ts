import { createWebhookLogger, getRedis } from '@pyre/webhook-core';
import { captureEvent } from '@/lib/analytics/posthog';
import type { CronJobContext } from '@/lib/cron/jobs';
import { getDb, type JourneyEnrollmentRow } from '@/lib/db';
import { type EmailGate, getEmailGate } from '@/lib/email/dev-mode';
import { fillJourneyEvents } from '@/lib/email/events/source';
import { sendTemplate } from '@/lib/email/send';
import { lookupSuppression } from '@/lib/email/suppression';
import {
  assignMemberTag,
  fetchHostMember,
  fetchMembersFiltered,
  findMemberByEmail,
  getTagIdByName,
  type HostMember,
  type MemberListFilter,
  removeMemberTag,
} from '@/lib/momence/host-api';
import { isMemberFirstBooking } from '@/lib/momence/members';
import type {
  BookingTriggerEvent,
  MailingListTriggerEvent,
  PurchaseTriggerEvent,
  TriggerEvent,
} from '@/lib/triggers/dispatch';
import {
  allMatch,
  buildContext,
  conditionCode,
  type EnrollmentContext,
  firstFailing,
  firstMatch,
  type JourneyContext,
  type MemberIdentity,
  mergeValues,
  resolveCreditsExpiry,
  resolveIntroExpiry,
} from './context';
import { fillContent, usedFields } from './merge-fields';
import {
  isSignupSource,
  type JourneyAction,
  type JourneyRecord,
  type JourneyStep,
  journeyCampaign,
  PURCHASE_TRIGGER_KINDS,
  type PurchaseTriggerKind,
  type Trigger,
} from './schema';
import { loadJourneys } from './store';
import {
  type AnchorTimes,
  clampToSendWindow,
  currentStepIndex,
  frequencyCapUntil,
  isStale,
  nextStepIndex,
  sendKeyFor,
  stepDueAt,
} from './timing';

const log = createWebhookLogger('Journeys');

// The journey engine. Journeys are rows in the journeys table (built in
// /admin/journeys, loaded through ./store). Three entry points:
//   enrollFromEvent()      — called by the trigger bus (Momence booking and
//                            purchase webhooks, mailing-list sign-ups)
//   runEnrollmentSweeps()  — hourly cron job finding audience-journey matches
//   advanceDueJourneys()   — hourly cron job running due steps
// Enrollment rows in journey_enrollments remember WHERE someone is (journey,
// waiting step, when it's due) and how they entered — never WHY. Exit, skip
// and enroll conditions re-read live Momence data right before each decision.
// Send dedupe rides email_sends.send_key inside sendTemplate.
//
// A switched-off journey neither enrolls nor advances: members mid-journey
// hold their step until it's switched back on. Test mode limits a journey to
// whitelisted addresses, end to end.
//
// Most enrollments are keyed on a Momence member id. A mailing-list sign-up
// who is not a customer is keyed on email instead (member_id null): Momence
// is looked up again before each of their steps, so once they become a
// customer their conditions, merge fields and tag actions see the real
// account. Until then they are a guest (context.ts guestMember): every
// condition reads as "no" and tag actions are skipped.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function isFastMode(): boolean {
  return import.meta.env.JOURNEY_FAST_MODE === 'true';
}

// --- Scheduling ---

/** When a step should run: its anchor + offset, kept inside the send window. */
function scheduleAt(step: JourneyStep, anchors: AnchorTimes, now: number): string {
  if (step.sendImmediately) return new Date(now).toISOString();
  const fastMode = isFastMode();
  // Unknown anchor (no intro offer): due now, and the due-time check skips it.
  const due = stepDueAt(step.timing, anchors, { fastMode }) ?? now;
  const at = Math.max(due, now);
  return new Date(fastMode ? at : clampToSendWindow(at)).toISOString();
}

interface Expiries {
  introExpiresAt: number | null;
  creditsExpireAt: number | null;
}

function anchorsFor(
  row: Pick<JourneyEnrollmentRow, 'anchor_at' | 'enrolled_at' | 'last_step_at'>,
  expiries: Expiries
): AnchorTimes {
  return {
    triggerAt: Date.parse(row.anchor_at ?? row.enrolled_at),
    previousAt: row.last_step_at ? Date.parse(row.last_step_at) : null,
    ...expiries,
  };
}

/** Live expiry dates for whichever expiry anchors these steps are timed from. */
async function resolveExpiries(steps: JourneyStep[], ctx: JourneyContext): Promise<Expiries> {
  const anchors = new Set(steps.map((s) => s.timing.anchor));
  const [introExpiresAt, creditsExpireAt] = await Promise.all([
    anchors.has('intro-expiry') ? resolveIntroExpiry(ctx).catch(() => null) : null,
    anchors.has('credits-expiry') ? resolveCreditsExpiry(ctx).catch(() => null) : null,
  ]);
  return { introExpiresAt, creditsExpireAt };
}

/** Expiry dates as remembered on the enrollment row (the fallback once a pack expires). */
function rememberExpiries(context: EnrollmentContext, expiries: Expiries): EnrollmentContext {
  return {
    ...context,
    ...(expiries.introExpiresAt !== null && {
      introExpiresAt: new Date(expiries.introExpiresAt).toISOString(),
    }),
    ...(expiries.creditsExpireAt !== null && {
      creditsExpireAt: new Date(expiries.creditsExpireAt).toISOString(),
    }),
  };
}

function rememberedExpiries(context: EnrollmentContext): Expiries {
  return {
    introExpiresAt: context.introExpiresAt ? Date.parse(context.introExpiresAt) : null,
    creditsExpireAt: context.creditsExpireAt ? Date.parse(context.creditsExpireAt) : null,
  };
}

// --- Actions ---

/** Who a tag action is for: an enrollment row, or someone resolved just now. */
type ActionTarget = Pick<JourneyEnrollmentRow, 'member_id' | 'email'>;

/** How the logs name someone: their member id, or their email when they have none. */
function personLabel(who: { member_id: number | null; email: string }): string {
  return who.member_id !== null ? `member ${who.member_id}` : who.email;
}

/** Their Momence member id; for an email-keyed enrollment, whoever Momence now has at that address. */
async function memberIdFor(who: ActionTarget): Promise<number | null> {
  if (who.member_id !== null) return who.member_id;
  try {
    return (await findMemberByEmail(who.email))?.id ?? null;
  } catch (error) {
    log.warn(`Momence lookup failed for ${who.email}`, error);
    return null;
  }
}

async function runActions(actions: JourneyAction[], who: ActionTarget): Promise<void> {
  if (actions.length === 0) return;
  const memberId = await memberIdFor(who);
  if (memberId === null) {
    // Tags live on a Momence customer; someone who isn't one has nowhere to put them.
    log.info(`Skipped ${actions.length} tag action(s) for ${who.email}: not a Momence customer`);
    return;
  }
  for (const action of actions) {
    try {
      const tagId = await getTagIdByName(action.tag);
      if (!tagId) {
        log.warn(`Tag "${action.tag}" not found in Momence — create it in the dashboard`);
        continue;
      }
      if (action.type === 'add-tag') await assignMemberTag(memberId, tagId);
      else await removeMemberTag(memberId, tagId);
    } catch (error) {
      log.warn(`Action ${action.type} "${action.tag}" failed for member ${memberId}`, error);
    }
  }
}

// --- Enrollment ---

export type EnrollOutcome =
  | 'enrolled'
  | 'already-enrolled'
  | 'cooling-down'
  | 'not-whitelisted'
  | 'no-steps'
  | 'unavailable';

interface EnrollOptions {
  dryRun?: boolean;
  /** What step timing counts from; defaults to now. */
  anchorAt?: number;
  context?: EnrollmentContext;
  /** Live context, when the caller already built one (enrollIf checks). */
  ctx?: JourneyContext;
  gate?: EmailGate;
  /**
   * Added by hand from the People tab: the re-entry rule (once ever, or the
   * cooldown) doesn't apply — an admin adding someone means it. Being in the
   * journey right now still blocks a second run.
   */
  manual?: boolean;
  /** Who added them by hand (recorded in the step log). */
  enrolledBy?: string;
}

export async function enrollMember(
  journey: JourneyRecord,
  identity: MemberIdentity,
  {
    dryRun = false,
    anchorAt,
    context = {},
    ctx,
    gate,
    manual = false,
    enrolledBy,
  }: EnrollOptions = {}
): Promise<EnrollOutcome> {
  const db = getDb();
  if (!db) return 'unavailable';
  const email = identity.email.toLowerCase();

  if (journey.testMode && !(gate ?? (await getEmailGate())).isAllowed(email)) {
    return 'not-whitelisted';
  }

  const steps = journey.definition.steps;
  const first = nextStepIndex(steps, null);
  if (first === null) return 'no-steps';

  const who = personLabel({ member_id: identity.memberId, email });

  // A member's runs are found by member id; someone who isn't a customer by email.
  let latestQuery = db
    .from('journey_enrollments')
    .select('status, cycle, ended_at, updated_at')
    .eq('journey_id', journey.id);
  latestQuery =
    identity.memberId !== null
      ? latestQuery.eq('member_id', identity.memberId)
      : latestQuery.is('member_id', null).eq('email', email);
  const { data: latest, error: latestError } = await latestQuery
    .order('cycle', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestError) {
    log.error(`Enroll lookup failed: ${journey.id} ${who}: ${latestError.message}`);
    return 'unavailable';
  }

  let cycle = 0;
  if (latest) {
    if (latest.status === 'active') return 'already-enrolled';
    const reentry = journey.definition.reentry;
    if (!manual) {
      if (reentry.mode === 'once') return 'already-enrolled';
      const endedAt = Date.parse(latest.ended_at ?? latest.updated_at);
      if (Date.now() - endedAt < reentry.days * DAY_MS) return 'cooling-down';
    }
    // A new run: its send keys carry the cycle, so its emails go out again.
    cycle = latest.cycle + 1;
  }

  if (dryRun) return 'enrolled';

  const now = Date.now();
  const anchor = anchorAt ?? now;
  const expiries = await resolveExpiries(
    steps,
    ctx ?? buildContext(identity, { enrollment: context })
  );
  const fullContext = rememberExpiries(context, expiries);

  const { data: inserted, error } = await db
    .from('journey_enrollments')
    .insert({
      journey_id: journey.id,
      member_id: identity.memberId,
      email,
      cycle,
      step: 0,
      current_step_key: steps[first].key,
      next_at: scheduleAt(steps[first], { triggerAt: anchor, previousAt: null, ...expiries }, now),
      status: 'active',
      anchor_at: new Date(anchor).toISOString(),
      context: fullContext,
    })
    .select('id')
    .single();

  if (error) {
    // Unique violation: a concurrent delivery enrolled them first.
    if (error.code === '23505') return 'already-enrolled';
    log.error(`Enroll failed: ${journey.id} ${who}: ${error.message}`);
    return 'unavailable';
  }

  log.info(`Enrolled ${who} into ${journey.id} (cycle ${cycle})`);
  if (inserted) {
    await logEvent(
      { id: (inserted as { id: string }).id, journey_id: journey.id, member_id: identity.memberId },
      'enrolled',
      null,
      manual ? (enrolledBy ? `manual:${enrolledBy}` : 'manual') : null
    );
  }
  await captureEvent({
    distinctId: email,
    event: 'journey_enrolled',
    properties: { journey: journey.id, cycle },
  });
  if (inserted && steps[first].sendImmediately) {
    await runImmediateSteps(journey, (inserted as { id: string }).id, gate);
  }
  return 'enrolled';
}

/**
 * Add someone by hand from the People tab — by Momence member id, or by email.
 * A mailing-list journey also takes an email that is not a Momence customer,
 * keyed on the email, as a sign-up would be.
 */
export async function enrollManually(
  journey: JourneyRecord,
  who: { memberId: number } | { email: string },
  actor?: string
): Promise<{ outcome: EnrollOutcome | 'not-found'; memberId?: number; email?: string }> {
  let member: HostMember | null;
  try {
    member =
      'memberId' in who ? await fetchHostMember(who.memberId) : await findMemberByEmail(who.email);
  } catch {
    member = null;
  }
  if (!member && 'email' in who && journey.definition.trigger.type === 'mailing-list-joined') {
    const email = who.email.trim().toLowerCase();
    const outcome = await enrollMember(
      journey,
      { memberId: null, email, firstName: '', lastName: '' },
      { manual: true, enrolledBy: actor }
    );
    return { outcome, email };
  }
  if (!member) return { outcome: 'not-found' };
  if (!member.email) return { outcome: 'not-found' };
  const outcome = await enrollMember(
    journey,
    {
      memberId: member.id,
      email: member.email,
      firstName: member.firstName,
      lastName: member.lastName,
    },
    { manual: true, enrolledBy: actor }
  );
  return { outcome, memberId: member.id, email: member.email };
}

function bookingContext(event: BookingTriggerEvent): EnrollmentContext {
  return {
    sessionId: event.sessionId,
    sessionBookingId: event.sessionBookingId,
    ...(event.sessionStartsAt && { sessionStartsAt: event.sessionStartsAt }),
    ...(event.sessionEndsAt && { sessionEndsAt: event.sessionEndsAt }),
  };
}

export async function enrollFromEvent(event: TriggerEvent): Promise<void> {
  if (event.type === 'purchase') return enrollFromPurchase(event);
  if (event.type === 'mailing-list-joined') return enrollFromMailingList(event);
  if (event.type !== 'session-booked') return;

  const journeys = (await loadJourneys()).filter(
    (j) => j.enabled && j.definition.trigger.type === 'session-booked'
  );
  if (journeys.length === 0) return;

  const gate = await getEmailGate();
  const context = bookingContext(event);
  const anchorAt = event.sessionEndsAt ? Date.parse(event.sessionEndsAt) : Date.now();
  let firstBooking: Promise<boolean | null> | null = null;
  // Looked up once for every journey that asks. Fails safe — null (unknown)
  // means no enrollment.
  const isFirstBooking = async () => {
    firstBooking ??= isMemberFirstBooking(String(event.memberId), event.sessionBookingId);
    return (await firstBooking) === true;
  };

  for (const journey of journeys) {
    const trigger = journey.definition.trigger as Extract<Trigger, { type: 'session-booked' }>;
    let refusal: string | null;
    try {
      if (journey.testMode && !gate.isAllowed(event.email)) {
        refusal = 'not-whitelisted';
      } else if (trigger.firstBookingOnly && !(await isFirstBooking())) {
        refusal = 'not-first-booking';
      } else {
        const ctx = buildContext(event, { enrollment: context });
        const failed = await firstFailing(ctx, journey.definition.enrollIf);
        refusal = failed
          ? `enroll-if:${conditionCode(failed)}`
          : refusalFor(
              journey,
              await enrollMember(journey, event, { anchorAt, context, ctx, gate })
            );
      }
    } catch (error) {
      log.warn(`Event enrollment check failed for ${journey.id}`, error);
      refusal = `check-failed:${errorMessage(error)}`;
    }
    if (refusal) await logNotEnrolled(journey, event, refusal);
  }
}

function isPurchaseTriggerKind(kind: string): kind is PurchaseTriggerKind {
  return (PURCHASE_TRIGGER_KINDS as readonly string[]).includes(kind);
}

async function enrollFromPurchase(event: PurchaseTriggerEvent): Promise<void> {
  const { kind } = event;
  if (!isPurchaseTriggerKind(kind)) return;

  const journeys = (await loadJourneys()).filter((j) => {
    const trigger = j.definition.trigger;
    return (
      j.enabled &&
      trigger.type === 'purchased' &&
      (trigger.kinds.length === 0 || trigger.kinds.includes(kind))
    );
  });
  if (journeys.length === 0) return;

  const gate = await getEmailGate();
  // Packs fresh: the purchase is seconds old, and enrollIf usually asks about it.
  const ctx = buildContext(event, { freshPacks: true });

  for (const journey of journeys) {
    let refusal: string | null;
    try {
      if (journey.testMode && !gate.isAllowed(event.email)) {
        refusal = 'not-whitelisted';
      } else {
        const failed = await firstFailing(ctx, journey.definition.enrollIf);
        refusal = failed
          ? `enroll-if:${conditionCode(failed)}`
          : refusalFor(journey, await enrollMember(journey, event, { ctx, gate }));
      }
    } catch (error) {
      log.warn(`Purchase enrollment check failed for ${journey.id}`, error);
      refusal = `check-failed:${errorMessage(error)}`;
    }
    if (refusal) await logNotEnrolled(journey, event, refusal);
  }
}

/**
 * Someone joined a mailing list with an address new to it. Every journey
 * waiting on that list (and, if it names any, that sign-up source) considers
 * them. Momence's own customers (source momence) and imported lists never
 * enroll: neither is someone signing up.
 *
 * A suppressed address is turned away before anything else is looked at:
 * joining the list never lifts a suppression, so it never starts a journey.
 * If the address belongs to a Momence customer they enroll as that member, so
 * every condition and tag action works; otherwise they enroll by email.
 */
async function enrollFromMailingList(event: MailingListTriggerEvent): Promise<void> {
  const source = event.source.toLowerCase();
  if (!isSignupSource(source)) return;

  const journeys = (await loadJourneys()).filter((j) => {
    const trigger = j.definition.trigger;
    return (
      j.enabled &&
      trigger.type === 'mailing-list-joined' &&
      event.lists.includes(trigger.list) &&
      (trigger.sources.length === 0 || trigger.sources.includes(source))
    );
  });
  if (journeys.length === 0) return;

  const email = event.email.trim().toLowerCase();
  const gate = await getEmailGate();

  // Looked up once, and only when a journey gets that far.
  let suppressed: Promise<boolean | null> | null = null;
  let identity: Promise<{ identity: MemberIdentity; member?: HostMember }> | null = null;
  const resolveIdentity = async (): Promise<{ identity: MemberIdentity; member?: HostMember }> => {
    let member: HostMember | null = null;
    try {
      member = await findMemberByEmail(email);
    } catch (error) {
      // Enroll by email: their steps look Momence up again before each send.
      log.warn(`Momence lookup failed for sign-up ${email}; enrolling by email`, error);
    }
    if (member) return { identity: memberIdentity(member), member };
    return {
      identity: {
        memberId: null,
        email,
        firstName: event.firstName ?? '',
        lastName: event.lastName ?? '',
      },
    };
  };

  for (const journey of journeys) {
    let refusal: string | null;
    let who: Pick<MemberIdentity, 'memberId' | 'email'> = { memberId: null, email };
    try {
      if (journey.testMode && !gate.isAllowed(email)) {
        refusal = 'not-whitelisted';
      } else {
        suppressed ??= lookupSuppression(email);
        const isSuppressed = await suppressed;
        if (isSuppressed === null) {
          // Fail closed, as sendTemplate does: unknown consent means no email.
          refusal = 'check-failed:the suppression list could not be read';
        } else if (isSuppressed) {
          refusal = 'suppressed';
        } else {
          identity ??= resolveIdentity();
          const resolved = await identity;
          who = resolved.identity;
          const ctx = buildContext(resolved.identity, { member: resolved.member });
          const failed = await firstFailing(ctx, journey.definition.enrollIf);
          if (failed) {
            refusal = `enroll-if:${conditionCode(failed)}`;
          } else {
            const outcome = await enrollMember(journey, resolved.identity, { ctx, gate });
            // A sign-up fires once: a repeat finds the address already on the
            // list and starts nothing. So an enrollment that could not be
            // saved is recorded where an admin can see it and add them by hand.
            refusal =
              outcome === 'unavailable'
                ? 'check-failed:the enrollment could not be saved'
                : refusalFor(journey, outcome);
          }
        }
      }
    } catch (error) {
      log.warn(`Sign-up enrollment check failed for ${journey.id}`, error);
      refusal = `check-failed:${errorMessage(error)}`;
    }
    if (refusal) await logNotEnrolled(journey, who, refusal);
  }
}

/**
 * An enrollMember outcome as a not-enrolled reason, or null when there is
 * nothing to record: they enrolled, or the journey itself is the problem
 * (no steps, storage down), which is for the logs, not the People tab.
 */
function refusalFor(journey: JourneyRecord, outcome: EnrollOutcome): string | null {
  switch (outcome) {
    case 'enrolled':
    case 'unavailable':
      return null;
    case 'no-steps':
      log.warn(`${journey.id} has no steps to enroll into`);
      return null;
    default:
      return outcome;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// --- Sweep enrollment (cron job) ---

const SWEEP_CURSOR_PREFIX = 'sweep:journey:';
const SWEEP_PAGE_SIZE = 100;
// Leave budget for the second journey-advance pass and the jobs after it.
const SWEEP_MIN_REMAINING_MS = 20_000;

interface SweepAudience {
  filter?: MemberListFilter;
  /** Momence's own "holds an active membership or pack" filter. */
  filterPreset?: 'with-active-membership';
  /** Code-level checks for what the Momence filter can't express. */
  matches(member: HostMember): boolean;
  /** A required tag doesn't exist in Momence, so nobody can match. */
  impossible?: string;
  /**
   * Last seen longer ago than the audience reaches. Members come sorted by
   * last visit, newest first, so once one is past the window everyone after
   * them is too and the scan can stop.
   */
  pastWindow(member: HostMember): boolean;
}

async function sweepAudience(trigger: Extract<Trigger, { type: 'sweep' }>): Promise<SweepAudience> {
  const withoutIds = (await Promise.all(trigger.withoutTags.map(getTagIdByName))).filter(
    (id): id is number => id !== null
  );
  const missingWith = [];
  for (const tag of trigger.withTags) {
    if ((await getTagIdByName(tag)) === null) missingWith.push(tag);
  }

  const filter: MemberListFilter = { type: 'and' };
  if (trigger.minVisits) {
    filter.visits = { count: { type: 'moreThan', value: trigger.minVisits - 1 } };
  }
  if (withoutIds.length > 0) {
    filter.customerTags = { type: 'and', customerHaveTag: 'not-have', tags: withoutIds };
  }

  const wantTags = trigger.withTags.map((t) => t.toLowerCase());
  const minVisits = trigger.minVisits ?? 0;
  const inactiveMs = trigger.inactiveDays ? trigger.inactiveDays * DAY_MS : null;
  const maxInactiveMs = trigger.maxInactiveDays ? trigger.maxInactiveDays * DAY_MS : null;

  return {
    filter: Object.keys(filter).length > 1 ? filter : undefined,
    filterPreset: trigger.withActivePurchase ? 'with-active-membership' : undefined,
    impossible: missingWith.length > 0 ? `missing tag: ${missingWith.join(', ')}` : undefined,
    pastWindow(member) {
      if (maxInactiveMs === null) return false;
      const lastSeen = Date.parse(member.lastSeen);
      return Number.isFinite(lastSeen) && Date.now() - lastSeen > maxInactiveMs;
    },
    matches(member) {
      // The visits filter may count bookings; require actual check-ins.
      if (member.visits.totalVisits < minVisits) return false;
      if (inactiveMs !== null || maxInactiveMs !== null) {
        const lastSeen = Date.parse(member.lastSeen);
        if (!Number.isFinite(lastSeen)) return false;
        const away = Date.now() - lastSeen;
        if (inactiveMs !== null && away < inactiveMs) return false;
        if (maxInactiveMs !== null && away > maxInactiveMs) return false;
      }
      const names = new Set(member.customerTags.map((t) => t.name.toLowerCase()));
      return wantTags.every((t) => names.has(t));
    },
  };
}

// Members are read in this order everywhere, which is what lets a scan stop
// as soon as it passes an audience's "seen within N days" edge.
const SWEEP_SORT = { sortBy: 'lastSeenAt', sortOrder: 'DESC' } as const;

const PREVIEW_MAX_PAGES = 30;
/** Enroll conditions can cost a Momence call each; check a sample and extrapolate. */
const PREVIEW_CONDITION_SAMPLE = 60;
const PREVIEW_CONDITION_CONCURRENCY = 10;

export interface AudiencePreview {
  /** Members read from Momence. */
  scanned: number;
  /** Members Momence's own filter returned in total. */
  totalCandidates: number;
  /** Matched the audience (days away, visits, tags). */
  inAudience: number;
  /** Of those, how many had the enroll conditions checked, and how many passed. */
  checked: number;
  passed: number;
  /** Estimated enrollments right now (exact when every match was checked). */
  estimated: number;
  sample: string[];
  /** The scan stopped at its page limit before reaching the end. */
  partial: boolean;
}

/**
 * Who an audience journey would enroll right now. Reads the member list the
 * way the sweep does (newest visit first, stopping once past the audience's
 * window), then checks the enroll conditions on a sample of the matches.
 * Doesn't look at who is already enrolled.
 */
export async function previewAudience(journey: JourneyRecord): Promise<AudiencePreview> {
  const empty: AudiencePreview = {
    scanned: 0,
    totalCandidates: 0,
    inAudience: 0,
    checked: 0,
    passed: 0,
    estimated: 0,
    sample: [],
    partial: false,
  };
  const trigger = journey.definition.trigger;
  if (trigger.type !== 'sweep') return empty;
  const audience = await sweepAudience(trigger);
  if (audience.impossible) return empty;

  let scanned = 0;
  let totalCandidates = 0;
  let partial = true;
  const matches: HostMember[] = [];
  for (let page = 0; page < PREVIEW_MAX_PAGES; page += 1) {
    const { members, totalCount } = await fetchMembersFiltered({
      page,
      pageSize: SWEEP_PAGE_SIZE,
      filter: audience.filter,
      filterPreset: audience.filterPreset,
      ...SWEEP_SORT,
    });
    totalCandidates = totalCount;
    scanned += members.length;
    let done = members.length < SWEEP_PAGE_SIZE;
    for (const member of members) {
      if (audience.pastWindow(member)) {
        done = true;
        break;
      }
      if (audience.matches(member)) matches.push(member);
    }
    if (done) {
      partial = false;
      break;
    }
  }

  const toCheck = matches.slice(0, PREVIEW_CONDITION_SAMPLE);
  const passedMembers: HostMember[] = [];
  if (journey.definition.enrollIf.length === 0) {
    passedMembers.push(...toCheck);
  } else {
    for (let i = 0; i < toCheck.length; i += PREVIEW_CONDITION_CONCURRENCY) {
      const batch = toCheck.slice(i, i + PREVIEW_CONDITION_CONCURRENCY);
      const results = await Promise.all(
        batch.map((member) =>
          allMatch(
            buildContext(memberIdentity(member), { member }),
            journey.definition.enrollIf
          ).catch(() => false)
        )
      );
      batch.forEach((member, j) => {
        if (results[j]) passedMembers.push(member);
      });
    }
  }

  const checked = toCheck.length;
  const passed = passedMembers.length;
  return {
    scanned,
    totalCandidates,
    inAudience: matches.length,
    checked,
    passed,
    estimated: checked === 0 ? 0 : Math.round((passed / checked) * matches.length),
    sample: passedMembers.slice(0, 10).map((m) => m.email),
    partial,
  };
}

function memberIdentity(member: HostMember): MemberIdentity {
  return {
    memberId: member.id,
    email: member.email,
    firstName: member.firstName,
    lastName: member.lastName,
  };
}

export async function runEnrollmentSweeps(ctx: CronJobContext): Promise<Record<string, unknown>> {
  const redis = getRedis();
  const journeys = (await loadJourneys()).filter((j) => j.definition.trigger.type === 'sweep');
  const gate = await getEmailGate();
  const summary: Record<string, unknown> = {};

  for (const journey of journeys) {
    const trigger = journey.definition.trigger as Extract<Trigger, { type: 'sweep' }>;
    if (!journey.enabled) {
      // Leave the Redis cursor alone — the sweep resumes mid-audience when the
      // journey comes back on.
      summary[journey.id] = { skipped: 'disabled' };
      continue;
    }
    if (ctx.timeRemainingMs() < SWEEP_MIN_REMAINING_MS) {
      summary[journey.id] = { skipped: 'out-of-time' };
      continue;
    }

    const audience = await sweepAudience(trigger);
    if (audience.impossible) {
      log.warn(`Sweep ${journey.id} can't match anyone (${audience.impossible})`);
      summary[journey.id] = { skipped: audience.impossible };
      continue;
    }

    const cursorKey = `${SWEEP_CURSOR_PREFIX}${journey.id}:cursor`;
    let page = 0;
    if (redis) {
      const cursor = await redis.get<number>(cursorKey);
      if (typeof cursor === 'number') page = cursor;
    }

    let scanned = 0;
    let enrolled = 0;
    let wrapped = false;

    while (ctx.timeRemainingMs() >= SWEEP_MIN_REMAINING_MS) {
      const { members } = await fetchMembersFiltered({
        page,
        pageSize: SWEEP_PAGE_SIZE,
        filter: audience.filter,
        filterPreset: audience.filterPreset,
        ...SWEEP_SORT,
      });
      scanned += members.length;

      let passedWindow = false;
      let outOfTime = false;
      for (const member of members) {
        // Checked per member, not just per page: a page of 100 can take longer
        // than the whole budget when Momence is slow. Stopping mid-page keeps
        // the cursor on this page, and enrollment is idempotent, so the next
        // tick rescans it harmlessly.
        if (ctx.timeRemainingMs() < SWEEP_MIN_REMAINING_MS) {
          outOfTime = true;
          break;
        }
        if (audience.pastWindow(member)) {
          passedWindow = true;
          break;
        }
        try {
          if (!audience.matches(member)) continue;
          if (journey.testMode && !gate.isAllowed(member.email)) continue;
          const identity = memberIdentity(member);
          const memberCtx = buildContext(identity, { member });
          if (!(await allMatch(memberCtx, journey.definition.enrollIf))) continue;
          const outcome = await enrollMember(journey, identity, {
            dryRun: ctx.dryRun,
            ctx: memberCtx,
            gate,
          });
          if (outcome === 'enrolled') enrolled += 1;
        } catch (error) {
          log.warn(`Sweep check/enroll failed for ${journey.id} member ${member.id}`, error);
        }
      }

      if (outOfTime) break;
      if (members.length < SWEEP_PAGE_SIZE || passedWindow) {
        // End of the audience (or past its "seen within" edge — everyone
        // further down was seen even longer ago) — next tick starts over
        // (enrollment is idempotent, so rescanning is cheap and catches new
        // matches).
        page = 0;
        wrapped = true;
        break;
      }
      page += 1;
    }

    if (redis && !ctx.dryRun) {
      await redis.set(cursorKey, page);
    }

    summary[journey.id] = { scanned, enrolled, resumePage: wrapped ? 0 : page };
  }

  return summary;
}

// --- Step advancement (cron job) ---

const ADVANCE_BATCH_SIZE = 50;
const ADVANCE_MIN_REMAINING_MS = 5_000;
/** A step whose anchor moved later (intro extended, timing edited) waits again. */
const EARLY_TOLERANCE_MS = 5 * 60_000;

async function recentMarketingSends(email: string, now: number): Promise<number[]> {
  const db = getDb();
  if (!db) return [];
  const { data, error } = await db
    .from('email_sends')
    .select('sent_at')
    .eq('email', email)
    .eq('kind', 'marketing')
    .eq('status', 'sent')
    .gte('sent_at', new Date(now - 7 * DAY_MS).toISOString());
  if (error) {
    log.warn(`Frequency-cap lookup failed for ${email}: ${error.message}`);
    return [];
  }
  return (data as { sent_at: string }[]).map((r) => Date.parse(r.sent_at));
}

export type StepOutcome =
  | { kind: 'sent' }
  | { kind: 'advanced'; reason: string }
  | { kind: 'exited'; reason: string }
  | { kind: 'deferred'; until: number; reason: string }
  | { kind: 'would-send'; label: string };

export async function advanceDueJourneys(ctx: CronJobContext): Promise<Record<string, unknown>> {
  const db = getDb();
  if (!db) return { skipped: 'supabase-not-configured' };

  // Only switched-on journeys' rows are loaded: a paused journey's backlog
  // stays due and sorts oldest-first, so skipping it in the loop would let it
  // eat the whole batch and stall every other journey.
  const journeys = new Map((await loadJourneys()).filter((j) => j.enabled).map((j) => [j.id, j]));
  if (journeys.size === 0) return { due: 0, enabledJourneys: 0 };

  const { data: due, error } = await db
    .from('journey_enrollments')
    .select('*')
    .eq('status', 'active')
    .lte('next_at', new Date().toISOString())
    .in('journey_id', [...journeys.keys()])
    .order('next_at', { ascending: true })
    .limit(ADVANCE_BATCH_SIZE);

  if (error) {
    log.error(`Could not load due enrollments: ${error.message}`);
    return { error: error.message };
  }

  const gate = await getEmailGate();
  const counts = { sent: 0, skippedSteps: 0, exited: 0, completed: 0, deferred: 0 };
  const wouldSend: string[] = [];

  for (const row of (due ?? []) as JourneyEnrollmentRow[]) {
    if (ctx.timeRemainingMs() < ADVANCE_MIN_REMAINING_MS) break;
    const journey = journeys.get(row.journey_id);
    if (!journey) continue;

    try {
      const outcome = await runDueStep(journey, row, { dryRun: ctx.dryRun, gate });
      if (!ctx.dryRun && (outcome.kind === 'sent' || outcome.kind === 'advanced')) {
        await runImmediateSteps(journey, row.id, gate);
      }
      switch (outcome.kind) {
        case 'sent':
          counts.sent += 1;
          break;
        case 'advanced':
          counts.skippedSteps += outcome.reason === 'completed' ? 0 : 1;
          if (outcome.reason === 'completed') counts.completed += 1;
          break;
        case 'exited':
          counts.exited += 1;
          break;
        case 'deferred':
          counts.deferred += 1;
          break;
        case 'would-send':
          wouldSend.push(outcome.label);
          break;
      }
    } catch (error) {
      // Leave the row as-is; next tick retries (send dedupe makes that safe).
      log.warn(`Advance failed for ${row.journey_id} ${personLabel(row)}`, error);
    }
  }

  return {
    due: due?.length ?? 0,
    ...counts,
    ...(ctx.dryRun && { wouldSend }),
  };
}

async function runDueStep(
  journey: JourneyRecord,
  row: JourneyEnrollmentRow,
  {
    dryRun,
    gate,
    immediate = false,
  }: {
    dryRun: boolean;
    gate: EmailGate;
    /**
     * Run it now regardless of its time (an admin's "run next step now" on a
     * test address): no waiting, no too-late skip, no frequency cap.
     */
    immediate?: boolean;
  }
): Promise<StepOutcome> {
  const steps = journey.definition.steps;
  const index = row.current_step_key ? currentStepIndex(steps, row.current_step_key) : null;
  if (index === null) {
    if (!dryRun) await completeJourney(journey, row);
    return { kind: 'advanced', reason: 'completed' };
  }
  const step = steps[index];
  const runNow = immediate || step.sendImmediately;

  if (journey.testMode && !gate.isAllowed(row.email)) {
    if (!dryRun) await exitJourney(journey, row, 'not-whitelisted', step.key);
    return { kind: 'exited', reason: 'not-whitelisted' };
  }

  // The row only stores id + email; pull the live member once per row so exit
  // checks, skip checks and merge fields all share it. Packs fresh: this is
  // the last look before a send. An email-keyed enrollment (a sign-up who
  // wasn't a customer) checks whether they are one now; if not, they are a
  // guest. The row and its send keys stay on the email either way.
  const member =
    row.member_id !== null
      ? await fetchHostMember(row.member_id)
      : await findMemberByEmail(row.email);
  const target: ActionTarget = { member_id: member?.id ?? null, email: row.email };
  const memberCtx = buildContext(
    {
      memberId: member?.id ?? null,
      email: row.email,
      firstName: member?.firstName ?? '',
      lastName: member?.lastName ?? '',
    },
    {
      ...(member && { member }),
      enrolledAt: Date.parse(row.enrolled_at),
      enrollment: row.context as EnrollmentContext,
      freshPacks: true,
    }
  );

  const exit = await firstMatch(memberCtx, journey.definition.exitIf);
  if (exit) {
    const reason = `exit:${conditionCode(exit)}`;
    if (!dryRun) await exitJourney(journey, row, reason, step.key);
    return { kind: 'exited', reason };
  }

  const now = Date.now();
  const anchors = anchorsFor(row, await resolveExpiries([step], memberCtx));

  if (!step.sendImmediately && step.timing.anchor !== 'previous') {
    const dueAt = stepDueAt(step.timing, anchors, { fastMode: isFastMode() });
    if (dueAt === null) {
      if (!dryRun) await advance(journey, row, step, memberCtx, 'no-expiry-date');
      return { kind: 'advanced', reason: 'no-expiry-date' };
    }
    if (!immediate && dueAt > now + EARLY_TOLERANCE_MS) {
      if (!dryRun) await reschedule(row, scheduleAt(step, anchors, now), step.key, 'not-yet-due');
      return { kind: 'deferred', until: dueAt, reason: 'not-yet-due' };
    }
    if (!immediate && isStale(step.timing, dueAt, anchors, now)) {
      if (!dryRun) await advance(journey, row, step, memberCtx, 'stale');
      return { kind: 'advanced', reason: 'stale' };
    }
  }

  const skip = await firstMatch(memberCtx, step.skipIf);
  if (skip) {
    const reason = `skip:${conditionCode(skip)}`;
    if (!dryRun) await advance(journey, row, step, memberCtx, reason);
    return { kind: 'advanced', reason };
  }

  if (step.content.type === 'none') {
    if (dryRun)
      return {
        kind: 'would-send',
        label: `${journey.id}/${step.key} (actions only) -> ${row.email}`,
      };
    await runActions(step.actions, target);
    await advance(journey, row, step, memberCtx, 'actions-only');
    return { kind: 'advanced', reason: 'actions-only' };
  }

  // Frequency cap across every journey — nobody gets a pile of marketing at once.
  const capUntil = runNow
    ? null
    : frequencyCapUntil(await recentMarketingSends(row.email, now), now);
  if (capUntil !== null) {
    if (!dryRun)
      await reschedule(
        row,
        new Date(isFastMode() ? capUntil : clampToSendWindow(capUntil)).toISOString(),
        step.key,
        'frequency-cap'
      );
    return { kind: 'deferred', until: capUntil, reason: 'frequency-cap' };
  }

  const events = await fillJourneyEvents(step.content);
  for (const problem of events.problems) {
    log.warn(`${journey.id}/${step.key}: left an event out of the email. ${problem.message}`);
  }
  const values = await mergeValues(memberCtx, usedFields(events.content));
  const { content, missing } = fillContent(events.content, values);
  if (missing.length > 0) {
    const reason = `missing-merge-field:${missing.join(',')}`;
    if (!dryRun) await advance(journey, row, step, memberCtx, reason);
    return { kind: 'advanced', reason };
  }

  const send: Parameters<typeof sendTemplate<'journey'>>[0] = {
    to: row.email,
    kind: 'marketing',
    sendKey: sendKeyFor(journey.id, row.member_id ?? row.email, step.key, row.cycle),
    memberId: target.member_id ?? undefined,
    journeyId: journey.id,
    stepId: step.key,
    journeyRevision: journey.revision,
    whitelistOnly: journey.testMode,
    template: 'journey',
    props: {
      firstName: memberCtx.firstName,
      format: content.format,
      html: content.html,
      subject: content.subject,
      preview: content.preview,
      background: content.background,
      logo: content.logo,
      blocks: content.blocks,
      fills: events.fills,
      campaign: journeyCampaign(journey.id, journey.definition),
      stepKey: step.key,
    },
  };

  if (dryRun) return { kind: 'would-send', label: `${journey.id}/${step.key} -> ${row.email}` };

  await runActions(step.actions, target);
  const result = await sendTemplate(send);

  if (result.status === 'suppressed' && result.reason === 'unsubscribed') {
    await exitJourney(journey, row, 'unsubscribed', step.key);
    return { kind: 'exited', reason: 'unsubscribed' };
  }

  if (result.status === 'sent') {
    await captureEvent({
      distinctId: row.email,
      event: 'journey_email_sent',
      properties: {
        journey: journey.id,
        step: step.key,
        template: send.template,
        cycle: row.cycle,
      },
    });
  }

  // 'sent', 'already-sent', and dev-gate suppression all advance — the step
  // is done either way.
  const outcome = result.status === 'sent' ? 'sent' : `${result.status}:${result.reason}`;
  await advance(journey, row, step, memberCtx, outcome);
  return result.status === 'sent' ? { kind: 'sent' } : { kind: 'advanced', reason: outcome };
}

/**
 * Run the "send immediately" steps someone is waiting on right now, one after
 * another, instead of leaving them for the hourly tick. Best-effort: the row
 * is already due now, so anything that fails here goes out on the next tick.
 */
async function runImmediateSteps(
  journey: JourneyRecord,
  enrollmentId: string,
  gate?: EmailGate
): Promise<void> {
  // A switched-off journey holds everyone where they are, people added by hand included.
  if (!journey.enabled) return;
  const steps = journey.definition.steps;
  try {
    const sendGate = gate ?? (await getEmailGate());
    for (let i = 0; i < steps.length; i += 1) {
      const row = await loadActiveEnrollment(journey, enrollmentId);
      if (!row?.current_step_key) return;
      const index = currentStepIndex(steps, row.current_step_key);
      if (index === null || !steps[index].sendImmediately) return;
      const outcome = await runDueStep(journey, row, { dryRun: false, gate: sendGate });
      if (outcome.kind !== 'sent' && outcome.kind !== 'advanced') return;
    }
  } catch (error) {
    log.warn(`Immediate step failed for ${journey.id} enrollment ${enrollmentId}`, error);
  }
}

async function advance(
  journey: JourneyRecord,
  row: JourneyEnrollmentRow,
  step: JourneyStep,
  memberCtx: JourneyContext,
  reason: string
): Promise<void> {
  const steps = journey.definition.steps;
  const nextIndex = nextStepIndex(steps, step.key);
  if (reason !== 'sent') log.info(`${journey.id}/${step.key} ${personLabel(row)}: ${reason}`);
  await logEvent(
    row,
    reason === 'sent' ? 'sent' : 'skipped',
    step.key,
    reason === 'sent' ? null : reason
  );
  if (nextIndex === null) {
    await completeJourney(journey, row);
    return;
  }

  const next = steps[nextIndex];
  const now = Date.now();
  const expiries = await resolveExpiries([next], memberCtx);
  const context = rememberExpiries(row.context as EnrollmentContext, expiries);
  const lastStepAt = new Date(now).toISOString();
  await transition(row, {
    current_step_key: next.key,
    last_step_at: lastStepAt,
    context: context as Record<string, unknown>,
    next_at: scheduleAt(next, anchorsFor({ ...row, last_step_at: lastStepAt }, expiries), now),
  });
}

async function completeJourney(journey: JourneyRecord, row: JourneyEnrollmentRow): Promise<void> {
  await logEvent(row, 'completed', null, null);
  await transition(row, {
    status: 'completed',
    next_at: null,
    current_step_key: null,
    ended_at: new Date().toISOString(),
  });
  await captureEvent({
    distinctId: row.email,
    event: 'journey_completed',
    properties: { journey: journey.id },
  });

  const { completionTag, onEnd } = journey.definition;
  await runActions(
    [...(completionTag ? [{ type: 'add-tag' as const, tag: completionTag }] : []), ...onEnd],
    row
  );
}

export async function exitJourney(
  journey: JourneyRecord,
  row: Pick<JourneyEnrollmentRow, 'id' | 'email' | 'member_id'>,
  reason: string,
  stepKey?: string
): Promise<void> {
  await logEvent({ ...row, journey_id: journey.id }, 'exited', stepKey ?? null, reason);
  await transition(row, {
    status: 'exited',
    exit_reason: reason,
    next_at: null,
    ended_at: new Date().toISOString(),
  });
  await captureEvent({
    distinctId: row.email,
    event: 'journey_exited',
    properties: { journey: journey.id, step: stepKey, reason },
  });
  await runActions(journey.definition.onEnd, row);
}

async function reschedule(
  row: JourneyEnrollmentRow,
  nextAt: string,
  stepKey: string,
  reason: string
): Promise<void> {
  await logEvent(row, 'deferred', stepKey, `${reason}:${nextAt}`);
  await transition(row, { next_at: nextAt });
}

// --- Step log (journey_step_events) ---

export type StepEventKind =
  | 'enrolled'
  | 'sent'
  | 'skipped'
  | 'deferred'
  | 'exited'
  | 'completed'
  | 'moved'
  | 'restarted'
  | 'not-enrolled';

/** Best-effort: a failed log write never fails the step it describes. */
async function logEvent(
  row: Pick<JourneyEnrollmentRow, 'id' | 'journey_id' | 'member_id'>,
  kind: StepEventKind,
  stepKey: string | null,
  detail: string | null
): Promise<void> {
  const db = getDb();
  if (!db) return;
  const { error } = await db.from('journey_step_events').insert({
    enrollment_id: row.id,
    journey_id: row.journey_id,
    member_id: row.member_id,
    step_key: stepKey,
    kind,
    detail: detail?.slice(0, 500) ?? null,
  });
  if (error) log.warn(`Step log write failed for ${row.id}: ${error.message}`);
}

/**
 * A Momence event handed this member to the journey and the journey turned
 * them away. No enrollment row exists, so the row carries their email for the
 * People tab. Best-effort like logEvent: never fails the trigger. Sweeps do
 * not log these (they re-check everyone every tick).
 */
async function logNotEnrolled(
  journey: Pick<JourneyRecord, 'id'>,
  who: Pick<MemberIdentity, 'memberId' | 'email'>,
  reason: string
): Promise<void> {
  const db = getDb();
  if (!db) return;
  try {
    const { error } = await db.from('journey_step_events').insert({
      enrollment_id: null,
      journey_id: journey.id,
      member_id: who.memberId,
      email: who.email.toLowerCase(),
      step_key: null,
      kind: 'not-enrolled',
      detail: reason.slice(0, 500),
    });
    if (error) throw new Error(error.message);
  } catch (error) {
    log.warn(
      `Not-enrolled log write failed for ${journey.id} ${personLabel({ member_id: who.memberId, email: who.email })}: ${errorMessage(error)}`
    );
  }
}

async function transition(
  row: Pick<JourneyEnrollmentRow, 'id'>,
  patch: Partial<
    Pick<
      JourneyEnrollmentRow,
      | 'current_step_key'
      | 'next_at'
      | 'status'
      | 'exit_reason'
      | 'last_step_at'
      | 'context'
      | 'ended_at'
    >
  >
): Promise<void> {
  const db = getDb();
  if (!db) return;
  const { error } = await db.from('journey_enrollments').update(patch).eq('id', row.id);
  if (error) {
    log.error(`Enrollment update failed for ${row.id}: ${error.message}`);
  }
}

// --- Admin-triggered maintenance ---

/**
 * Pull every step that came due while a journey was paused forward to now.
 * Without this, a journey paused for a month leaves rows sorted a month deep
 * at the head of the `order by next_at` queue, crowding out every other
 * journey's genuinely-due sends batch after batch. (Anchored steps that went
 * stale meanwhile are skipped at run time, not sent late.)
 */
export async function resumeHeldEnrollments(journeyId: string): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const now = new Date().toISOString();
  const { data, error } = await db
    .from('journey_enrollments')
    .update({ next_at: now })
    .eq('journey_id', journeyId)
    .eq('status', 'active')
    .lt('next_at', now)
    .select('id');
  if (error) {
    log.error(`Resume reschedule failed for ${journeyId}: ${error.message}`);
    return 0;
  }
  return data?.length ?? 0;
}

/**
 * Re-time people waiting on steps whose timing just changed. Uses what the
 * row remembers (anchor, previous step, last known intro expiry) — the
 * due-time check re-reads Momence anyway.
 */
export async function rescheduleWaiting(
  journey: JourneyRecord,
  stepKeys: string[]
): Promise<number> {
  const db = getDb();
  if (!db || stepKeys.length === 0) return 0;
  const { data, error } = await db
    .from('journey_enrollments')
    .select('*')
    .eq('journey_id', journey.id)
    .eq('status', 'active')
    .in('current_step_key', stepKeys);
  if (error) {
    log.error(`Reschedule lookup failed for ${journey.id}: ${error.message}`);
    return 0;
  }
  const now = Date.now();
  let updated = 0;
  for (const row of data as JourneyEnrollmentRow[]) {
    const step = journey.definition.steps.find((s) => s.key === row.current_step_key);
    if (!step) continue;
    const anchors = anchorsFor(row, rememberedExpiries(row.context as EnrollmentContext));
    await transition(row, { next_at: scheduleAt(step, anchors, now) });
    updated += 1;
  }
  return updated;
}

// --- Test controls (People tab, whitelisted addresses only) ---
//
// For walking a test address through a journey end to end without waiting
// days. Callers (the enrollments route) check the address is whitelisted —
// these never touch a real customer's run.

async function loadActiveEnrollment(
  journey: JourneyRecord,
  enrollmentId: string
): Promise<JourneyEnrollmentRow | null> {
  const db = getDb();
  if (!db) return null;
  const { data } = await db
    .from('journey_enrollments')
    .select('*')
    .eq('id', enrollmentId)
    .eq('journey_id', journey.id)
    .eq('status', 'active')
    .maybeSingle();
  return (data as JourneyEnrollmentRow | null) ?? null;
}

export type StepNowResult =
  | { ok: true; stepKey: string | null; outcome: StepOutcome }
  | { ok: false; error: string };

/**
 * Run someone's waiting step right now, through the real engine: exit rules,
 * skip rules, tag actions and the actual send. Ignores the step's time, the
 * too-late rule and the frequency cap; everything else is exactly what the
 * hourly tick would do.
 */
export async function runStepNow(
  journey: JourneyRecord,
  enrollmentId: string
): Promise<StepNowResult> {
  const row = await loadActiveEnrollment(journey, enrollmentId);
  if (!row) return { ok: false, error: 'They are not in this journey any more' };
  const gate = await getEmailGate();
  const outcome = await runDueStep(journey, row, { dryRun: false, gate, immediate: true });
  return { ok: true, stepKey: row.current_step_key, outcome };
}

/** Put someone on a given step, due now — to test one branch without the earlier emails. */
export async function moveToStep(
  journey: JourneyRecord,
  enrollmentId: string,
  stepKey: string,
  actor: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const step = journey.definition.steps.find((s) => s.key === stepKey);
  if (!step) return { ok: false, error: 'That step no longer exists' };
  if (step.archived) return { ok: false, error: 'That step is archived' };
  const row = await loadActiveEnrollment(journey, enrollmentId);
  if (!row) return { ok: false, error: 'They are not in this journey any more' };
  await logEvent(row, 'moved', stepKey, `by:${actor}`);
  await transition(row, { current_step_key: stepKey, next_at: new Date().toISOString() });
  return { ok: true };
}

/**
 * End someone's current run and start a fresh one from step 1. A new run's
 * send keys carry its cycle, so every email goes out again.
 */
export async function restartRun(
  journey: JourneyRecord,
  enrollmentId: string,
  actor: string
): Promise<{ ok: true; outcome: EnrollOutcome } | { ok: false; error: string }> {
  const row = await loadActiveEnrollment(journey, enrollmentId);
  if (!row) return { ok: false, error: 'They are not in this journey any more' };
  await logEvent(row, 'restarted', row.current_step_key, `by:${actor}`);
  await exitJourney(journey, row, `restarted-by:${actor}`, row.current_step_key ?? undefined);
  const member = row.member_id !== null ? await fetchHostMember(row.member_id) : null;
  const outcome = await enrollMember(
    journey,
    {
      memberId: row.member_id,
      email: row.email,
      firstName: member?.firstName ?? '',
      lastName: member?.lastName ?? '',
    },
    { manual: true, enrolledBy: actor }
  );
  return { ok: true, outcome };
}
