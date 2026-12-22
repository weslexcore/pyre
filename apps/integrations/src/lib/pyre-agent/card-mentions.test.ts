import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth/access', () => ({ listStaff: async () => [], getAccess: async () => null }));

const { replyNote } = await import('./card-mentions');

describe('replyNote', () => {
  const none = { count: 0, who: 'Sam', href: '/admin/ask?c=s1' };

  it('posts the answer as it is when nothing is waiting', () => {
    expect(replyNote('  We ordered 200.  ', none)).toBe('We ordered 200.');
  });

  it('says what is waiting to be applied, and for whom', () => {
    expect(replyNote('Proposed moving it to Done.', { ...none, count: 1 })).toBe(
      'Proposed moving it to Done.\n\n_1 proposed change is waiting for Sam to apply in [Pyre Agent](/admin/ask?c=s1)._'
    );
    expect(replyNote('Two things.', { ...none, count: 2 })).toContain('2 proposed changes are');
  });

  it('never outgrows a comment, and keeps the waiting line when it cuts', () => {
    const note = replyNote('x'.repeat(6000), { ...none, count: 1 });
    expect(note.length).toBeLessThanOrEqual(4000);
    expect(note.endsWith('[Pyre Agent](/admin/ask?c=s1)._')).toBe(true);
    expect(note).toContain('…');
  });
});
