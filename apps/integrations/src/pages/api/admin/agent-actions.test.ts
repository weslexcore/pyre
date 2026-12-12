import { describe, expect, it } from 'vitest';
import { ALLOWED_STEPS } from '@/lib/pyre-agent/actions';
import { SHIFT_SYNC_API } from '@/lib/pyre-agent/opening-hours';
import { ROUTES } from './agent-actions';

describe('ROUTES', () => {
  const routed = Object.entries(ROUTES).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => `${method} ${path}`)
  );

  it('holds a handler for each method', () => {
    for (const methods of Object.values(ROUTES)) {
      for (const handler of Object.values(methods)) expect(typeof handler).toBe('function');
    }
  });

  it('has a handler for every call a stored proposal may hold', () => {
    const missing = [...ALLOWED_STEPS].filter((step) => !routed.includes(step));
    expect(missing).toEqual([]);
  });

  it('routes nothing a proposal cannot hold, besides the shift sync', () => {
    expect(routed.filter((step) => step !== `POST ${SHIFT_SYNC_API}`).sort()).toEqual(
      [...ALLOWED_STEPS].sort()
    );
  });

  it('never lets a stored proposal hold the shift sync', () => {
    expect(ALLOWED_STEPS.has(`POST ${SHIFT_SYNC_API}`)).toBe(false);
  });
});
