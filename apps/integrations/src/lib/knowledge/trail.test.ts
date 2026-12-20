import { describe, expect, it } from 'vitest';
import {
  describeToolCall,
  plainToolCall,
  serializeToolOutput,
  summarizeToolResult,
  summarizeTrail,
  TRAIL_OUTPUT_MAX_LENGTH,
  type TrailStep,
  trailFromJson,
  trailWithCalls,
  trailWithResult,
  trailWithThought,
} from './trail';

const search: TrailStep = {
  kind: 'tool',
  callId: 'a',
  tool: 'search_knowledge_base',
  input: { query: 'shock' },
  status: 'running',
};

describe('trail building', () => {
  it('appends tool calls once and records their results', () => {
    let trail = trailWithCalls(
      [],
      [{ callId: 'a', tool: 'search_knowledge_base', input: { query: 'shock' } }]
    );
    expect(trail).toEqual([search]);
    trail = trailWithCalls(trail, [{ callId: 'a', tool: 'search_knowledge_base', input: {} }]);
    expect(trail).toHaveLength(1);
    trail = trailWithResult(trail, { callId: 'a', status: 'completed', output: '{"count":3}' });
    expect(trail[0]).toMatchObject({ status: 'completed', output: '{"count":3}' });
    expect(trailWithResult(trail, { callId: 'nope', status: 'failed' })).toEqual(trail);
  });

  it('keeps narration but not blank lines', () => {
    expect(trailWithThought([], '  ')).toEqual([]);
    expect(trailWithThought([], ' Let me look. ')).toEqual([
      { kind: 'thought', text: 'Let me look.' },
    ]);
  });

  it('reads a stored trail and drops malformed steps', () => {
    expect(
      trailFromJson([
        { kind: 'thought', text: 'hmm' },
        { kind: 'tool', callId: 'a', tool: 'read_sop', input: {}, status: 'completed' },
        { kind: 'tool', tool: 'read_sop' },
        'junk',
      ])
    ).toHaveLength(2);
    expect(trailFromJson(null)).toEqual([]);
  });
});

describe('helpers', () => {
  const tasks = [{ title: 'Vendor prices' }, { title: 'Harvia E2 error' }];
  const step = (output: unknown): TrailStep => ({
    kind: 'tool',
    callId: 'h',
    tool: 'delegate',
    input: { tasks },
    status: 'completed',
    output: JSON.stringify(output),
  });

  it('says what each was asked to do, and whether any did not finish', () => {
    expect(plainToolCall({ tool: 'delegate', input: { tasks } })).toBe(
      'Got help with Vendor prices, Harvia E2 error'
    );
    const summary = (output: unknown) => summarizeToolResult(step(output) as never);
    expect(summary({ reports: [{ report: 'a' }, { report: 'b' }] })).toBe('2 helpers');
    expect(summary({ reports: [{ report: 'a' }, { error: 'b' }] })).toBe(
      '2 helpers, 1 did not finish'
    );
  });
});

describe('describing steps', () => {
  it('names the tool and its key argument', () => {
    expect(describeToolCall({ tool: 'search_knowledge_base', input: { query: 'shock' } })).toBe(
      'Searched "shock"'
    );
    expect(
      describeToolCall({ tool: 'read_sop', input: { slug: 'closing', section: 'fire' } })
    ).toBe('Read closing#fire');
    expect(describeToolCall({ tool: 'list_sops', input: {} })).toBe('Browsed the library');
  });

  it('puts a call in plain words, with no tool name or JSON', () => {
    expect(plainToolCall({ tool: 'get_shifts', input: { from: '2026-12-01' } })).toBe(
      'Read the schedule'
    );
    expect(plainToolCall({ tool: 'open_page', input: { url: '/admin/schedule?view=week' } })).toBe(
      'Opened a page'
    );
    expect(plainToolCall({ tool: 'suggest_sop_edit', input: {} })).toBe('Suggest sop edit');
    expect(plainToolCall({ tool: 'search_knowledge_base', input: { query: 'shock' } })).toBe(
      'Searched "shock"'
    );
  });

  it('names a web search by its query and a web page by its site', () => {
    expect(describeToolCall({ tool: 'search_web', input: { query: 'cilindro E2' } })).toBe(
      'Searched the web "cilindro E2"'
    );
    expect(
      describeToolCall({
        tool: 'read_web_page',
        input: { url: 'https://www.harvia.com/manuals/cilindro.pdf?v=2' },
      })
    ).toBe('Read a web page harvia.com/manuals/cilindro.pdf');
    expect(describeToolCall({ tool: 'read_web_page', input: { url: 'not a link' } })).toBe(
      'Read a web page not a link'
    );
  });

  it('summarises results per tool', () => {
    const done = (tool: string, output: unknown): TrailStep => ({
      kind: 'tool',
      callId: 'x',
      tool,
      input: {},
      status: 'completed',
      output: serializeToolOutput(output),
    });
    expect(summarizeToolResult(done('search_knowledge_base', { count: 4 }) as never)).toBe(
      '4 hits'
    );
    expect(summarizeToolResult(done('search_knowledge_base', { count: 1 }) as never)).toBe('1 hit');
    expect(summarizeToolResult(done('search_web', { count: 6 }) as never)).toBe('6 results');
    expect(
      summarizeToolResult(done('open_page', { open: { title: 'Staff Schedule' } }) as never)
    ).toBe('Staff Schedule');
    expect(
      summarizeToolResult(done('read_web_page', { kind: 'page', title: 'Cilindro' }) as never)
    ).toBe('Cilindro');
    expect(
      summarizeToolResult(
        done('read_web_page', { kind: 'pdf', pages: '1-8', totalPages: 24 }) as never
      )
    ).toBe('PDF, pages 1-8 of 24');
    expect(
      summarizeToolResult(done('read_web_page', { error: 'That link cannot be opened' }) as never)
    ).toBe('That link cannot be opened');
    expect(
      summarizeToolResult(
        done('read_sop', { title: 'Closing', section: { heading: 'Fire side' } }) as never
      )
    ).toBe('Closing › Fire side');
    expect(summarizeToolResult(done('read_sop', { found: false, error: 'No SOP' }) as never)).toBe(
      'No SOP'
    );
    expect(summarizeToolResult(done('get_shift_notes', { notes: [1, 2] }) as never)).toBe(
      '2 entries'
    );
    expect(summarizeToolResult({ ...search, status: 'failed', error: 'boom' })).toBe(
      'failed: boom'
    );
    expect(summarizeToolResult(search)).toBe('running');
  });

  it('caps long outputs', () => {
    const out = serializeToolOutput('x'.repeat(TRAIL_OUTPUT_MAX_LENGTH + 10));
    expect(out.startsWith('x'.repeat(TRAIL_OUTPUT_MAX_LENGTH))).toBe(true);
    expect(out).toContain('10 more characters');
  });

  it('summarises a trail by what it did', () => {
    expect(summarizeTrail([search])).toBe('Worked through 1 step');
    expect(
      summarizeTrail([
        { kind: 'thought', text: 'x' },
        search,
        { ...search, callId: 'b' },
        { kind: 'tool', callId: 'c', tool: 'read_sop', input: {}, status: 'completed' },
      ])
    ).toBe('Worked through 4 steps');
  });
});
