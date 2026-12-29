import { createWebhookLogger, type WebhookTracer } from '@pyre/webhook-core';
import { hasBearer } from '@/lib/http/bearer';
import { json } from '@/lib/http/route';
import { subscribeToMailingList } from '@/lib/mailing-list/subscribe';
import { fetchMomenceMembers, type MomenceMemberData } from '@/lib/momence/members';
import { instrumentWebhook, type TracedAPIRoute } from '@/lib/webhooks/instrument';

export const prerender = false;

const log = createWebhookLogger('Momence Backfill');

const DEFAULT_LIMIT = 25;

async function syncMember(
  member: MomenceMemberData,
  dryRun: boolean,
  tracer: WebhookTracer
): Promise<{ success: boolean; error?: string }> {
  try {
    if (dryRun) {
      log.info(`[dry run] Would add ${member.email} to the mailing list`, {
        tags: member.tags,
      });
      return { success: true };
    }

    const joined = await tracer.span(
      `Add to mailing list: ${member.email}`,
      () =>
        subscribeToMailingList({
          email: member.email,
          firstName: member.firstName,
          lastName: member.lastName,
          phone: member.phone,
          tags: member.tags,
          list: 'newsletter',
          source: 'momence',
        }),
      { email: member.email }
    );
    if (joined.outcome === 'unavailable') {
      throw new Error(`Mailing list unavailable: ${joined.reason}`);
    }

    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error(`Failed to sync member ${member.email}: ${message}`);
    return { success: false, error: message };
  }
}

const handler: TracedAPIRoute = async ({ request, url }, tracer) => {
  const expectedSecret = import.meta.env.MOMENCE_BACKFILL_SECRET;

  if (!expectedSecret) {
    log.error('MOMENCE_BACKFILL_SECRET not configured');
    return json({ error: 'Not configured' }, 500);
  }

  if (!hasBearer(request, expectedSecret, 'momence-backfill')) {
    return json({ error: 'Unauthorized' }, 401);
  }

  const offset = Number.parseInt(url.searchParams.get('offset') ?? '0', 10);
  const limit = Number.parseInt(url.searchParams.get('limit') ?? String(DEFAULT_LIMIT), 10);
  const dryRun = url.searchParams.get('dryRun') === 'true';

  log.info(`Starting backfill: offset=${offset} limit=${limit} dryRun=${dryRun}`);

  try {
    const page = Math.floor(offset / limit);
    const { members, totalCount } = await tracer.span(
      'Fetch Momence members',
      () => fetchMomenceMembers(page, limit),
      { page, limit }
    );

    log.info(`Processing ${members.length} members (total in Momence: ${totalCount})`);

    const results: { email: string; success: boolean; error?: string }[] = [];

    for (const member of members) {
      const result = await syncMember(member, dryRun, tracer);
      results.push({ email: member.email, ...result });
    }

    const successes = results.filter((r) => r.success).length;
    const failures = results.filter((r) => !r.success);

    log.info(`Backfill complete: ${successes} synced, ${failures.length} failed`);

    return json({
      totalInMomence: totalCount,
      dryRun,
      processed: results.length,
      successes,
      failures,
      offset,
      limit,
      nextOffset: offset + members.length < totalCount ? offset + members.length : null,
    });
  } catch (error) {
    log.error('Backfill failed', error);
    return json({ error: 'Backfill failed' }, 500);
  }
};

export const POST = instrumentWebhook('momence-backfill', handler);
