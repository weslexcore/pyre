import { describe, expect, it } from 'vitest';
import type { PersonEventDto } from './api-types';
import { describeEvent } from './person-events';

const event = (kind: PersonEventDto['kind'], detail = {}, actor: string | null = null) =>
  describeEvent({ id: 1, at: '2026-12-01T00:00:00Z', kind, detail, actor });

describe('describeEvent', () => {
  it('says what changed and who did it', () => {
    const change = {
      first_name: { from: 'Jon', to: 'John' },
      phone: { from: '+17575550100', to: null },
    };
    expect(event('edited', change, 'w@pyre.test')).toMatchObject({
      label: 'Details changed by w@pyre.test',
      notes: ['First name: Jon → John', 'Phone: (757) 555-0100 → none'],
    });
    expect(event('edited', change).label).toBe('Details changed in Momence');
  });

  it('says how someone opted out', () => {
    expect(event('opted_out', { reason: 'manual', via: 'staff:w@pyre.test' }).label).toBe(
      'Unsubscribed by w@pyre.test'
    );
    expect(event('opted_out', { reason: 'bounce', via: 'resend-webhook' }).label).toBe(
      'Their address bounced'
    );
  });

  it('lists the tags that came and went', () => {
    expect(event('tags', { added: ['bft'], removed: [] }).notes).toEqual(['Added: bft']);
  });
});
