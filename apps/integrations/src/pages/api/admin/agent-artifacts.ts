// Pyre Agent artifacts, for the person looking at them: the library, one
// artifact's page to draw, the live data its script asks for, and what its
// owner does with it (keep, rename, share, delete). Everything needs the
// Pyre Agent page; what a person may open is decided per artifact
// (lib/pyre-agent/artifacts artifactRole), and an artifact they may not open
// reads as not there.
//
//   GET                → { mine, unsaved, archived, shared }: the ones they kept,
//                        the ones not kept yet (with when each expires), the
//                        ones they archived, and the ones shared with them
//   GET ?id=…          → { artifact } with its page
//   POST { action: 'read', id, source, input? }
//                      → { data } | 4xx { error }: one read for the artifact's
//                        script, made with its owner's access whoever is
//                        looking, and only from a source the page names
//                        (lib/pyre-agent/artifact-data)
//   POST { action: 'save', id }                       → { artifact }  (owner)
//   POST { action: 'rename', id, title }              → { artifact }  (owner)
//   POST { action: 'share' | 'unshare', id, email }   → { artifact }  (owner)
//   POST { action: 'share_staff', id, on }            → { artifact }  (owner)
//   POST { action: 'archive', id, on }                → { artifact }  (owner)
//   POST { action: 'check', id, block, index, checked }
//                      → { artifact } (owner): tick or clear one task of one
//                        markdown block, written into the page's own text
//   POST { action: 'delete', id }                     → { ok }        (owner)
//
// Sharing keeps the artifact: a shared one is in its owner's library.

import type { APIRoute } from 'astro';
import { getAccess, listStaff } from '@/lib/auth/access';
import { requirePage } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { beginMutation, dbError, isUuid, json } from '@/lib/http/route';
import { pageMentionCandidates } from '@/lib/mentions';
import {
  artifactNamesSource,
  isArtifactSource,
  runArtifactRead,
} from '@/lib/pyre-agent/artifact-data';
import { ARTIFACT_MAX_SHARED_WITH, toggleArtifactTask } from '@/lib/pyre-agent/artifact-types';
import {
  ARTIFACT_SHARES,
  ARTIFACTS,
  artifactSharedWith,
  artifactSummary,
  artifactView,
  listArtifacts,
  loadArtifact,
  type PyreAgentArtifactRow,
  shareTarget,
  updateArtifact,
} from '@/lib/pyre-agent/artifacts';
import { PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';
import { getPeopleNames } from '@/lib/sops/people';

export const prerender = false;

const NOT_FOUND = 'Artifact not found';
const OWNER_ACTIONS = [
  'save',
  'rename',
  'share',
  'unshare',
  'share_staff',
  'archive',
  'check',
  'delete',
];

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requirePage(cookies, PYRE_AGENT_HREF);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  const email = normalizeEmail(gate.user.email);
  if (!email) return json({ error: 'No session email' }, 403);

  const id = url.searchParams.get('id');
  if (id !== null) {
    if (!isUuid(id)) return json({ error: NOT_FOUND }, 404);
    const found = await loadArtifact(db, email, id);
    if (!found) return json({ error: NOT_FOUND }, 404);
    const [names, sharedWith] = await Promise.all([
      getPeopleNames([found.row.owner_email]),
      found.role === 'owner' ? artifactSharedWith(db, id) : Promise.resolve([]),
    ]);
    return json({ artifact: artifactView(found.row, found.role, names, sharedWith) });
  }

  const { mine, unsaved, archived, shared } = await listArtifacts(db, email);
  const names = await getPeopleNames([...new Set(shared.map((row) => row.owner_email))]);
  return json({
    mine: mine.map((row) => artifactSummary(row, 'owner', names)),
    unsaved: unsaved.map((row) => artifactSummary(row, 'owner', names)),
    archived: archived.map((row) => artifactSummary(row, 'owner', names)),
    shared: shared.map((row) => artifactSummary(row, 'viewer', names)),
  });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PYRE_AGENT_HREF);
  if (ready instanceof Response) return ready;
  const { db, email, body, gate } = ready;

  const id = body.id;
  if (!isUuid(id)) return json({ error: 'id is required' }, 400);
  const found = await loadArtifact(db, email, id);
  if (!found) return json({ error: NOT_FOUND }, 404);

  // The artifact's script asking for data: answered as its owner, for anyone
  // who may open it, and only from the sources the page itself names.
  if (body.action === 'read') {
    if (!isArtifactSource(body.source) || !artifactNamesSource(found.row.html, body.source)) {
      return json({ error: 'This artifact does not read that source' }, 403);
    }
    const owner = found.row.owner_email;
    const access = found.role === 'owner' ? gate.access : await getAccess(owner);
    if (!access) {
      return json({ error: "The artifact's owner no longer has access to the dashboard" }, 403);
    }
    const input =
      body.input && typeof body.input === 'object' && !Array.isArray(body.input)
        ? (body.input as Record<string, unknown>)
        : {};
    const result = await runArtifactRead(db, { email: owner, access }, body.source, input);
    if (result.status >= 400) {
      return json(
        { error: typeof result.body.error === 'string' ? result.body.error : 'The read failed' },
        result.status
      );
    }
    return json({ data: result.body });
  }

  if (typeof body.action !== 'string' || !OWNER_ACTIONS.includes(body.action)) {
    return json({ error: `action must be read, ${OWNER_ACTIONS.join(', ')}` }, 400);
  }
  if (found.role !== 'owner') return json({ error: 'Only its owner can change an artifact' }, 403);

  const respond = async (row: PyreAgentArtifactRow) => {
    const [names, sharedWith] = await Promise.all([
      getPeopleNames([row.owner_email]),
      artifactSharedWith(db, row.id),
    ]);
    return json({ artifact: artifactSummary(row, 'owner', names, sharedWith) });
  };
  /** Sharing keeps it: stamp saved_at when it is not kept yet. */
  const keep = async (extra: Record<string, unknown> = {}) => {
    const patch = {
      ...extra,
      ...(found.row.saved_at === null ? { saved_at: new Date().toISOString() } : {}),
    };
    if (Object.keys(patch).length === 0) return found.row;
    const { data, error } = await db
      .from(ARTIFACTS)
      .update(patch)
      .eq('id', id)
      .select('*')
      .single();
    if (error || !data) throw error ?? new Error('The artifact could not be updated');
    return data as PyreAgentArtifactRow;
  };

  try {
    switch (body.action) {
      case 'save':
        return respond(await keep());
      case 'rename': {
        const result = await updateArtifact(db, email, id, { title: body.title });
        if (!result.ok) return json({ error: result.error }, result.status);
        return respond(result.row);
      }
      case 'check': {
        if (typeof body.block !== 'number' || typeof body.index !== 'number') {
          return json({ error: 'block and index are required' }, 400);
        }
        const html = toggleArtifactTask(
          found.row.html,
          body.block,
          body.index,
          body.checked === true
        );
        if (html === null) return json({ error: 'This artifact has no such task' }, 404);
        const result = await updateArtifact(db, email, id, { html });
        if (!result.ok) return json({ error: result.error }, result.status);
        return respond(result.row);
      }
      case 'archive': {
        const { data, error } = await db
          .from(ARTIFACTS)
          .update({ archived_at: body.on === false ? null : new Date().toISOString() })
          .eq('id', id)
          .select('*')
          .single();
        if (error || !data) return dbError(error ?? { message: 'not updated' });
        return respond(data as PyreAgentArtifactRow);
      }
      case 'share_staff':
        return respond(await keep({ shared_with_staff: body.on === true }));
      case 'share': {
        const target = shareTarget(body.email, email);
        if (!target) return json({ error: 'email is required' }, 400);
        const holders = pageMentionCandidates((await listStaff()) ?? [], PYRE_AGENT_HREF);
        if (!holders.some((person) => person.email === target)) {
          return json({ error: 'Only people who can use Pyre Agent can be added' }, 400);
        }
        const have = await artifactSharedWith(db, id);
        if (!have.includes(target) && have.length >= ARTIFACT_MAX_SHARED_WITH) {
          return json(
            { error: `An artifact can be shared with ${ARTIFACT_MAX_SHARED_WITH} people at most` },
            409
          );
        }
        const { error } = await db
          .from(ARTIFACT_SHARES)
          .upsert(
            { artifact_id: id, shared_with_email: target, shared_by: email },
            { onConflict: 'artifact_id,shared_with_email', ignoreDuplicates: true }
          );
        if (error) return dbError(error);
        return respond(await keep());
      }
      case 'unshare': {
        const target = shareTarget(body.email, email);
        if (!target) return json({ error: 'email is required' }, 400);
        const { error } = await db
          .from(ARTIFACT_SHARES)
          .delete()
          .eq('artifact_id', id)
          .eq('shared_with_email', target);
        if (error) return dbError(error);
        return respond(found.row);
      }
      default: {
        const { error } = await db.from(ARTIFACTS).delete().eq('id', id).eq('owner_email', email);
        if (error) return dbError(error);
        return json({ ok: true });
      }
    }
  } catch (error) {
    console.error('[pyre-agent] artifact change failed:', error);
    return json({ error: 'The artifact could not be updated' }, 500);
  }
};
