import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TrailStep } from '@/lib/knowledge/trail';
import { AskTrail } from './AskTrail';

const steps: TrailStep[] = [
  { kind: 'thought', text: 'Let me check the roster.' },
  {
    kind: 'tool',
    callId: 'a',
    tool: 'get_shifts',
    input: { from: '2026-12-01' },
    status: 'running',
  },
];

const render = (props: Partial<Parameters<typeof AskTrail>[0]>) =>
  renderToStaticMarkup(
    <AskTrail steps={steps} live={false} open={false} onToggle={() => {}} {...props} />
  );

describe('AskTrail', () => {
  it('shows one line while working: the activity, not the steps', () => {
    const html = render({ live: true });
    expect(html).toContain('Reading the schedule…');
    expect(html).toContain('pyre-agent-thinking');
    expect(html).not.toContain('Let me check the roster.');
    expect(html).toContain('aria-expanded="false"');
  });

  it('has nothing to open before the first step', () => {
    const html = render({ steps: [], live: true });
    expect(html).toContain('Thinking…');
    expect(html).toContain('disabled');
    expect(html).not.toContain('aria-expanded');
  });

  it('says when the answer is being written', () => {
    expect(render({ steps: [], live: true, writing: true })).toContain('Writing…');
  });

  it('lists the steps in plain words once opened, with raw detail still a click away', () => {
    const html = render({ open: true });
    expect(html).toContain('Worked through 2 steps');
    expect(html).toContain('Let me check the roster.');
    expect(html).toContain('Read the schedule');
    expect(html).not.toContain('2026-12-01');
    expect(html).not.toContain('pyre-agent-thinking');
  });

  it('is absent when a finished answer took no steps', () => {
    expect(render({ steps: [] })).toBe('');
  });
});
