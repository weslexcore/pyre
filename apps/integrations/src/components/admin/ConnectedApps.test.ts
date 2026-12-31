import { describe, expect, it } from 'vitest';
import type { CallView } from '@/lib/connected-apps/activity';
import { outcomeOf } from './ConnectedApps';

const call = (over: object) => ({ outcome: 'ok', error: null, action: null, ...over }) as CallView;

describe('what the log says became of a call', () => {
  it.each([
    [{}, 'Read'],
    [{ outcome: 'started' }, 'Did not finish'],
    [{ outcome: 'failed', error: 'No such item' }, 'Refused: No such item'],
    [{ action: { status: 'pending', decidedAt: null } }, 'Suggested; waiting for Dana'],
    [{ action: { status: 'dismissed', decidedAt: null } }, 'Suggested; Dana dismissed it'],
    [{ action: { status: 'applied', decidedAt: null } }, 'Suggested; Dana applied it'],
  ])('%j is "%s"', (over, said) => expect(outcomeOf(call(over), 'Dana')).toBe(said));
});
