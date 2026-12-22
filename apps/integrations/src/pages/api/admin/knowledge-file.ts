// An image or PDF that was sent with a Pyre Agent question
// (lib/knowledge/file-store). The bucket is private: this route checks that
// the caller is in the conversation (its owner, or someone it is shared with)
// and that the file really belongs to one of its questions, then redirects
// to a short-lived signed URL, so an <img> can point straight here.
//
//   GET ?sessionId=<conversation or session>&path=<object path> → 302

import type { APIRoute } from 'astro';
import { requirePage } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { json } from '@/lib/http/route';
import { conversationOf, sessionsOf } from '@/lib/knowledge/conversation';
import { CHAT_MEDIA_BUCKET } from '@/lib/knowledge/file-store';
import { FILE_PATH_RE, filesFromJson } from '@/lib/knowledge/files';
import { conversationAccess } from '@/lib/knowledge/sharing';

export const prerender = false;

const PAGE = '/admin/ask';
const SIGNED_URL_TTL_SECONDS = 600;
const NOT_FOUND = 'File not found';

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requirePage(cookies, PAGE);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  const email = normalizeEmail(gate.user.email);
  if (!email) return json({ error: 'No session email' }, 403);

  const sessionId = (url.searchParams.get('sessionId') ?? '').trim();
  const path = url.searchParams.get('path') ?? '';
  if (!sessionId || sessionId.length > 200 || !FILE_PATH_RE.test(path)) {
    return json({ error: 'sessionId and path are required' }, 400);
  }

  // Not theirs and not shared with them reads as not there.
  const access = await conversationAccess(db, email, sessionId);
  if (access.role === 'none') return json({ error: NOT_FOUND }, 404);
  const owner = access.ownerEmail;
  const sessions = await sessionsOf(db, owner, await conversationOf(db, owner, sessionId));
  const { data, error } = await db
    .from('knowledge_queries')
    .select('attachments')
    .eq('asked_by', owner)
    .in('session_id', sessions)
    .limit(500);
  if (error) return json({ error: NOT_FOUND }, 404);
  const known = ((data ?? []) as { attachments: unknown }[]).some((row) =>
    filesFromJson(row.attachments).some((file) => file.path === path)
  );
  if (!known) return json({ error: NOT_FOUND }, 404);

  const { data: signed, error: signError } = await db.storage
    .from(CHAT_MEDIA_BUCKET)
    .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);
  if (signError || !signed?.signedUrl) return json({ error: NOT_FOUND }, 404);
  return new Response(null, {
    status: 302,
    headers: { Location: signed.signedUrl, 'Cache-Control': 'private, max-age=300' },
  });
};
