import { describe, expect, it } from 'vitest';
import { ARTIFACT_FILTERS, matchesArtifact } from './artifactFilters';

const artifact = (extra: object = {}) => ({
  title: 'Revenue by week',
  kind: 'dashboard' as const,
  role: 'owner' as const,
  saved: true,
  archived: false,
  ownerName: 'Sam Staff',
  ...extra,
});
const shownBy = (a: ReturnType<typeof artifact>) =>
  ARTIFACT_FILTERS.map((f) => f.value).filter((value) => matchesArtifact(a, value, ''));

describe('matchesArtifact', () => {
  it('puts each under how it stands and what it is, once each', () => {
    expect(shownBy(artifact())).toEqual(['all', 'mine', 'dashboard']);
    expect(shownBy(artifact({ role: 'viewer' }))).toEqual(['all', 'shared', 'dashboard']);
    expect(shownBy(artifact({ saved: false }))).toEqual(['all', 'unsaved', 'dashboard']);
    expect(shownBy(artifact({ saved: false, archived: true }))).toEqual([
      'all',
      'archived',
      'dashboard',
    ]);
  });

  it('finds one by its name, what it is, or who shared it', () => {
    expect(matchesArtifact(artifact(), 'all', 'week dashboard')).toBe(true);
    expect(matchesArtifact(artifact({ role: 'viewer' }), 'all', 'sam')).toBe(true);
    // Not by the person's own name: everything of theirs would match.
    expect(matchesArtifact(artifact(), 'all', 'sam')).toBe(false);
  });
});
