import { describe, expect, it } from 'vitest';
import { BODY_MAX, parsePushInput, TITLE_MAX } from './push';

describe('parsePushInput', () => {
  it('takes a title, optional text and an optional link', () => {
    expect(
      parsePushInput({ title: '  3 items   low ', body: 'Towels, oil', url: '/admin/inventory' })
    ).toEqual({
      ok: true,
      push: { title: '3 items low', body: 'Towels, oil', url: '/admin/inventory' },
    });
    expect(parsePushInput({ title: 'Done' })).toEqual({
      ok: true,
      push: { title: 'Done', body: '', url: null },
    });
  });

  it('refuses a missing or overlong title and an overlong text', () => {
    expect(parsePushInput({}).ok).toBe(false);
    expect(parsePushInput({ title: 'x'.repeat(TITLE_MAX + 1) }).ok).toBe(false);
    expect(parsePushInput({ title: 'ok', body: 'x'.repeat(BODY_MAX + 1) }).ok).toBe(false);
  });
});
