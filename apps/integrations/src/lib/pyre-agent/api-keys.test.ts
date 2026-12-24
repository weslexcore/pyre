// Which key is used: the one saved in settings, else the environment
// variable; and that what a browser is told never has the key in it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('@/lib/db', () => ({ getDb: () => db }));

const load = () => import('./api-keys');

beforeEach(() => {
  vi.resetModules();
  db.rpc.mockReset();
  db.from.mockReset();
  vi.stubEnv('STRIPE_REPORTING_KEY', 'rk_live_fromEnvironment');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the key in use', () => {
  it('is the saved one, before the environment variable', async () => {
    db.rpc.mockResolvedValue({ data: 'rk_live_saved', error: null });
    expect(await (await load()).getApiKey('stripe')).toBe('rk_live_saved');
  });

  it('is the environment variable when none is saved, or none at all', async () => {
    db.rpc.mockResolvedValue({ data: null, error: null });
    const { getApiKey } = await load();
    expect(await getApiKey('stripe')).toBe('rk_live_fromEnvironment');
    vi.stubEnv('STRIPE_REPORTING_KEY', ' ');
    expect(await getApiKey('stripe')).toBeNull();
  });

  it('is not guessed at when the saved one cannot be read', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    await expect((await load()).getApiKey('stripe')).rejects.toThrow('could not be read');
    log.mockRestore();
  });

  it('changes at once where it was saved', async () => {
    db.rpc.mockResolvedValue({ data: 'rk_live_old', error: null });
    const { getApiKey, saveApiKey } = await load();
    expect(await getApiKey('stripe')).toBe('rk_live_old');
    db.rpc.mockResolvedValue({ data: 'rk_live_new1234', error: null });
    await saveApiKey(db as never, 'stripe', 'rk_live_new1234', 'wes@pyresauna.com');
    expect(db.rpc).toHaveBeenLastCalledWith('save_pyre_agent_api_key', {
      p_name: 'stripe',
      p_value: 'rk_live_new1234',
      p_hint: 'rk_live_…1234',
      p_updated_by: 'wes@pyresauna.com',
    });
    expect(await getApiKey('stripe')).toBe('rk_live_new1234');
  });
});

describe('what the settings page is told', () => {
  it('is where the key comes from and a hint', async () => {
    db.from.mockReturnValue({ select: async () => ({ data: [], error: null }) });
    const [stripe] = await (await load()).listApiKeys(db as never);
    expect(stripe).toMatchObject({ name: 'stripe', source: 'env', hint: 'rk_live_…ment' });
    expect(JSON.stringify(stripe)).not.toContain('fromEnvironment');
  });
});
