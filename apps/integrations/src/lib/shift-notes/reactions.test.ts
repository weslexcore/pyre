import { describe, expect, it } from 'vitest';
import {
  canReact,
  groupReactions,
  isReactionEmoji,
  type ShiftNoteReactionRow,
  toggleReaction,
} from './reactions';

const shared = { author_email: 'a@x.com', admin_only: false };
const adminOnly = { author_email: 'a@x.com', admin_only: true };
const staff = { email: 'b@x.com', isAdmin: false };
const admin = { email: 'boss@x.com', isAdmin: true };

describe('canReact', () => {
  it('lets anyone who can see a shared note react to it and its comments', () => {
    expect(canReact(shared, null, staff)).toBe(true);
    expect(
      canReact(
        shared,
        { author_email: 'c@x.com', is_private: false, kind: 'comment' as const },
        staff
      )
    ).toBe(true);
  });

  it('keeps admin-only notes and private comments to who can read them', () => {
    expect(canReact(adminOnly, null, staff)).toBe(false);
    expect(canReact(adminOnly, null, admin)).toBe(true);
    expect(canReact(adminOnly, null, { email: 'a@x.com', isAdmin: false })).toBe(true);
    const secret = { author_email: 'boss@x.com', is_private: true, kind: 'comment' as const };
    expect(canReact(shared, secret, staff)).toBe(false);
    expect(canReact(shared, secret, admin)).toBe(true);
  });

  it('takes no reactions on history events, or from a session without an email', () => {
    expect(
      canReact(shared, { author_email: null, is_private: false, kind: 'status' as const }, admin)
    ).toBe(false);
    expect(canReact(shared, null, { email: '', isAdmin: true })).toBe(false);
  });
});

describe('isReactionEmoji', () => {
  it('only takes the palette', () => {
    expect(isReactionEmoji('👍')).toBe(true);
    expect(isReactionEmoji('💩')).toBe(false);
    expect(isReactionEmoji(1)).toBe(false);
  });
});

const row = (
  id: string,
  emoji: string,
  author: string,
  replyId: string | null = null
): ShiftNoteReactionRow => ({
  id,
  note_id: 'n',
  reply_id: replyId,
  emoji,
  author_email: author,
  created_at: '2026-12-04T00:00:00Z',
});

describe('groupReactions', () => {
  it('tallies one target by emoji, in first-seen order, marking the viewer', () => {
    const rows = [
      row('1', '👍', 'a@x.com'),
      row('2', '✅', 'b@x.com'),
      row('3', '👍', 'b@x.com'),
      row('4', '👍', 'c@x.com', 'r1'),
    ];
    expect(groupReactions(rows, null, 'b@x.com')).toEqual([
      { emoji: '👍', authors: ['a@x.com', 'b@x.com'], mine: true },
      { emoji: '✅', authors: ['b@x.com'], mine: true },
    ]);
    expect(groupReactions(rows, 'r1', 'b@x.com')).toEqual([
      { emoji: '👍', authors: ['c@x.com'], mine: false },
    ]);
  });
});

describe('toggleReaction', () => {
  it('adds the viewer’s reaction, then takes it back', () => {
    const target = { noteId: 'n', replyId: null };
    const added = toggleReaction([], target, '🎉', 'b@x.com', () => 'tmp', 'now');
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ emoji: '🎉', author_email: 'b@x.com', reply_id: null });
    expect(toggleReaction(added, target, '🎉', 'b@x.com', () => 'x', 'now')).toEqual([]);
  });

  it('leaves other people’s reactions alone', () => {
    const rows = [row('1', '👍', 'a@x.com')];
    const next = toggleReaction(
      rows,
      { noteId: 'n', replyId: null },
      '👍',
      'b@x.com',
      () => 't',
      'now'
    );
    expect(next).toHaveLength(2);
  });
});
