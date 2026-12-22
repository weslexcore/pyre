// Pyre Agent artifacts (public.pyre_agent_artifacts): the pages the agent
// builds for a person. This is the store and the access rule; the routes on
// top are /api/agent/pyre (the agent's create, update, read and list, as the
// person in the conversation) and /api/admin/agent-artifacts (the person's
// own keep, rename, share and delete, and every read of a page to draw it).
//
// Who may open one: its owner; the people it is shared with by name; everyone
// who holds Pyre Agent, when it is shared with staff; and, for one still in
// its conversation, the people that conversation is shared with. Only its
// owner changes it. Opening one shows the page: the live data its script
// asks for is read with the owner's access, whoever is looking (./artifact-data).
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeEmail } from '@/lib/email/address';
import { SHARES as CONVERSATION_SHARES } from '@/lib/knowledge/sharing';
import {
  ARTIFACT_MAX_HTML,
  ARTIFACT_MAX_TITLE,
  ARTIFACT_UNSAVED_DAYS,
  type ArtifactKind,
  type ArtifactRole,
  type ArtifactSummary,
  type ArtifactView,
  artifactExpiry,
  isArtifactKind,
} from './artifact-types';

export const ARTIFACTS = 'pyre_agent_artifacts';
export const ARTIFACT_SHARES = 'pyre_agent_artifact_shares';

export interface PyreAgentArtifactRow {
  id: string;
  owner_email: string;
  title: string;
  kind: ArtifactKind;
  html: string;
  version: number;
  session_id: string | null;
  saved_at: string | null;
  /** Put away by its owner: out of the lists, but kept. */
  archived_at: string | null;
  shared_with_staff: boolean;
  created_at: string;
  updated_at: string;
}

/** Every column but the page, for lists. */
const SUMMARY_COLUMNS =
  'id, owner_email, title, kind, version, session_id, saved_at, archived_at, shared_with_staff, created_at, updated_at';

/** The most edits one update may carry. */
const MAX_EDITS = 40;
/** How many artifacts a list returns. */
const LIST_LIMIT = 100;

type Failure = { ok: false; error: string; status: number };

function fail(error: string, status = 400): Failure {
  return { ok: false, error, status };
}

function cleanTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.replace(/\s+/g, ' ').trim();
  return title && title.length <= ARTIFACT_MAX_TITLE ? title : null;
}

function cleanHtml(value: unknown): string | Failure {
  if (typeof value !== 'string' || !value.trim()) return fail('html is required');
  if (value.length > ARTIFACT_MAX_HTML) {
    return fail(
      `The page is ${value.length} characters; the most an artifact holds is ${ARTIFACT_MAX_HTML}. Shorten it, or read its data with pyre.read instead of writing the rows into the page.`
    );
  }
  return value;
}

export interface ArtifactEdit {
  find: string;
  replace: string;
}

/**
 * Exact find-and-replace edits, in order: each find must match the page as it
 * stands in exactly one place, so an edit never lands somewhere it was not
 * meant for. Pure; exported for tests.
 */
export function applyArtifactEdits(
  html: string,
  edits: readonly ArtifactEdit[]
): { ok: true; html: string } | { ok: false; error: string } {
  let next = html;
  for (const [index, edit] of edits.entries()) {
    if (!edit.find) return { ok: false, error: `Edit ${index + 1}: find is empty` };
    const at = next.indexOf(edit.find);
    if (at === -1) {
      return {
        ok: false,
        error: `Edit ${index + 1}: the find text is not in the page. Read it with read_artifact and copy the text exactly.`,
      };
    }
    if (next.indexOf(edit.find, at + 1) !== -1) {
      return {
        ok: false,
        error: `Edit ${index + 1}: the find text matches more than one place. Include more of the text around it.`,
      };
    }
    next = next.slice(0, at) + edit.replace + next.slice(at + edit.find.length);
  }
  return { ok: true, html: next };
}

function parseEdits(value: unknown): ArtifactEdit[] | Failure {
  if (!Array.isArray(value) || value.length === 0) return fail('edits must be a list');
  if (value.length > MAX_EDITS) return fail(`At most ${MAX_EDITS} edits in one update`);
  const edits: ArtifactEdit[] = [];
  for (const raw of value) {
    const edit = raw as { find?: unknown; replace?: unknown } | null;
    if (!edit || typeof edit.find !== 'string' || typeof edit.replace !== 'string') {
      return fail('Each edit needs find and replace as text');
    }
    edits.push({ find: edit.find, replace: edit.replace });
  }
  return edits;
}

/** What the agent is told about an artifact it made or changed. */
export function artifactReceipt(row: Omit<PyreAgentArtifactRow, 'html'>, origin: string) {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    version: row.version,
    saved: row.saved_at !== null,
    url: `${origin}/admin/ask/artifacts/${row.id}`,
  };
}

/**
 * Make an artifact for the person in the conversation. While here, let go of
 * the ones they never kept that are older than the conversation-only window.
 */
export async function createArtifact(
  db: SupabaseClient,
  by: { email: string; sessionId: string | null },
  input: Record<string, unknown>
): Promise<{ ok: true; row: PyreAgentArtifactRow } | Failure> {
  const title = cleanTitle(input.title);
  if (!title) return fail(`title is required (${ARTIFACT_MAX_TITLE} characters at most)`);
  const html = cleanHtml(input.html);
  if (typeof html !== 'string') return html;
  const kind = isArtifactKind(input.kind) ? input.kind : 'page';

  const cutoff = new Date(Date.now() - ARTIFACT_UNSAVED_DAYS * 86_400_000).toISOString();
  await db
    .from(ARTIFACTS)
    .delete()
    .eq('owner_email', by.email)
    .is('saved_at', null)
    .is('archived_at', null)
    .lt('updated_at', cutoff);

  const { data, error } = await db
    .from(ARTIFACTS)
    .insert({
      owner_email: by.email,
      title,
      kind,
      html,
      session_id: by.sessionId,
      saved_at: input.save === true ? new Date().toISOString() : null,
    })
    .select('*')
    .single();
  if (error || !data) return fail(error?.message ?? 'The artifact could not be saved', 500);
  return { ok: true, row: data as PyreAgentArtifactRow };
}

/**
 * Change an artifact, as its owner: the whole page (html) or exact edits to
 * it, its title, its kind, or keeping it (save: true). A change to the page
 * raises its version, which is what open copies redraw on.
 */
export async function updateArtifact(
  db: SupabaseClient,
  email: string,
  id: string,
  input: Record<string, unknown>
): Promise<{ ok: true; row: PyreAgentArtifactRow } | Failure> {
  const { data: found } = await db.from(ARTIFACTS).select('*').eq('id', id).maybeSingle();
  const row = found as PyreAgentArtifactRow | null;
  if (!row || row.owner_email !== email) {
    return fail('No artifact of theirs has that id. list_artifacts shows the ones they own.', 404);
  }

  const patch: Record<string, unknown> = {};
  if (input.html !== undefined && input.edits !== undefined) {
    return fail('Give html (the whole new page) or edits, not both');
  }
  if (input.html !== undefined) {
    const html = cleanHtml(input.html);
    if (typeof html !== 'string') return html;
    if (html !== row.html) patch.html = html;
  } else if (input.edits !== undefined) {
    const edits = parseEdits(input.edits);
    if (!Array.isArray(edits)) return edits;
    const edited = applyArtifactEdits(row.html, edits);
    if (!edited.ok) return fail(edited.error, 422);
    const html = cleanHtml(edited.html);
    if (typeof html !== 'string') return html;
    if (html !== row.html) patch.html = html;
  }
  if (input.title !== undefined) {
    const title = cleanTitle(input.title);
    if (!title) return fail(`title must be 1 to ${ARTIFACT_MAX_TITLE} characters`);
    if (title !== row.title) patch.title = title;
  }
  if (input.kind !== undefined) {
    if (!isArtifactKind(input.kind)) return fail('kind must be dashboard, document or page');
    if (input.kind !== row.kind) patch.kind = input.kind;
  }
  if (input.save === true && row.saved_at === null) patch.saved_at = new Date().toISOString();
  if (Object.keys(patch).length === 0) return { ok: true, row };
  if ('html' in patch) patch.version = row.version + 1;

  // The version read above guards the write: two changes at once do not
  // silently drop one of them.
  const { data, error } = await db
    .from(ARTIFACTS)
    .update(patch)
    .eq('id', id)
    .eq('version', row.version)
    .select('*')
    .maybeSingle();
  if (error) return fail(error.message, 500);
  if (!data) return fail('The artifact changed meanwhile; read it again and redo the change', 409);
  return { ok: true, row: data as PyreAgentArtifactRow };
}

/** Whether the person is in the conversation the session belongs to. */
async function inSharedConversation(
  db: SupabaseClient,
  email: string,
  sessionId: string
): Promise<boolean> {
  const { data: link } = await db
    .from('pyre_agent_session_links')
    .select('conversation_id')
    .eq('session_id', sessionId)
    .maybeSingle();
  const conversationId = (link as { conversation_id: string } | null)?.conversation_id ?? sessionId;
  const { data } = await db
    .from(CONVERSATION_SHARES)
    .select('owner_email, shared_with_email')
    .eq('conversation_id', conversationId)
    .limit(50);
  return ((data ?? []) as { owner_email: string; shared_with_email: string }[]).some(
    (share) => share.owner_email === email || share.shared_with_email === email
  );
}

/**
 * What `email` may do with an artifact, or null when it is not theirs to
 * open. `holdsAgent` is whether they hold the Pyre Agent page, which every
 * caller has already checked; it is what "shared with staff" means.
 */
export async function artifactRole(
  db: SupabaseClient,
  email: string,
  row: Pick<PyreAgentArtifactRow, 'id' | 'owner_email' | 'shared_with_staff' | 'session_id'>,
  holdsAgent = true
): Promise<ArtifactRole | null> {
  if (row.owner_email === email) return 'owner';
  if (row.shared_with_staff && holdsAgent) return 'viewer';
  const { data } = await db
    .from(ARTIFACT_SHARES)
    .select('artifact_id')
    .eq('artifact_id', row.id)
    .eq('shared_with_email', email)
    .maybeSingle();
  if (data) return 'viewer';
  if (row.session_id && (await inSharedConversation(db, email, row.session_id))) return 'viewer';
  return null;
}

/** The people an artifact is shared with by name, in the order they were added. */
export async function artifactSharedWith(db: SupabaseClient, id: string): Promise<string[]> {
  const { data } = await db
    .from(ARTIFACT_SHARES)
    .select('shared_with_email, created_at')
    .eq('artifact_id', id)
    .order('created_at', { ascending: true });
  return ((data ?? []) as { shared_with_email: string }[]).map((row) => row.shared_with_email);
}

export function artifactSummary(
  row: Omit<PyreAgentArtifactRow, 'html'>,
  role: ArtifactRole,
  names: Record<string, string>,
  sharedWith: string[] = []
): ArtifactSummary {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    version: row.version,
    saved: row.saved_at !== null,
    archived: row.archived_at !== null,
    expiresAt:
      row.saved_at === null && row.archived_at === null ? artifactExpiry(row.updated_at) : null,
    role,
    ownerName: names[row.owner_email] || 'A colleague',
    sharedWithStaff: row.shared_with_staff,
    sharedWith: role === 'owner' ? sharedWith : [],
    sessionId: role === 'owner' ? row.session_id : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function artifactView(
  row: PyreAgentArtifactRow,
  role: ArtifactRole,
  names: Record<string, string>,
  sharedWith: string[] = []
): ArtifactView {
  return { ...artifactSummary(row, role, names, sharedWith), html: row.html };
}

/** One artifact with its page, when the person may open it. */
export async function loadArtifact(
  db: SupabaseClient,
  email: string,
  id: string
): Promise<{ row: PyreAgentArtifactRow; role: ArtifactRole } | null> {
  const { data } = await db.from(ARTIFACTS).select('*').eq('id', id).maybeSingle();
  const row = data as PyreAgentArtifactRow | null;
  if (!row) return null;
  const role = await artifactRole(db, email, row);
  return role ? { row, role } : null;
}

type SummaryRow = Omit<PyreAgentArtifactRow, 'html'>;

/**
 * A person's library: the ones they kept; the ones they have not kept yet,
 * which go with their conversation when their time is up; the ones they
 * archived; and the kept ones shared with them (by name, or with all staff).
 * Newest change first.
 */
export async function listArtifacts(
  db: SupabaseClient,
  email: string
): Promise<{
  mine: SummaryRow[];
  unsaved: SummaryRow[];
  archived: SummaryRow[];
  shared: SummaryRow[];
}> {
  const [mineRes, sharesRes, staffRes] = await Promise.all([
    db
      .from(ARTIFACTS)
      .select(SUMMARY_COLUMNS)
      .eq('owner_email', email)
      .order('updated_at', { ascending: false })
      .limit(LIST_LIMIT),
    db.from(ARTIFACT_SHARES).select('artifact_id').eq('shared_with_email', email).limit(LIST_LIMIT),
    db
      .from(ARTIFACTS)
      .select(SUMMARY_COLUMNS)
      .eq('shared_with_staff', true)
      .neq('owner_email', email)
      .not('saved_at', 'is', null)
      .is('archived_at', null)
      .order('updated_at', { ascending: false })
      .limit(LIST_LIMIT),
  ]);
  const own = (mineRes.data ?? []) as unknown as SummaryRow[];
  const now = new Date().toISOString();
  const archived = own.filter((row) => row.archived_at !== null);
  const mine = own.filter((row) => row.archived_at === null && row.saved_at !== null);
  // Past its time and not swept yet: as good as gone.
  const unsaved = own.filter(
    (row) =>
      row.archived_at === null && row.saved_at === null && artifactExpiry(row.updated_at) > now
  );
  const shared = (staffRes.data ?? []) as unknown as SummaryRow[];
  const ids = ((sharesRes.data ?? []) as { artifact_id: string }[])
    .map((share) => share.artifact_id)
    .filter((id) => !shared.some((row) => row.id === id));
  if (ids.length > 0) {
    const { data } = await db
      .from(ARTIFACTS)
      .select(SUMMARY_COLUMNS)
      .in('id', ids)
      .neq('owner_email', email)
      .not('saved_at', 'is', null)
      .is('archived_at', null);
    shared.push(...((data ?? []) as unknown as SummaryRow[]));
    shared.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }
  return { mine, unsaved, archived, shared };
}

/** The agent's list: what this person owns (kept, or made in this conversation). */
export async function artifactsForAgent(
  db: SupabaseClient,
  email: string,
  sessionId: string,
  origin: string
) {
  const { data } = await db
    .from(ARTIFACTS)
    .select(SUMMARY_COLUMNS)
    .eq('owner_email', email)
    .order('updated_at', { ascending: false })
    .limit(LIST_LIMIT);
  const rows = ((data ?? []) as unknown as SummaryRow[]).filter(
    (row) => row.saved_at !== null || (!!sessionId && row.session_id === sessionId)
  );
  const { shared } = await listArtifacts(db, email);
  return {
    artifacts: rows.map((row) => ({
      ...artifactReceipt(row, origin),
      updatedAt: row.updated_at,
      sharedWithStaff: row.shared_with_staff,
    })),
    sharedWithThem: shared.map((row) => ({
      id: row.id,
      title: row.title,
      kind: row.kind,
      url: `${origin}/admin/ask/artifacts/${row.id}`,
      note: 'Someone else owns this one: it can be read and opened, not changed.',
    })),
  };
}

/** Normalised target of a share, or null. */
export function shareTarget(value: unknown, self: string): string | null {
  const email = normalizeEmail(typeof value === 'string' ? value : '');
  return email && email !== self ? email : null;
}
