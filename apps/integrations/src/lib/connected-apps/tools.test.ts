// What a connected app is offered and what running a tool leaves behind: only
// what the person holds, never a way to apply anything, and no call that is
// not on the record.

import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DashboardAccess } from '@/lib/auth/access';
import { withFullLinks } from './links';
import { callTool } from './mcp';
import type { ConnectedAppRow } from './store';
import { CONNECTED_TOOLS, type ConnectedTool, type ToolContext, toolsFor } from './tools';

const access = (...pages: string[]): DashboardAccess => ({ isAdmin: false, pages, source: 'db' });
const names = (tools: readonly ConnectedTool[]) => tools.map((tool) => tool.name);

afterEach(() => vi.restoreAllMocks());

describe('what an app is offered', () => {
  it('follows the pages the person holds', () => {
    // Shift notes are everyone's, so search and the notes always are too.
    const everyone = names(toolsFor(access('/admin/ask')));
    expect(everyone).not.toContain('get_inventory');
    expect(everyone).not.toContain('read_sop');
    expect(everyone).not.toContain('find_cards');
    expect(names(toolsFor(access('/admin/ask', '/admin/inventory')))).toEqual(
      expect.arrayContaining(['get_inventory', 'propose_inventory_update'])
    );
    expect(names(toolsFor(access('/admin/ask', 'board:rentals')))).toContain('propose_card');
  });

  it('says of every change that it waits for the person', () => {
    const proposing = CONNECTED_TOOLS.filter((tool) => tool.proposes);
    expect(names(proposing).every((name) => name.startsWith('propose_'))).toBe(true);
    for (const tool of proposing) expect(tool.description).toContain('presses Apply');
    expect(names(CONNECTED_TOOLS).filter((name) => /apply|send|delete/.test(name))).toEqual([]);
  });
});

/** A connected_app_calls table that takes inserts and updates, or refuses them. */
function callLog(insertError: string | null = null) {
  const rows: Record<string, unknown>[] = [];
  const db = {
    from: () => ({
      insert: (row: Record<string, unknown>) => ({
        select: () => ({
          single: async () => {
            if (insertError) return { data: null, error: { message: insertError } };
            rows.push({ ...row, outcome: 'started' });
            return { data: { id: 'call-1' }, error: null };
          },
        }),
      }),
      update: (patch: Record<string, unknown>) => ({
        eq: async () => {
          Object.assign(rows[0], patch);
          return { error: null };
        },
      }),
    }),
  } as unknown as SupabaseClient;
  const context: ToolContext = {
    db,
    app: { id: 'app-1', name: 'Claude', owner_email: 'dana@example.com' } as ConnectedAppRow,
    access: access('/admin/ask'),
    origin: 'https://pyre.example',
  };
  return { rows, context };
}

const tool = (run: ConnectedTool['run']): ConnectedTool => ({ ...CONNECTED_TOOLS[0], run });

describe('running a tool', () => {
  it('is on the record before it starts, with who, what and how it went', async () => {
    const { rows, context } = callLog();
    await callTool(
      context,
      tool(async () => {
        expect(rows).toHaveLength(1);
        return { ok: true, body: {}, actionId: 'action-1' };
      }),
      { query: 'towels' }
    );
    expect(rows[0]).toMatchObject({
      connected_app_id: 'app-1',
      owner_email: 'dana@example.com',
      input: { query: 'towels' },
      outcome: 'ok',
      action_id: 'action-1',
    });
  });

  it('does not happen when it cannot be recorded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { context } = callLog('storage is down');
    const run = vi.fn();
    const result = await callTool(context, tool(run), {});
    expect(run).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
  });

  it('records a crash as failed, and keeps its details to ourselves', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rows, context } = callLog();
    const result = await callTool(
      context,
      tool(async () => {
        throw new Error('relation "secret" does not exist');
      }),
      {}
    );
    expect(rows[0]).toMatchObject({ outcome: 'failed' });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
});

describe('links for an app outside the dashboard', () => {
  it('are whole, and text that only mentions a path is left alone', () => {
    expect(
      withFullLinks(
        { url: '/admin/water', rows: [{ url: '/admin/sops/x#y', body: 'see /admin/water' }], n: 1 },
        'https://pyre.example'
      )
    ).toEqual({
      url: 'https://pyre.example/admin/water',
      rows: [{ url: 'https://pyre.example/admin/sops/x#y', body: 'see /admin/water' }],
      n: 1,
    });
  });
});
