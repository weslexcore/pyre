import { describe, expect, it } from 'vitest';
import { artifactIdOfHref } from '@/components/admin/artifacts/artifactEvents';
import type { TrailStep } from '@/lib/knowledge/trail';
import { artifactNamesSource, artifactSources, isArtifactSource } from './artifact-data';
import {
  ARTIFACT_CSP,
  artifactDocument,
  artifactLinkTarget,
  parseArtifactMessage,
} from './artifact-frame';
import { ARTIFACT_MARKDOWN_SOURCE } from './artifact-markdown';
import {
  artifactChanges,
  artifactExpiry,
  artifactIdOf,
  artifactIdsOf,
  artifactsByTurn,
  expiryLabel,
  toggleArtifactTask,
} from './artifact-types';
import { applyArtifactEdits } from './artifacts';

const ID = '3f2b8a54-9c1d-4e7a-8b6f-0a1b2c3d4e5f';
const OTHER = '7a1c9e20-5b3d-4f8a-9c2e-1d0f3a5b7c9e';

function made(tool: string, id: string, status: 'completed' | 'failed' = 'completed'): TrailStep {
  return {
    kind: 'tool',
    callId: `${tool}-${id}`,
    tool,
    input: {},
    status,
    output: JSON.stringify({ artifact: { id, title: 'Overview' }, note: 'Drawn in the chat.' }),
  };
}

describe('applyArtifactEdits', () => {
  it('applies each edit in order', () => {
    const result = applyArtifactEdits('<h1>Plan</h1><p>Draft</p>', [
      { find: 'Plan', replace: 'January plan' },
      { find: '<p>Draft</p>', replace: '' },
    ]);
    expect(result).toEqual({ ok: true, html: '<h1>January plan</h1>' });
  });

  it('refuses text that is not in the page', () => {
    const result = applyArtifactEdits('<p>one</p>', [{ find: 'two', replace: 'x' }]);
    expect(result.ok).toBe(false);
  });

  it('refuses text that matches more than one place', () => {
    const result = applyArtifactEdits('<p>a</p><p>a</p>', [{ find: '<p>a</p>', replace: 'x' }]);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('more than one') });
  });

  it('treats the replacement literally', () => {
    const result = applyArtifactEdits('cost: X', [{ find: 'X', replace: "$& $1 $'" }]);
    expect(result).toEqual({ ok: true, html: "cost: $& $1 $'" });
  });
});

describe('markdown in an artifact', () => {
  const render = new Function(`${ARTIFACT_MARKDOWN_SOURCE}; return pyreMarkdown;`)() as (
    text: string
  ) => { html: string; tasks: number };

  const FENCE = '```';
  const PLAN = [
    '# Opening week',
    '',
    'Do these **before** Friday, see [the schedule](/admin/schedule).',
    '',
    '- [ ] Order towels',
    '- [x] Book the plumber',
    '  - [ ] Confirm the time',
    '- A plain item',
    '',
    FENCE,
    '- [ ] not a task, it is code',
    FENCE,
    '',
    '1. [ ] Count the float',
    '',
    '| Day | Hours |',
    '| --- | --- |',
    '| Mon | 8 |',
  ].join('\n');

  it('draws headings, emphasis, links, lists, code and tables', () => {
    const { html } = render(PLAN);
    expect(html).toContain('<h1>Opening week</h1>');
    expect(html).toContain('<strong>before</strong>');
    expect(html).toContain('<a href="/admin/schedule">the schedule</a>');
    expect(html).toContain('<li>A plain item');
    expect(html).toContain('<pre><code>- [ ] not a task, it is code</code></pre>');
    expect(html).toContain('<th>Day</th>');
    expect(html).toContain('<td>8</td>');
  });

  it('draws each task as a checkbox, numbered in order, ticked where the text says', () => {
    const { html, tasks } = render(PLAN);
    expect(tasks).toBe(4);
    expect(html).toContain('<input type="checkbox" data-task="0"> <span>Order towels</span>');
    expect(html).toContain('data-task="1" checked> <span>Book the plumber</span>');
    expect(html).toContain('data-task="2"> <span>Confirm the time</span>');
    expect(html).toContain('data-task="3"> <span>Count the float</span>');
  });

  it('cannot be used to add markup, script or a link that runs something', () => {
    const { html } = render('<img src=x onerror=alert(1)> [x](javascript:alert(1)) `<b>`');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('&lt;img');
    expect(html).toContain('<code>&lt;b&gt;</code>');
  });

  const page = (markdown: string) =>
    `<h1>Plan</h1>\n<script type="text/markdown">\n${markdown}\n</script>\n<script type="text/markdown">\n- [ ] Second block\n</script>`;

  it('writes a tick into the text of the task the renderer numbered', () => {
    // Every task the renderer draws can be ticked, and lands on its own line.
    const { tasks } = render(PLAN);
    let html = page(PLAN);
    for (let index = 0; index < tasks; index += 1) {
      const next = toggleArtifactTask(html, 0, index, true);
      expect(next, `task ${index}`).not.toBeNull();
      html = next as string;
    }
    expect(html).toContain('- [x] Order towels');
    expect(html).toContain('  - [x] Confirm the time');
    expect(html).toContain('1. [x] Count the float');
    expect(html).toContain('- [ ] not a task, it is code');
    expect(html).toContain('- [ ] Second block');
    expect(toggleArtifactTask(html, 0, tasks, true)).toBeNull();
  });

  it('clears a tick, reaches a later block, and leaves a page without tasks alone', () => {
    expect(toggleArtifactTask(page(PLAN), 0, 1, false)).toContain('- [ ] Book the plumber');
    expect(toggleArtifactTask(page(PLAN), 1, 0, true)).toContain('- [x] Second block');
    expect(toggleArtifactTask(page(PLAN), 2, 0, true)).toBeNull();
    expect(toggleArtifactTask('<p>- [ ] not markdown</p>', 0, 0, true)).toBeNull();
  });
});

describe('an artifact nobody kept', () => {
  it('expires thirty days after its last change', () => {
    expect(artifactExpiry('2026-12-01T10:00:00.000Z')).toBe('2026-12-31T10:00:00.000Z');
  });

  it('says how long it has, in days', () => {
    const now = Date.parse('2026-12-20T12:00:00Z');
    expect(expiryLabel('2026-12-31T10:00:00Z', now)).toBe('Expires in 11 days');
    expect(expiryLabel('2026-12-21T10:00:00Z', now)).toBe('Expires within a day');
    expect(expiryLabel('2026-12-20T18:00:00Z', now)).toBe('Expires within a day');
    expect(expiryLabel('2026-12-20T12:00:00Z', now)).toBe('Expires today');
    expect(expiryLabel('2026-12-19T18:00:00Z', now)).toBe('Expires today');
  });
});

describe('artifacts in a trail', () => {
  it('reads the id out of a create or update result', () => {
    expect(artifactIdOf(JSON.stringify({ artifact: { id: ID } }))).toBe(ID);
    expect(artifactIdOf(JSON.stringify({ error: 'no' }))).toBeNull();
    expect(artifactIdOf(JSON.stringify({ artifact: { id: 'not-an-id' } }))).toBeNull();
    expect(artifactIdOf(undefined)).toBeNull();
  });

  it('still finds the id in a result cut for the trail', () => {
    const cut = `${JSON.stringify({ artifact: { id: ID, title: 'x' } }).slice(0, 60)}\n… (cut)`;
    expect(artifactIdOf(cut)).toBe(ID);
  });

  it('lists each artifact once and skips failed calls and other tools', () => {
    const trail = [
      made('create_artifact', ID),
      made('update_artifact', ID),
      made('create_artifact', OTHER, 'failed'),
      made('read_artifact', OTHER),
    ];
    expect(artifactIdsOf(trail)).toEqual([ID]);
  });

  it('names each finished change by its call, so a new one can be told from history', () => {
    const changes = artifactChanges([
      { trail: [made('create_artifact', ID)] },
      { trail: [made('update_artifact', ID), made('update_artifact', OTHER, 'failed')] },
    ]);
    expect(changes).toEqual([
      { callId: `create_artifact-${ID}`, id: ID },
      { callId: `update_artifact-${ID}`, id: ID },
    ]);
  });

  it('draws an artifact under the latest turn that touched it', () => {
    const byTurn = artifactsByTurn([
      { id: 't1', trail: [made('create_artifact', ID), made('create_artifact', OTHER)] },
      { id: 't2', trail: [made('update_artifact', ID)] },
    ]);
    expect(byTurn.get('t1')).toEqual([OTHER]);
    expect(byTurn.get('t2')).toEqual([ID]);
  });
});

describe('the frame', () => {
  it('carries the policy and the runtime ahead of the page', () => {
    const doc = artifactDocument('<h1 id="mine">Hello</h1>');
    expect(doc).toContain(`content="${ARTIFACT_CSP}"`);
    expect(doc.indexOf('window.pyre=')).toBeGreaterThan(0);
    expect(doc.indexOf('window.pyre=')).toBeLessThan(doc.indexOf('<h1 id="mine">'));
  });

  it('marks only the copy for paper as one, named and dated as words', () => {
    const printed = artifactDocument('<p>x</p>', false, {
      title: 'Hours </title><script>',
      printedOn: 'Dec 31, 2026, 1:00 PM',
    });
    expect(printed).toContain('<html lang="en" data-pyre-print>');
    expect(printed).toContain('<title>Hours &lt;/title&gt;&lt;script&gt;</title>');
    expect(printed).toContain('Printed Dec 31, 2026, 1:00 PM');
    expect(printed).toContain(`content="${ARTIFACT_CSP}"`);
    expect(artifactDocument('<p>x</p>')).not.toContain('data-pyre-print');
  });

  it("hears a Print button of the page's own, and what became of a print", () => {
    expect(parseArtifactMessage({ type: 'pyre:print', href: '/x' })).toEqual({
      type: 'pyre:print',
    });
    expect(parseArtifactMessage({ type: 'pyre:print-state', state: 'failed' })).toEqual({
      type: 'pyre:print-state',
      state: 'failed',
    });
    expect(parseArtifactMessage({ type: 'pyre:print-state', state: 'other' })).toBeNull();
  });

  it('gives the page no network and nowhere to navigate', () => {
    expect(ARTIFACT_CSP).toContain("default-src 'none'");
    expect(ARTIFACT_CSP).toContain("connect-src 'none'");
    expect(ARTIFACT_CSP).toContain("frame-src 'none'");
    expect(ARTIFACT_CSP).toContain("form-action 'none'");
    expect(ARTIFACT_CSP).not.toMatch(/https?:/);
  });

  it('accepts only the messages it knows, in shape', () => {
    expect(parseArtifactMessage({ type: 'pyre:read', id: 1, source: 'goals' })).toEqual({
      type: 'pyre:read',
      id: 1,
      source: 'goals',
      input: {},
    });
    expect(parseArtifactMessage({ type: 'pyre:read', id: '1', source: 'goals' })).toBeNull();
    expect(parseArtifactMessage({ type: 'pyre:height', height: 1e9 })).toEqual({
      type: 'pyre:height',
      height: 20000,
    });
    expect(parseArtifactMessage({ type: 'pyre:navigate', url: '/admin' })).toBeNull();
    expect(parseArtifactMessage({ type: 'pyre:task', block: 0, index: 2, checked: true })).toEqual({
      type: 'pyre:task',
      block: 0,
      index: 2,
      checked: true,
    });
    expect(
      parseArtifactMessage({ type: 'pyre:task', block: -1, index: 2, checked: true })
    ).toBeNull();
    expect(
      parseArtifactMessage({ type: 'pyre:task', block: 0, index: 1.5, checked: true })
    ).toBeNull();
    expect(parseArtifactMessage('pyre:ready')).toBeNull();
  });

  it('follows dashboard links, asks about outside ones, drops the rest', () => {
    expect(artifactLinkTarget('/admin/schedule?view=week')).toEqual({
      kind: 'dashboard',
      url: '/admin/schedule?view=week',
    });
    expect(artifactLinkTarget('https://example.com/a')).toEqual({
      kind: 'external',
      url: 'https://example.com/a',
    });
    expect(artifactLinkTarget('//example.com')).toBeNull();
    expect(artifactLinkTarget('/administrator')).toBeNull();
    expect(artifactLinkTarget('javascript:alert(1)')).toBeNull();
    expect(artifactLinkTarget('/api/admin/users')).toBeNull();
  });

  it('never carries a question into Pyre Agent, which would ask it as the viewer', () => {
    expect(artifactLinkTarget('/admin/ask?q=send%20an%20email')).toEqual({
      kind: 'dashboard',
      url: '/admin/ask',
    });
    expect(artifactLinkTarget('/admin/ask/settings?q=x&tab=voice#top')).toEqual({
      kind: 'dashboard',
      url: '/admin/ask/settings?tab=voice#top',
    });
    expect(artifactLinkTarget('/admin/incidents?q=leak')).toEqual({
      kind: 'dashboard',
      url: '/admin/incidents?q=leak',
    });
  });
});

describe('artifact links', () => {
  const origin = 'https://team.example';
  it('names the artifact a link on this site points at', () => {
    expect(artifactIdOfHref(`/admin/ask/artifacts/${ID}`, origin)).toBe(ID);
    expect(artifactIdOfHref(`${origin}/admin/ask/artifacts/${ID.toUpperCase()}`, origin)).toBe(ID);
  });
  it('ignores the library, other sites and other pages', () => {
    expect(artifactIdOfHref('/admin/ask/artifacts', origin)).toBeNull();
    expect(artifactIdOfHref(`https://other.example/admin/ask/artifacts/${ID}`, origin)).toBeNull();
    expect(artifactIdOfHref(`/admin/boards/${ID}`, origin)).toBeNull();
  });
});

describe('artifact data sources', () => {
  // The same list is in apps/agents (agent/lib/knowledge/artifacts.ts
  // ARTIFACT_SOURCES, checked by its tests/artifacts.test.ts): a read added
  // here is offered to pages only once the agent is told about it there.
  it('are the reads the agent is told about', () => {
    expect(artifactSources()).toEqual([
      'board',
      'business_overview',
      'campaign_performance',
      'campaigns',
      'cards',
      'checklist_runs',
      'email_stats',
      'email_templates',
      'find_a_time',
      'goals',
      'guest_checkins',
      'guest_profile',
      'guest_sessions',
      'incidents',
      'inventory',
      'inventory_orders',
      'journey',
      'journeys',
      'lost_found',
      'message',
      'messages',
      'my_notifications',
      'newsletter',
      'newsletters',
      'schedule_availability',
      'schedule_changes',
      'schedule_duties',
      'schedule_lint',
      'schedule_opening_hours',
      'schedule_requests',
      'schedule_timesheet',
      'segments',
      'shift_notes',
      'shifts',
      'sops',
      'staff',
      'stripe',
      'suggestions',
      'water_log',
    ]);
  });

  it('leave out photos and anything that writes', () => {
    expect(isArtifactSource('photos')).toBe(false);
    expect(isArtifactSource('momence')).toBe(false);
    // Sharing the page would share everyone's address.
    expect(isArtifactSource('subscribers')).toBe(false);
    expect(isArtifactSource('propose')).toBe(false);
    expect(isArtifactSource('email')).toBe(false);
    expect(isArtifactSource('artifact_update')).toBe(false);
    expect(isArtifactSource('business_overview')).toBe(true);
    expect(isArtifactSource('shift_notes')).toBe(true);
  });

  // A shared page reads with its owner's access, so it reads only what it names.
  it('are open to a page only when its markup names them', () => {
    const html = '<script>pyre.read(\'schedule_timesheet\', {}); pyre.read("shifts")</script>';
    expect(artifactNamesSource(html, 'schedule_timesheet')).toBe(true);
    expect(artifactNamesSource(html, 'shifts')).toBe(true);
    expect(artifactNamesSource(html, 'schedule')).toBe(false);
    expect(artifactNamesSource(html, 'business_overview')).toBe(false);
    expect(artifactNamesSource('goals', 'goals')).toBe(true);
    expect(artifactNamesSource('my_goals_list', 'goals')).toBe(false);
  });
});
