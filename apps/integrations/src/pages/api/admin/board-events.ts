// The trail and the thread. Every mechanical change a goal or a card goes
// through is written here by the routes that made it (lib/boards/events.ts);
// this route is how a page reads them back, and the one place a person can
// add a line of their own.
//
// Comments share the event store with changes. The card UI separates
// discussion from the audit trail using the event action.
//
//   GET ?cardId=<uuid>   → { events, people, mentionPeople, attachments, pyreAgent? }
//     pyreAgent.work, when the agent's replies came with proposed changes or
//     suggestions this viewer acts on (lib/pyre-agent/card-replies).
//   GET ?goalId=<uuid>   → { events, people, mentionPeople }
//   GET ?since=<iso>     → { events, people }   (the recent-activity read)
//   POST { cardId? | goalId?, note, attachmentIds? } → { event, attachments?, pyreAgent? } 201
//
// A card comment may carry files its author staged through board-media
// (for: 'comment'), and may be files alone; a goal has no board to keep
// files on, so a goal comment is words only.
//
// A card comment that names Pyre Agent (@pyre, or the name set on
// /admin/settings) also starts it, as the writer; its answer arrives as a
// comment of its own (lib/pyre-agent/card-mentions). `pyreAgent` carries
// that to the thread: on GET the name to type and whether a reply is on its
// way, on POST whether this comment started one (and why not, when it named
// the agent and could not).

import { BOARDS_HREF } from '@/components/admin/adminTools';
import { listStaff } from '@/lib/auth/access';
import { canManageBoards, canViewBoard } from '@/lib/boards/access';
import { loadCommentAttachments } from '@/lib/boards/card-media';
import { addCardComment } from '@/lib/boards/comment';
import { loadEventsFor, loadEventsSince } from '@/lib/boards/events';
import { normalizeCommentFileIds, summaryOf } from '@/lib/boards/files';
import { mentionPeople } from '@/lib/boards/mentions';
import { boardsForGoal, canReachGoal, loadCard } from '@/lib/boards/store';
import { BOARD_LIMITS } from '@/lib/boards/types';
import type { BoardEventRow, GoalRow } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import {
  type APIRoute,
  beginMutation,
  beginRead,
  type Db,
  dbError,
  isUuidParam,
  json,
} from '@/lib/http/route';
import { mentionedAddresses } from '@/lib/mentions';
import { notifyGoalComment } from '@/lib/notifications/goals';
import { markSourceRead } from '@/lib/notifications/notify';
import {
  agentMentionSettings,
  canMentionAgent,
  cardAgentWorking,
  startCardMention,
} from '@/lib/pyre-agent/card-mentions';
import { cardAgentWork } from '@/lib/pyre-agent/card-replies';
import { PYRE_AGENT_NAME } from '@/lib/pyre-agent/mention';
import { getPeopleNames } from '@/lib/sops/people';

/** How far back the recent-activity read may reach in one request. */
const MAX_SINCE_DAYS = 90;

export const GET: APIRoute = async ({ cookies, url }) => {
  // A board page shows its goal's trail and its cards'. The subject checks
  // below do the narrowing to the boards this viewer actually holds.
  const ready = await beginRead(cookies, BOARDS_HREF);
  if (ready instanceof Response) return ready;
  const { db, gate } = ready;

  const cardId = url.searchParams.get('cardId');
  const goalId = url.searchParams.get('goalId');
  const since = url.searchParams.get('since');

  let events: BoardEventRow[];
  if (cardId) {
    if (!isUuidParam(cardId)) return json({ error: 'cardId must be a UUID' }, 400);
    const refused = await refuseUnreadableCard(db, cardId, gate.access);
    if (refused) return refused;
    events = await loadEventsFor(db, { cardId });
  } else if (goalId) {
    if (!isUuidParam(goalId)) return json({ error: 'goalId must be a UUID' }, 400);
    // A goal's trail is readable from the board that serves it. Holding one
    // board reaches exactly that board's goal and no other.
    if (!(await canReachGoal(db, gate.access, goalId))) {
      return json({ error: 'Goal not found' }, 404);
    }
    events = await loadEventsFor(db, { goalId });
  } else if (since) {
    // The firehose read spans every board and every goal, so it is the whole
    // tool's alone.
    if (!canManageBoards(gate.access)) return json({ error: 'Forbidden' }, 403);
    const parsed = Date.parse(since);
    if (Number.isNaN(parsed)) return json({ error: 'since must be an ISO timestamp' }, 400);
    const floor = Date.now() - MAX_SINCE_DAYS * 86_400_000;
    events = await loadEventsSince(db, new Date(Math.max(parsed, floor)).toISOString());
  } else {
    return json({ error: 'Pass cardId, goalId, or since' }, 400);
  }

  // Opening the thing a notification points at is reading it, so the bell
  // clears without anyone having to visit the inbox as well.
  const viewer = normalizeEmail(gate.user.email);
  if (viewer) {
    if (cardId) await markSourceRead(db, viewer, 'board_card', cardId);
    else if (goalId) await markSourceRead(db, viewer, 'goal', goalId);
  }

  let slugs: string[] = [];
  if (cardId) {
    const card = await loadCard(db, cardId);
    if (card) {
      const { data: board } = await db
        .from('boards')
        .select('slug')
        .eq('id', card.board_id)
        .maybeSingle();
      if (board) slugs = [board.slug];
    }
  } else if (goalId) {
    slugs = (await boardsForGoal(db, goalId)).map((board) => board.slug);
  }
  // A card's thread can call on Pyre Agent: its name leads the composer's
  // suggestions for the people who may start it.
  const agent = cardId ? await agentMentionSettings() : null;
  const offerAgent = Boolean(agent?.enabled && canMentionAgent(gate.access));
  const candidates = cardId || goalId ? mentionPeople((await listStaff()) ?? [], slugs) : [];
  // What the agent's replies proposed and filed, drawn under them for whoever acts on it.
  const agentWork =
    cardId && agent?.enabled && viewer
      ? await cardAgentWork(db, cardId, { email: viewer, access: gate.access })
      : null;
  return json({
    events,
    // Names for the actors, and for whoever the comments @-mention.
    people: await getPeopleNames([
      ...events.map((event) => event.actor),
      ...events.flatMap((event) => mentionedAddresses(event.note ?? '')),
    ]),
    mentionPeople:
      offerAgent && agent
        ? [{ email: agent.handle, name: PYRE_AGENT_NAME, isAdmin: false }, ...candidates]
        : candidates,
    ...(cardId ? { attachments: (await loadCommentAttachments(db, cardId)).map(summaryOf) } : {}),
    ...(cardId && agent?.enabled
      ? {
          pyreAgent: {
            handle: offerAgent ? agent.handle : null,
            working: await cardAgentWorking(db, cardId),
            ...(agentWork ? { work: agentWork } : {}),
          },
        }
      : {}),
  });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  // Which subject you may comment on is decided below — a card by the board
  // it sits on, a goal by the boards that serve it.
  const ready = await beginMutation(cookies, request, BOARDS_HREF);
  if (ready instanceof Response) return ready;
  const { db, email, body, gate } = ready;

  const cardId = typeof body.cardId === 'string' ? body.cardId : null;
  const goalId = typeof body.goalId === 'string' ? body.goalId : null;
  if ((cardId === null) === (goalId === null)) {
    return json({ error: 'Pass exactly one of cardId or goalId' }, 400);
  }

  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (body.attachmentIds !== undefined && !Array.isArray(body.attachmentIds)) {
    return json({ error: 'attachmentIds must be a list of file ids' }, 400);
  }
  const attachmentIds = normalizeCommentFileIds(body.attachmentIds);
  if (attachmentIds.length > 0 && !cardId) {
    return json({ error: 'Only a card comment can carry files' }, 400);
  }
  if (!note && attachmentIds.length === 0) {
    return json({ error: 'A comment needs words or a file' }, 400);
  }
  if (note.length > BOARD_LIMITS.comment) {
    return json({ error: `note must be ${BOARD_LIMITS.comment} characters or fewer` }, 400);
  }

  if (cardId) {
    if (!isUuidParam(cardId)) return json({ error: 'cardId must be a UUID' }, 400);
    const refused = await refuseUnreadableCard(db, cardId, gate.access);
    if (refused) return refused;
  } else if (goalId) {
    if (!isUuidParam(goalId)) return json({ error: 'goalId must be a UUID' }, 400);
    if (!(await canReachGoal(db, gate.access, goalId))) {
      return json({ error: 'Goal not found' }, 404);
    }
    const { data } = await db.from('goals').select('id').eq('id', goalId).maybeSingle();
    if (!data) return json({ error: 'Goal not found' }, 404);
  }

  // Unlike every other write here, a comment is the payload rather than a
  // side effect: a card comment goes through addCardComment, which returns
  // its failure, and a goal comment is inserted directly for the same reason.
  if (cardId) {
    const added = await addCardComment(db, { cardId, note, actor: email, attachmentIds });
    if (!added.ok) return json({ error: added.error }, added.status ?? 500);
    // Naming Pyre Agent starts it as the writer. The comment is saved either
    // way; a start that failed is told to them, not turned into an error.
    const pyreAgent = await startCardMention(db, {
      event: added.event,
      askerEmail: email,
      access: gate.access,
    });
    return json(
      {
        event: added.event,
        attachments: added.attachments.map(summaryOf),
        ...(pyreAgent ? { pyreAgent } : {}),
      },
      201
    );
  }

  const { data, error } = await db
    .from('board_events')
    .insert({
      card_id: null,
      goal_id: goalId,
      action: 'comment',
      actor: email,
      detail: {},
      note,
    })
    .select('*')
    .single();
  if (error) return dbError(error);

  // Notify the owner and explicitly mentioned users who can read the goal.
  if (goalId) {
    const { data: goalRow } = await db.from('goals').select('*').eq('id', goalId).maybeSingle();
    const goal = (goalRow as GoalRow) ?? null;
    if (goal) {
      const boards = await boardsForGoal(db, goal.id);
      await notifyGoalComment(db, goal, boards[0] ?? null, note, email, boards);
    }
  }

  return json({ event: data as BoardEventRow }, 201);
};

/** 404 unless this access opens the board the card is on. */
async function refuseUnreadableCard(
  db: Db,
  cardId: string,
  access: { isAdmin: boolean; pages: string[] }
): Promise<Response | null> {
  const card = await loadCard(db, cardId);
  if (!card) return json({ error: 'Card not found' }, 404);
  const { data } = await db.from('boards').select('slug').eq('id', card.board_id).maybeSingle();
  const slug = (data as { slug: string } | null)?.slug;
  if (!slug || !canViewBoard(access, slug)) return json({ error: 'Card not found' }, 404);
  return null;
}
