// The live data an artifact's page may ask for (pyre.read in
// ./artifact-frame): the reads Pyre Agent makes in a conversation, by the
// same names, plus the floor's records (./reads/floor), each behind its own
// page grant.
//
// A read is always answered with the access of the artifact's OWNER, whoever
// is looking: sharing an artifact shares what it shows. The owner's access
// is resolved fresh on every read, so a page they lose stops showing in
// their artifacts too. Because a shared page is then a way to the owner's
// data, a page may read only the sources its own markup names
// (artifactNamesSource): someone it is shared with sees what the artifact
// was built to show, not everything its owner can open. Stripe also looks at
// who is looking (./artifact-stripe): lists of payments are for admins.
//
// Two callers: /api/admin/agent-artifacts (a page being looked at) and
// /api/agent/pyre op 'artifact_data' (the agent trying a read while it
// writes the page, as the person in the conversation, who will own it).
// Nothing here changes anything. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { DashboardAccess } from '@/lib/auth/access';
import { readStripeForArtifact } from './artifact-stripe';
import { isPyreReadOp, PYRE_READ_OPS, runPyreRead } from './read-ops';
import { AGENT_READS, isAgentReadOp, runAgentRead } from './reads';
import { FLOOR_READS } from './reads/floor';
import { type AgentReader, isReadError } from './reads/types';

/**
 * Reads an artifact cannot use: photos come back as addresses the frame is
 * not allowed to load, and finished markdown it has no use for; media hands
 * out a signed link to a private file, which is for pyre-agents alone.
 * momence is a live call to that service per read with the owner's admin
 * reach, which a shared page would make on every view; a page reads
 * business_overview or the guest reads instead. email_events is for writing
 * emails, and the schedule it lists is already public. subscribers is
 * people's addresses, which sharing a page would hand to people without that
 * page; segments has the counts. The Social page's reads (designs, one
 * design's code, the brand guide) are for making designs in the chat, not
 * for showing on a page; the Social page shows them itself.
 */
const NOT_FOR_ARTIFACTS = new Set([
  'photos',
  'media',
  'momence',
  'email_events',
  'subscribers',
  'social_designs',
  'social_design',
  'social_guide',
]);

/** Every source a page may read, by name. */
export function artifactSources(): string[] {
  return [
    ...Object.keys(AGENT_READS).filter((op) => !NOT_FOR_ARTIFACTS.has(op)),
    ...Object.keys(FLOOR_READS),
    ...PYRE_READ_OPS,
  ].sort();
}

export function isArtifactSource(source: unknown): source is string {
  return (
    typeof source === 'string' &&
    !NOT_FOR_ARTIFACTS.has(source) &&
    (isAgentReadOp(source) || isPyreReadOp(source) || Object.keys(FLOOR_READS).includes(source))
  );
}

/** Whether a page's markup names the source, as a whole word. */
export function artifactNamesSource(html: string, source: string): boolean {
  if (!/^[a-z_]+$/.test(source)) return false;
  return new RegExp(`(^|[^a-z_])${source}([^a-z_]|$)`).test(html);
}

/**
 * Whether a page's markup names a kind of change (pyre.write), as a whole
 * word: like its reads, a page makes only the changes it was written to make.
 */
export function artifactNamesWrite(html: string, kind: string): boolean {
  if (!/^[a-z_]+\.[a-z_]+$/.test(kind)) return false;
  const escaped = kind.replace('.', '\\.');
  return new RegExp(`(^|[^a-z_.])${escaped}([^a-z_.]|$)`).test(html);
}

/** One read for an artifact, as `reader` (its owner), for `viewer` to look at. */
export async function runArtifactRead(
  db: SupabaseClient,
  reader: AgentReader,
  source: unknown,
  input: Record<string, unknown>,
  viewer: DashboardAccess
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!isArtifactSource(source)) {
    return {
      status: 400,
      body: { error: `source must be one of: ${artifactSources().join(', ')}` },
    };
  }
  try {
    if (source === 'stripe') return await readStripeForArtifact(db, reader, input, viewer);
    if (isAgentReadOp(source)) return await runAgentRead(db, reader, source, input);
    if (isPyreReadOp(source)) return await runPyreRead(db, reader, source, input);
    const read = FLOOR_READS[source];
    if (!read.canRead(reader.access)) return { status: 403, body: { error: read.noAccess } };
    const result = await read.read(db, reader, input);
    return isReadError(result)
      ? { status: result.status ?? 400, body: { error: result.error } }
      : { status: 200, body: result };
  } catch (error) {
    console.error(`[pyre-agent] artifact read ${source} failed:`, error);
    return { status: 500, body: { error: 'The read failed' } };
  }
}
