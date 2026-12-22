import { getRedis } from '@pyre/webhook-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CreateBatchSuccessResponse, Resend } from 'resend';
import type { CronJobContext } from '@/lib/cron/jobs';
import { getDb } from '@/lib/db';
import { hasEventBlocks } from '@/lib/email/events/fill';
import { refreshEvents } from '@/lib/email/events/source';
import { type BlockContent, blockContentSchema } from '@/lib/email/journeys/schema';
import { getEmailGate } from '../dev-mode';
import { getResend } from '../resend';
import { createPacer, loadSuppressedEmails, type Pacer, pacedCall } from '../resend-sync';
import { buildUnsubscribeUrl } from '../unsubscribe-token';
import {
  BATCH_SIZE,
  type BatchCopy,
  batchFailure,
  batchKeyPrefix,
  buildBatch,
  matchBatchResults,
  NEWSLETTER_TEMPLATE,
  newBatchKey,
  newsletterSendKey,
  newsletterSendKeyPrefix,
} from './batch';
import { ensureNewsletterCampaign } from './campaign';
import { NewsletterContentError, renderNewsletter } from './render';

// Sends approved newsletters (status 'sending', due by send_after) one email
// per person, through Resend's batch endpoint: 100 to a call, several calls at
// once. A run that stops with people left (one function's time is up) carries
// on from cursor_email in the next run, which ./continue.ts queues straight
// away; the hourly cron tick is only the backstop.
//
// One run at a time: a Redis lock keeps the tick, "send now" and a
// continuation from sending the same issue side by side, which would race on
// the cursor and the counts (never on who gets mail: see below).
//
// No one gets an issue twice, and no one is passed over: each copy is claimed
// in email_sends (send_key newsletter:{id}:{email}, unique) before it goes
// out, as 'pending' with its batch's Resend idempotency key, and becomes
// 'sent' only when Resend answers. A batch Resend turns down has its claims
// released and is built again on the next run. A batch with no clear answer (a
// timeout, a 5xx, a run that died mid-call) keeps its claims: the next run
// sends the same people again under the same key before anything else, so
// Resend either repeats its first answer or sends the batch now, whoever has
// joined the list since. Anyone who opted out in the meantime is left out of
// that second call (see settleBatch). A single address Resend refuses is
// logged as failed and not retried.
//
// An issue is only sent once this job has claimed it: started_at is set in the
// same statement that checks the issue is still approved and due, and
// unscheduling (cancelSend in ./admin.ts) only puts back an issue with no
// started_at. Whichever write lands first wins, so an issue an admin was told
// is a draft again is never sent from a list of due issues read earlier.
//
// Event blocks are brought up to date from Momence once, as the issue starts,
// and saved with it: every later run renders those same details, so everyone
// gets the same email and a batch asked for twice is the same batch.
//
// sent_count and failed_count are counted from email_sends, never added up
// run by run: a copy is recorded there before the issue's progress is saved,
// and a run can die, or the save fail, in between.
//
// Like every marketing send: anyone on email_suppressions is skipped (read in
// full at the start of a run; without it nothing goes out), every copy has its
// own signed unsubscribe link and one-click headers, and the 'newsletter'
// template must be live in this environment (/admin/email-templates), or the
// run does nothing at all. Staging shares the production database, so a run
// that sent only to the whitelist would still move the cursor past everyone
// else.

/** Stop starting new batches with less than this left, so the tick can finish. */
const RESERVE_MS = 10_000;
/** Issues handled per run; more than one is due only when someone queues several. */
const MAX_ISSUES = 5;
/**
 * Batch calls in flight at once. Each round reads this many batches' worth of
 * the list and sends them together, so a round costs about one Resend call's
 * time instead of four.
 */
export const PARALLEL_BATCHES = 4;
/**
 * Resend calls start at least this far apart: 5 a second, half of Resend's
 * team-wide limit of 10, so booking confirmations and journey emails sent
 * during a newsletter never hit a 429.
 */
export const NEWSLETTER_CALL_INTERVAL_MS = 200;

/**
 * A batch left unanswered for this long is given up on: Resend forgets a key
 * after 24 hours, and sending under a forgotten key could mail people twice.
 */
const PENDING_GIVE_UP_MS = 23 * 60 * 60 * 1000;
/** A round claims at most BATCH_SIZE * PARALLEL_BATCHES copies, and no round starts while any are pending. */
const PENDING_READ_LIMIT = 1000;

const LOCK_KEY = 'newsletter:send-lock';
/** Longer than the function can run (60s), so a crashed run's lock lapses on its own. */
const LOCK_TTL_SECONDS = 75;

interface NewsletterRow {
  id: string;
  campaign: string;
  list: string;
  segment_id: string | null;
  content: unknown;
  cursor_email: string | null;
  sent_count: number;
  suppressed_count: number;
  failed_count: number;
  started_at: string | null;
  created_by: string | null;
}

export interface IssueSummary {
  id: string;
  campaign: string;
  sent: number;
  suppressed: number;
  failed: number;
  /** Already had this issue (a run before this one sent it). */
  alreadySent: number;
  /**
   * Whether the issue is further along than when the run began: a copy went
   * out or was closed, or the cursor moved down the list. A run that only
   * found copies an earlier run sent has not moved.
   */
  advanced: boolean;
  /** Dry run: how many would be sent in this run. */
  wouldSend?: number;
  finished: boolean;
  error?: string;
}

export interface NewsletterSendSummary {
  dryRun: boolean;
  skipped?: string;
  issues: IssueSummary[];
}

/**
 * Holds the send lock for one run. Without Redis there is no lock (local dev,
 * E2E): the send_keys still keep anyone from getting an issue twice.
 */
async function acquireSendLock(): Promise<{ release(): Promise<void> } | null> {
  const redis = getRedis();
  if (!redis) return { release: async () => {} };
  const token = crypto.randomUUID();
  const claimed = await redis.set(LOCK_KEY, token, { nx: true, ex: LOCK_TTL_SECONDS });
  if (claimed === null) return null;
  return {
    release: async () => {
      try {
        // Only our own lock: one that lapsed may since belong to another run.
        if ((await redis.get<string>(LOCK_KEY)) === token) await redis.del(LOCK_KEY);
      } catch (error) {
        console.warn('[Newsletter] Could not release the send lock', error);
      }
    },
  };
}

export async function runNewsletterSends(
  ctx: CronJobContext,
  /** Only this issue: the admin's "send now", which starts it without waiting for the tick. */
  { onlyId }: { onlyId?: string } = {}
): Promise<NewsletterSendSummary> {
  const summary: NewsletterSendSummary = { dryRun: ctx.dryRun, issues: [] };
  const db = getDb();
  const resend = getResend();
  if (!db) return { ...summary, skipped: 'no-db' };
  if (!resend) return { ...summary, skipped: 'resend-not-configured' };

  let dueQuery = db
    .from('newsletters')
    .select(
      'id, campaign, list, segment_id, content, cursor_email, sent_count, suppressed_count, failed_count, started_at, created_by'
    )
    .eq('status', 'sending')
    .or(`send_after.is.null,send_after.lte.${new Date().toISOString()}`);
  if (onlyId) dueQuery = dueQuery.eq('id', onlyId);
  const { data, error } = await dueQuery.order('created_at').limit(MAX_ISSUES);
  if (error) throw new Error(`Could not read newsletters: ${error.message}`);
  const due = (data ?? []) as NewsletterRow[];
  if (due.length === 0) return summary;

  const gate = await getEmailGate();
  if (!gate.isLive(NEWSLETTER_TEMPLATE)) return { ...summary, skipped: 'template-not-live' };

  // A dry run writes nothing, so it needs no lock and never waits on one.
  const lock = ctx.dryRun ? { release: async () => {} } : await acquireSendLock();
  if (!lock) return { ...summary, skipped: 'already-sending' };

  try {
    const suppressed = await loadSuppressedEmails(db);
    // || not ??: a blanked variable is an empty string.
    const from =
      import.meta.env.NEWSLETTER_FROM ||
      process.env.NEWSLETTER_FROM ||
      import.meta.env.RESEND_FROM ||
      'Pyre <hello@pyresauna.com>';
    const pace = createPacer(NEWSLETTER_CALL_INTERVAL_MS);

    for (const row of due) {
      if (ctx.timeRemainingMs() < RESERVE_MS) break;
      summary.issues.push(await sendIssue(row, { db, resend, pace, suppressed, from, ctx }));
    }
    return summary;
  } finally {
    await lock.release();
  }
}

interface SendDeps {
  db: SupabaseClient;
  resend: Resend;
  pace: Pacer;
  suppressed: Set<string>;
  from: string;
  ctx: CronJobContext;
}

async function sendIssue(row: NewsletterRow, deps: SendDeps): Promise<IssueSummary> {
  const { db, ctx } = deps;
  const issue: IssueSummary = {
    id: row.id,
    campaign: row.campaign,
    sent: 0,
    suppressed: 0,
    failed: 0,
    alreadySent: 0,
    advanced: false,
    ...(ctx.dryRun && { wouldSend: 0 }),
    finished: false,
  };

  const stop = async (message: string): Promise<IssueSummary> => {
    console.error(`[Newsletter] ${row.campaign} (${row.id}) stopped: ${message}`);
    if (!ctx.dryRun) {
      await db.from('newsletters').update({ last_error: message }).eq('id', row.id);
    }
    return { ...issue, error: message };
  };

  const parsed = blockContentSchema.safeParse(row.content);
  if (!parsed.success) return stop(`The saved content is not valid: ${parsed.error.message}`);

  let content = parsed.data;
  if (!row.started_at && hasEventBlocks(content)) {
    const events = await refreshEvents(content);
    if (events.problems.length > 0) return stop(events.problems.map((p) => p.message).join(' '));
    content = events.content;
  }

  let template: Template;
  try {
    template = await renderNewsletter(content, row.campaign);
  } catch (error) {
    return stop(
      error instanceof NewsletterContentError
        ? error.problems.join(' ')
        : error instanceof Error
          ? error.message
          : String(error)
    );
  }

  // `row` was read before the issues ahead of this one were sent, which can be
  // most of a minute ago: an admin may have stopped or unscheduled it since.
  if (!ctx.dryRun) {
    const claimed = await claimIssue(db, row, content);
    if ('error' in claimed) return stop(claimed.error);
    if (!claimed.live) return { ...issue, error: 'cancelled' };
    // Made on approval; this is for when the campaign store was down then.
    if (!row.started_at) {
      await ensureNewsletterCampaign(row, row.created_by ?? 'newsletter');
    }
  }

  let cursor = row.cursor_email;
  const suppressedBefore = row.suppressed_count;

  // Progress is saved after every round, and only while the issue is still
  // sending: an admin who cancels mid-send stops it at the next one. Returns
  // the summary to stop with, or null to carry on.
  const saveProgress = async (): Promise<IssueSummary | null> => {
    const counts = await deliveredCounts(db, row.id);
    if ('error' in counts) return stop(`Could not count the copies sent: ${counts.error}`);
    const { data: still, error: saveError } = await db
      .from('newsletters')
      .update({
        cursor_email: cursor,
        sent_count: counts.sent,
        suppressed_count: suppressedBefore + issue.suppressed,
        failed_count: counts.failed,
        last_error: null,
      })
      .eq('id', row.id)
      .eq('status', 'sending')
      .select('id');
    if (saveError) return stop(`Could not save progress: ${saveError.message}`);
    if (!still || still.length === 0) {
      // Stopped while this round was going out. Its copies were sent all the
      // same, so the issue's counts still say so.
      const { error: countError } = await db
        .from('newsletters')
        .update({ sent_count: counts.sent, failed_count: counts.failed })
        .eq('id', row.id);
      if (countError) {
        console.error(
          `[Newsletter] Could not save a stopped issue's counts: ${countError.message}`
        );
      }
      return { ...issue, error: 'cancelled' };
    }
    return null;
  };

  // Batches an earlier run got no answer for come first. While any is left,
  // nothing else goes out: the rounds below read an existing claim as a copy
  // that was sent, which is only true once every pending one is settled.
  if (!ctx.dryRun) {
    const settled = await settlePending(row, template, deps);
    issue.sent += settled.sent;
    issue.failed += settled.failed;
    if (settled.sent + settled.failed + settled.closed > 0) {
      issue.advanced = true;
      const stopped = await saveProgress();
      if (stopped) return stopped;
    }
    if (settled.error !== undefined) return stop(settled.error);
  }

  const round = BATCH_SIZE * PARALLEL_BATCHES;
  while (ctx.timeRemainingMs() >= RESERVE_MS) {
    // A segment is worked out afresh each round, so someone who comes to match
    // it mid-send is included only if the cursor has yet to reach them.
    const audience = row.segment_id
      ? db
          .rpc('newsletter_segment_members', { p_segment: row.segment_id })
          .select('email, first_name')
      : db.from('newsletter_subscribers').select('email, first_name').contains('lists', [row.list]);
    let query = audience.order('email').limit(round);
    if (cursor) query = query.gt('email', cursor);
    const { data, error } = await query;
    const page = data as { email: string; first_name: string | null }[] | null;
    if (error) return stop(`Could not read the mailing list: ${error.message}`);
    if (!page || page.length === 0) {
      issue.finished = true;
      break;
    }

    // The round's batches, in list order, each sent in its own call.
    const chunks: (typeof page)[] = [];
    for (let i = 0; i < page.length; i += BATCH_SIZE) chunks.push(page.slice(i, i + BATCH_SIZE));
    const targetsOf = (chunk: typeof page) => chunk.filter((p) => !deps.suppressed.has(p.email));

    if (ctx.dryRun) {
      for (const chunk of chunks) {
        const targets = targetsOf(chunk);
        issue.suppressed += chunk.length - targets.length;
        issue.wouldSend = (issue.wouldSend ?? 0) + targets.length;
      }
      cursor = page[page.length - 1].email;
    } else {
      const outcomes = await Promise.all(
        chunks.map((chunk) => {
          const targets = targetsOf(chunk);
          return targets.length > 0
            ? sendBatch(row, template, targets, deps)
            : Promise.resolve<BatchOutcome>({ sent: 0, failed: 0, alreadySent: 0 });
        })
      );

      // The cursor only passes batches that all went out, up to the first that
      // failed: that one is retried next run. A later batch that did go out
      // is claimed, so the retry finds those people already sent. Copies are
      // counted once, when they go out; suppressed people when the cursor
      // passes them, since a retry reads them again.
      let failure: string | undefined;
      outcomes.forEach((outcome, i) => {
        if ('error' in outcome) {
          failure ??= outcome.error;
          return;
        }
        issue.sent += outcome.sent;
        issue.failed += outcome.failed;
        issue.alreadySent += outcome.alreadySent;
        if (outcome.sent + outcome.failed > 0) issue.advanced = true;
        if (failure === undefined) {
          const chunk = chunks[i];
          issue.suppressed += chunk.length - targetsOf(chunk).length;
          cursor = chunk[chunk.length - 1].email;
          issue.advanced = true;
        }
      });

      const stopped = await saveProgress();
      if (stopped) return stopped;
      if (failure !== undefined) return stop(failure);
    }

    if (page.length < round) {
      issue.finished = true;
      break;
    }
  }

  if (issue.finished && !ctx.dryRun) {
    // Counted once more, so the finished issue shows what the send log holds
    // even when an earlier run's progress was never saved.
    const counts = await deliveredCounts(db, row.id);
    if ('error' in counts) return stop(`Could not count the copies sent: ${counts.error}`);
    const { error: finishError } = await db
      .from('newsletters')
      .update({
        status: 'sent',
        finished_at: new Date().toISOString(),
        sent_count: counts.sent,
        failed_count: counts.failed,
      })
      .eq('id', row.id)
      .eq('status', 'sending');
    if (finishError) return stop(`Could not mark the issue as sent: ${finishError.message}`);
    console.info(
      `[Newsletter] ${row.campaign} finished: ${counts.sent} sent, ${suppressedBefore + issue.suppressed} suppressed, ${counts.failed} failed`
    );
  }
  return issue;
}

/**
 * Takes an issue for sending, or finds it is no longer this job's to send.
 * One that hasn't started is started here, in a single statement that also
 * checks it is still approved and due: cancelSend only unschedules an issue
 * with no started_at, so either that write wins and this one matches nothing,
 * or this one wins and the admin is told the issue has started.
 */
async function claimIssue(
  db: SupabaseClient,
  row: NewsletterRow,
  /** What this run renders: saved as the issue starts when it has events. */
  content: BlockContent
): Promise<{ live: boolean } | { error: string }> {
  if (!row.started_at) {
    const now = new Date().toISOString();
    const { data: started, error } = await db
      .from('newsletters')
      .update({ started_at: now, ...(hasEventBlocks(content) && { content }) })
      .eq('id', row.id)
      .eq('status', 'sending')
      .is('started_at', null)
      .or(`send_after.is.null,send_after.lte.${now}`)
      .select('id');
    if (error) return { error: `Could not start the issue: ${error.message}` };
    if (started && started.length > 0) return { live: true };
  }
  // Already started (by an earlier run, or one a moment ago): send on only
  // while it is still sending.
  const { data: sending, error } = await db
    .from('newsletters')
    .select('id')
    .eq('id', row.id)
    .eq('status', 'sending')
    .not('started_at', 'is', null);
  if (error) return { error: `Could not check the issue: ${error.message}` };
  return { live: Boolean(sending && sending.length > 0) };
}

/**
 * How many copies of an issue went out and how many were refused, from the
 * send log itself. email_sends is written before the issue's progress, so it
 * is the record that survives a run dying between the two.
 */
async function deliveredCounts(
  db: SupabaseClient,
  newsletterId: string
): Promise<{ sent: number; failed: number } | { error: string }> {
  const countOf = (status: 'sent' | 'failed') =>
    db
      .from('email_sends')
      .select('id', { count: 'exact', head: true })
      .eq('template', NEWSLETTER_TEMPLATE)
      .like('send_key', `${newsletterSendKeyPrefix(newsletterId)}%`)
      .eq('status', status);
  const [sent, failed] = await Promise.all([countOf('sent'), countOf('failed')]);
  const error = sent.error ?? failed.error;
  if (error) return { error: error.message };
  return { sent: sent.count ?? 0, failed: failed.count ?? 0 };
}

type BatchOutcome = { sent: number; failed: number; alreadySent: number } | { error: string };
type Delivered = { sent: number; failed: number } | { error: string };

type Template = Awaited<ReturnType<typeof renderNewsletter>>;
interface Target {
  email: string;
  first_name: string | null;
}
/** One copy and the id of its claim in email_sends. */
interface Claim {
  id: string;
  copy: BatchCopy;
}

/** Each target's personal copy, or why the batch can't be built. */
function buildCopies(
  row: NewsletterRow,
  template: Template,
  targets: readonly Target[],
  from: string
): { copies: BatchCopy[] } | { error: string } {
  const recipients = [];
  for (const t of targets) {
    const unsubscribeUrl = buildUnsubscribeUrl(t.email);
    // A marketing email without a working unsubscribe link is a compliance
    // bug, not a degraded mode.
    if (!unsubscribeUrl)
      return { error: 'No UNSUBSCRIBE_SECRET/CRON_SECRET to sign unsubscribe links' };
    recipients.push({ email: t.email, firstName: t.first_name, unsubscribeUrl });
  }
  // personalize() refuses a copy with a placeholder left in it. Report that on
  // the issue (last_error) rather than throwing out of the whole run, which
  // would stop every other due issue too.
  try {
    return { copies: buildBatch(template, recipients, { from, campaign: row.campaign }) };
  } catch (error) {
    return {
      error: `Could not personalize a batch: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** The email_sends columns every copy of an issue shares, whatever its outcome. */
function sendRow(row: NewsletterRow, copy: BatchCopy) {
  return {
    email: copy.email,
    template: NEWSLETTER_TEMPLATE,
    kind: 'marketing',
    campaign: row.campaign,
    send_key: newsletterSendKey(row.id, copy.email),
    subject: copy.subject,
  };
}

async function sendBatch(
  row: NewsletterRow,
  template: Template,
  targets: Target[],
  deps: SendDeps
): Promise<BatchOutcome> {
  const built = buildCopies(row, template, targets, deps.from);
  if ('error' in built) return built;
  const { copies } = built;

  // Claim every copy first, as pending under this batch's key.
  // ignoreDuplicates returns only the rows it inserted, so anyone missing
  // from the answer already has this issue (sendIssue settles every pending
  // claim before a round starts).
  const batchKey = newBatchKey(row.id);
  const { data: claimedRows, error: claimError } = await deps.db
    .from('email_sends')
    .upsert(
      copies.map((c) => ({ ...sendRow(row, c), status: 'pending', batch_key: batchKey })),
      { onConflict: 'send_key', ignoreDuplicates: true }
    )
    .select('id, email');
  if (claimError) return { error: `Could not claim sends: ${claimError.message}` };

  const claimedIds = new Map((claimedRows ?? []).map((r) => [r.email as string, r.id as string]));
  const claims = copies.flatMap((copy) => {
    const id = claimedIds.get(copy.email);
    return id ? [{ id, copy }] : [];
  });
  const alreadySent = copies.length - claims.length;
  if (claims.length === 0) return { sent: 0, failed: 0, alreadySent };

  const delivered = await deliver(row, batchKey, claims, deps, { firstCall: true });
  return 'error' in delivered ? delivered : { ...delivered, alreadySent };
}

/**
 * Settles the batches of this issue an earlier run left pending: sent, but
 * with no answer from Resend (or none that was recorded). Each goes out again
 * to the people it was claimed for, under its own key. `closed` counts the
 * claims of people who opted out while their batch was unanswered.
 */
async function settlePending(
  row: NewsletterRow,
  template: Template,
  deps: SendDeps
): Promise<{ sent: number; failed: number; closed: number; error?: string }> {
  const done = { sent: 0, failed: 0, closed: 0 };
  // In email order, the order the batch was first sent in: Resend only
  // repeats its first answer for the same body.
  const { data, error } = await deps.db
    .from('email_sends')
    .select('id, email, batch_key, sent_at')
    .eq('status', 'pending')
    .like('batch_key', `${batchKeyPrefix(row.id)}%`)
    .order('email')
    .limit(PENDING_READ_LIMIT);
  if (error) return { ...done, error: `Could not read unanswered batches: ${error.message}` };
  const pending = (data ?? []) as PendingRow[];
  if (pending.length === 0) return done;

  const batches = new Map<string, PendingRow[]>();
  for (const p of pending) batches.set(p.batch_key, [...(batches.get(p.batch_key) ?? []), p]);
  console.info(
    `[Newsletter] ${row.campaign}: settling ${batches.size} unanswered batch(es), ${pending.length} copies`
  );

  const outcomes = await Promise.all(
    [...batches].map(([batchKey, rows]) => settleBatch(row, template, batchKey, rows, deps))
  );
  let failure: string | undefined;
  for (const outcome of outcomes) {
    done.closed += outcome.closed;
    if ('error' in outcome) {
      failure ??= outcome.error;
    } else {
      done.sent += outcome.sent;
      done.failed += outcome.failed;
    }
  }
  return failure === undefined ? done : { ...done, error: failure };
}

interface PendingRow {
  id: string;
  email: string;
  batch_key: string;
  /** When the copy was claimed. */
  sent_at: string;
}

async function settleBatch(
  row: NewsletterRow,
  template: Template,
  batchKey: string,
  pending: PendingRow[],
  deps: SendDeps
): Promise<Delivered & { closed: number }> {
  const { db } = deps;

  // Nobody is mailed after they opt out. Whether this batch reached Resend
  // the first time is not known, so sending it again as it was could be the
  // first copy someone gets, after they unsubscribed. Their claims are closed
  // before anything is sent, and the batch goes out again without them, still
  // under its key. Resend then settles the question either way:
  //   - it never had the key: it sends the batch now, to the people left;
  //   - it has the key: the body no longer matches, it sends nothing and says
  //     so (key-used in deliver), which tells us the first call got through
  //     and everyone left was sent to then.
  // A closed claim keeps its send_key, so no later round picks the person up.
  // Only if the first call did get through did they receive a copy, sent
  // before they opted out; that can't be told apart here, and the note on
  // the claim says so.
  const optedOut = pending.filter((r) => deps.suppressed.has(r.email));
  const rows = pending.filter((r) => !deps.suppressed.has(r.email));
  if (optedOut.length > 0) {
    const { error } = await db
      .from('email_sends')
      .update({
        status: 'suppressed',
        error:
          'Opted out while Resend had not answered for their batch, so left out when it was sent again. If the first attempt reached Resend, it was delivered before they opted out.',
      })
      .in(
        'id',
        optedOut.map((r) => r.id)
      )
      .eq('status', 'pending');
    if (error) return { error: `Could not close an opted-out copy: ${error.message}`, closed: 0 };
  }
  const closed = optedOut.length;
  if (rows.length === 0) return { sent: 0, failed: 0, closed };

  const settled = await settleRemaining(row, template, batchKey, rows, deps);
  return { ...settled, closed };
}

/** Sends an unanswered batch again to the people still wanted, or gives up on it. */
async function settleRemaining(
  row: NewsletterRow,
  template: Template,
  batchKey: string,
  rows: PendingRow[],
  deps: SendDeps
): Promise<Delivered> {
  const { db } = deps;
  const claimedAt = Math.min(...rows.map((r) => new Date(r.sent_at).getTime()));
  if (Date.now() - claimedAt > PENDING_GIVE_UP_MS) {
    // Resend has forgotten the key, so asking again could mail these people a
    // second time. Missing an issue is the smaller harm; it shows as failed.
    const { error } = await db
      .from('email_sends')
      .update({
        status: 'failed',
        error: 'Resend never answered for this batch, and it is too late to ask again.',
      })
      .in(
        'id',
        rows.map((r) => r.id)
      );
    if (error) return { error: `Could not close an unanswered batch: ${error.message}` };
    return { sent: 0, failed: rows.length };
  }

  // The same people, on the list or not by now (leaving a list is not an
  // opt-out: those are on email_suppressions, and were taken out above).
  const emails = rows.map((r) => r.email);
  const { data: people, error } = await db
    .from('newsletter_subscribers')
    .select('email, first_name')
    .in('email', emails);
  if (error) return { error: `Could not read the mailing list: ${error.message}` };
  const names = new Map((people ?? []).map((p) => [p.email as string, p.first_name as string]));

  const built = buildCopies(
    row,
    template,
    emails.map((email) => ({ email, first_name: names.get(email) ?? null })),
    deps.from
  );
  if ('error' in built) return built;
  const ids = new Map(rows.map((r) => [r.email, r.id]));
  const claims = built.copies.map((copy) => ({ id: ids.get(copy.email) as string, copy }));
  return deliver(row, batchKey, claims, deps, { firstCall: false });
}

/**
 * Sends one claimed batch under its key and records what Resend said. On an
 * error the claims stay pending for the next run to settle, unless Resend
 * turned down a batch's first call: then nothing went out, and the claims are
 * released so the batch is built afresh.
 */
async function deliver(
  row: NewsletterRow,
  batchKey: string,
  claims: Claim[],
  { db, resend, pace }: SendDeps,
  { firstCall }: { firstCall: boolean }
): Promise<Delivered> {
  const ids = claims.map((c) => c.id);
  const options = { batchValidation: 'permissive' as const, idempotencyKey: batchKey };
  let result: Awaited<ReturnType<typeof pacedCall<CreateBatchSuccessResponse<typeof options>>>>;
  try {
    result = await pacedCall(pace, () =>
      resend.batch.send(
        claims.map((c) => c.copy.payload),
        options
      )
    );
  } catch (error) {
    result = {
      data: null,
      error: { message: error instanceof Error ? error.message : String(error) },
    };
  }

  if (result.error || !result.data) {
    const error = result.error ?? { message: 'no data' };
    const kind = batchFailure(error);
    if (kind === 'key-used') {
      // Resend has the key with another body (a name changed since), so the
      // first call got through. The Resend ids are lost; clicks fall back to
      // the tags.
      console.warn(`[Newsletter] ${row.campaign}: batch ${batchKey} was already sent`);
      const { error: recordError } = await db
        .from('email_sends')
        .update({ status: 'sent' })
        .in('id', ids);
      if (recordError) return { error: `Could not record batch results: ${recordError.message}` };
      return { sent: claims.length, failed: 0 };
    }
    // A refusal says nothing went out only on the first call. On a later one,
    // Resend may be refusing the retry (a rate limit, a quota) of a batch it
    // sent the first time.
    if (kind === 'refused' && firstCall) {
      const { error: releaseError } = await db.from('email_sends').delete().in('id', ids);
      if (releaseError) {
        // Left pending: the next run sends the same batch again.
        console.error(`[Newsletter] Could not release a refused batch: ${releaseError.message}`);
      }
    }
    return { error: `Resend batch failed: ${error.message}` };
  }

  const matched = matchBatchResults(
    claims.length,
    result.data.data ?? [],
    result.data.errors ?? []
  );
  // One write records every outcome: the Resend id (which the Resend webhook
  // uses to stamp delivery and clicks), or why Resend refused the address.
  // The send_key stays on a refused copy, so it isn't retried.
  const { error: recordError } = await db.from('email_sends').upsert(
    claims.map((c, i) => ({
      ...sendRow(row, c.copy),
      id: c.id,
      resend_id: matched[i].id ?? null,
      status: matched[i].error ? 'failed' : 'sent',
      error: matched[i].error ?? null,
    })),
    { onConflict: 'id' }
  );
  if (recordError) {
    // The emails went out, but their claims still say pending. Stop here: the
    // next run asks Resend again under the same key, gets the same answer,
    // and records it then.
    return { error: `Could not record batch results: ${recordError.message}` };
  }

  const failed = matched.filter((m) => m.error).length;
  return { sent: claims.length - failed, failed };
}
