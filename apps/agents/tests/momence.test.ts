// query_momence: the reference is answered here without a network call, a
// call goes to /api/agent/pyre as the person (op `momence`) only when their
// scope lists it, the prompt names the tool only for those who have it, and
// the endpoint list matches the integrations app's allowlist
// (lib/pyre-agent/reads/momence.test.ts there).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const postAgentApi = vi.fn(
  async (_path: string, _body: Record<string, unknown>, _signal?: AbortSignal) => ({
    status: 200,
    body: { items: [] } as Record<string, unknown>,
  })
);
vi.mock('../agent/lib/api', () => ({ postAgentApi }));

const { MOMENCE_ENDPOINTS, MOMENCE_REFERENCE, momenceInputSchema, momenceToolDescription, queryMomence } =
  await import('../agent/lib/knowledge/momence');
const { areaReadsLine } = await import('../agent/lib/prompts/knowledge');
const { DEFAULT_KNOWLEDGE_SCOPE } = await import('../agent/lib/role');

const ADMIN = { ...DEFAULT_KNOWLEDGE_SCOPE, email: 'wes@pyresauna.com', reads: ['momence'] };
const STAFF = { ...DEFAULT_KNOWLEDGE_SCOPE, email: 'sam@pyresauna.com', reads: ['guest_sessions'] };

beforeEach(() => postAgentApi.mockClear());

describe('the endpoint reference', () => {
  it('lists the paths the integrations app allows, in its order', () => {
    expect(MOMENCE_ENDPOINTS.map((e) => `${e.method} ${e.path}`)).toEqual([
      'GET /host/sessions',
      'GET /host/sessions/{id}',
      'GET /host/sessions/{id}/bookings',
      'GET /host/sessions/{id}/waitlist/bookings',
      'GET /host/appointments/reservations',
      'GET /host/members',
      'POST /host/members/list',
      'GET /host/members/{id}',
      'GET /host/members/{id}/sessions',
      'GET /host/members/{id}/bought-memberships',
      'GET /host/members/{id}/bought-memberships/active',
      'GET /host/memberships',
      'GET /host/sales',
      'GET /host/payment-transactions/{id}',
      'GET /host/tags',
      'GET /host/reports/{id}',
    ]);
  });

  it('puts every endpoint in the tool description', () => {
    const description = momenceToolDescription();
    for (const e of MOMENCE_ENDPOINTS) expect(description).toContain(`${e.method} ${e.path}`);
  });

  it('answers reference: true locally, with every endpoint documented', async () => {
    const result = await queryMomence(ADMIN, { reference: true });
    expect(postAgentApi).not.toHaveBeenCalled();
    expect(result.endpoints).toEqual(MOMENCE_REFERENCE.endpoints);
    expect(MOMENCE_REFERENCE.endpoints.every((e) => e.doc.length > 20)).toBe(true);
  });
});

describe('queryMomence', () => {
  it('sends the call as the person in the scope, without the reference flag', async () => {
    const signal = new AbortController().signal;
    const input = momenceInputSchema.parse({
      path: '/host/sessions',
      query: { startAfter: '2026-12-01T05:00:00Z', pageSize: 50 },
      fields: ['id', 'name', 'bookingCount'],
    });
    await queryMomence(ADMIN, input, signal);
    expect(postAgentApi).toHaveBeenCalledWith(
      '/api/agent/pyre',
      {
        email: 'wes@pyresauna.com',
        sessionId: null,
        op: 'momence',
        input: {
          path: '/host/sessions',
          query: { startAfter: '2026-12-01T05:00:00Z', pageSize: 50 },
          fields: ['id', 'name', 'bookingCount'],
        },
      },
      signal
    );
  });

  it('refuses someone whose scope lacks it, before the network', async () => {
    const result = await queryMomence(STAFF, { path: '/host/sales' });
    expect(result.error).toContain('admin');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('asks for a path or a report', async () => {
    expect((await queryMomence(ADMIN, {})).error).toContain('path');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('names the tool in the prompt only for people who have it', () => {
    expect(areaReadsLine(['momence'])).toContain('`query_momence`');
    expect(areaReadsLine(['guest_sessions'])).not.toContain('query_momence');
  });
});
