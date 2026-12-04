// Emoji reactions on shift notes and on the comments in their threads: a
// quick "seen it" / "on it" without writing a reply. Whoever can see a note
// may react to it and to any comment on it they can see (a private comment
// is the admins'); history events take no reactions. Each person adds a
// given emoji to a given note or comment once, and pressing it again takes
// it back. Client-bundle-safe: the island draws with it, the route
// (/api/admin/shift-note-reactions) re-checks with it.

import {
  canSeeNote,
  canSeeReply,
  type NoteViewer,
  type ReplyLike,
  type VisibleNote,
} from './access';

/** The emoji the picker offers, in the order it shows them. */
export const REACTION_EMOJI = ['👍', '❤️', '😂', '🎉', '😮', '🙏', '✅', '👀', '🔥'] as const;

export type ReactionEmoji = (typeof REACTION_EMOJI)[number];

export function isReactionEmoji(value: unknown): value is ReactionEmoji {
  return typeof value === 'string' && (REACTION_EMOJI as readonly string[]).includes(value);
}

/** A reaction as the database holds it. */
export interface ShiftNoteReactionRow {
  id: string;
  note_id: string;
  /** The comment reacted to; null for a reaction on the note itself. */
  reply_id: string | null;
  emoji: string;
  author_email: string;
  created_at: string;
}

/**
 * Whether `viewer` may react to the note, or to `reply` on it: they can see
 * both, and the reply (when there is one) is a comment rather than an event.
 */
export function canReact(note: VisibleNote, reply: ReplyLike | null, viewer: NoteViewer): boolean {
  if (!viewer.email || !canSeeNote(note, viewer)) return false;
  if (!reply) return true;
  if (reply.kind !== undefined && reply.kind !== 'comment') return false;
  return canSeeReply(reply, viewer);
}

/** One emoji's tally on a note or comment, for drawing its chip. */
export interface ReactionGroup {
  emoji: string;
  /** Who reacted, in the order they did. */
  authors: string[];
  /** Whether the viewer is one of them (the chip shows pressed). */
  mine: boolean;
}

/**
 * The reactions on one target (a note's own when `replyId` is null), grouped
 * by emoji in the order each emoji first appeared.
 */
export function groupReactions(
  reactions: readonly Pick<ShiftNoteReactionRow, 'reply_id' | 'emoji' | 'author_email'>[],
  replyId: string | null,
  viewerEmail: string
): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>();
  for (const r of reactions) {
    if (r.reply_id !== replyId) continue;
    const group = groups.get(r.emoji) ?? { emoji: r.emoji, authors: [], mine: false };
    group.authors.push(r.author_email);
    if (viewerEmail && r.author_email === viewerEmail) group.mine = true;
    groups.set(r.emoji, group);
  }
  return [...groups.values()];
}

/**
 * The reactions list after the viewer presses `emoji` on a target: theirs
 * comes off if it was there, else goes on. For the island's optimistic draw;
 * the route does the same against the table.
 */
export function toggleReaction(
  reactions: readonly ShiftNoteReactionRow[],
  target: { noteId: string; replyId: string | null },
  emoji: string,
  viewerEmail: string,
  makeId: () => string,
  now: string
): ShiftNoteReactionRow[] {
  const mine = (r: ShiftNoteReactionRow) =>
    r.note_id === target.noteId &&
    r.reply_id === target.replyId &&
    r.emoji === emoji &&
    r.author_email === viewerEmail;
  if (reactions.some(mine)) return reactions.filter((r) => !mine(r));
  return [
    ...reactions,
    {
      id: makeId(),
      note_id: target.noteId,
      reply_id: target.replyId,
      emoji,
      author_email: viewerEmail,
      created_at: now,
    },
  ];
}
