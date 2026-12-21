import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PinnedArtifact } from '@/lib/pyre-agent/artifact-pin-list';
import { PinnedArtifacts } from './PinnedArtifacts';

const mine: PinnedArtifact = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  title: 'Weekly business overview',
  kind: 'dashboard',
  ownerName: null,
  updatedAt: '2026-12-21T12:00:00Z',
};
const theirs: PinnedArtifact = {
  ...mine,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  title: 'Open tasks',
  kind: 'page',
  ownerName: 'Sam',
};

describe('PinnedArtifacts', () => {
  it('links each card to its artifact, in the pinned order, as links', () => {
    const html = renderToStaticMarkup(<PinnedArtifacts initial={[theirs, mine]} />);
    expect(html.indexOf('/admin/ask/artifacts/bbbbbbbb')).toBeLessThan(
      html.indexOf('/admin/ask/artifacts/aaaaaaaa')
    );
    expect(html).toContain('Weekly business overview');
    expect(html).toContain('by Sam');
    // The kind is an icon, named for screen readers, not a word on the card.
    expect(html).toContain('aria-label="Dashboard"');
    expect(html).not.toMatch(/>Dashboard</);
    expect(html).not.toContain('role="button"');
    expect(html).not.toContain('Unpin');
  });

  it('draws nothing when nothing is pinned, and no reorder label', () => {
    expect(renderToStaticMarkup(<PinnedArtifacts initial={[mine, theirs]} />)).not.toContain(
      'Press and hold'
    );
    expect(renderToStaticMarkup(<PinnedArtifacts initial={[]} />)).toBe('');
  });
});
