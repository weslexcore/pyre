import { describe, expect, it } from 'vitest';
import {
  matchPrompts,
  normalizeCommand,
  rankPrompts,
  type SavedPrompt,
  slashQuery,
} from './saved-prompts';

const NOW = new Date('2026-12-18T12:00:00Z').getTime();
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

function prompt(
  command: string,
  useCount: number,
  lastUsedDaysAgo: number | null,
  createdDaysAgo = 30
) {
  return {
    id: command,
    command,
    prompt: `Run ${command}`,
    useCount,
    lastUsedAt: lastUsedDaysAgo === null ? null : daysAgo(lastUsedDaysAgo),
    createdAt: daysAgo(createdDaysAgo),
  } satisfies SavedPrompt;
}

describe('normalizeCommand', () => {
  it('drops the slash, lowercases, and hyphenates spaces', () => {
    expect(normalizeCommand('/Weekly Notes')).toBe('weekly-notes');
    expect(normalizeCommand('  water_log  ')).toBe('water-log');
  });

  it('refuses a name that is empty, too long, or has other characters', () => {
    expect(normalizeCommand('/')).toBeNull();
    expect(normalizeCommand('what?')).toBeNull();
    expect(normalizeCommand('x'.repeat(33))).toBeNull();
    expect(normalizeCommand('-lead')).toBeNull();
  });
});

describe('rankPrompts', () => {
  it('puts recent, frequent use first and the never-used last, newest first', () => {
    const ranked = rankPrompts(
      [
        prompt('old-favourite', 20, 365),
        prompt('this-week', 3, 1),
        prompt('unused-old', 0, null, 60),
        prompt('unused-new', 0, null, 1),
        prompt('once-today', 1, 0),
      ],
      NOW
    );
    expect(ranked.map((p) => p.command)).toEqual([
      'this-week',
      'once-today',
      'old-favourite',
      'unused-new',
      'unused-old',
    ]);
  });
});

describe('slashQuery', () => {
  it('reads a command being typed', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/Week')).toBe('week');
  });

  it('is not a command once it has a space, or does not start with a slash', () => {
    expect(slashQuery('/week notes')).toBeNull();
    expect(slashQuery('and/or')).toBeNull();
    expect(slashQuery('')).toBeNull();
  });
});

describe('matchPrompts', () => {
  const ranked = [prompt('notes-weekly', 5, 1), prompt('weekly', 1, 1), prompt('water', 0, null)];

  it('keeps the ranked order for a bare slash', () => {
    expect(matchPrompts(ranked, '')).toEqual(ranked);
  });

  it('puts names that start with the query ahead of names that contain it', () => {
    expect(matchPrompts(ranked, 'we').map((p) => p.command)).toEqual(['weekly', 'notes-weekly']);
    expect(matchPrompts(ranked, 'zz')).toEqual([]);
  });
});
