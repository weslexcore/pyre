// Applying and dismissing proposed changes outside the Pyre Agent chat: the
// same call the chat makes (/api/admin/agent-actions), one at a time.

import { useState } from 'react';
import { readError } from '@/lib/client/api';
import type { ActionView } from '@/lib/pyre-agent/types';

export function useDecideAction(onDecided: (action: ActionView) => void) {
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (id: string, decision: 'apply' | 'dismiss') => {
    setWorkingId(id);
    setError(null);
    try {
      const res = await fetch('/api/admin/agent-actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action: decision }),
      });
      // 422 is a change that was refused: it comes back with the reason on it.
      if (!res.ok && res.status !== 422) throw new Error(await readError(res));
      const body = (await res.json()) as { action?: ActionView };
      if (body.action) onDecided(body.action);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save that');
    } finally {
      setWorkingId(null);
    }
  };

  return {
    workingId,
    error,
    apply: (id: string) => void decide(id, 'apply'),
    dismiss: (id: string) => void decide(id, 'dismiss'),
  };
}
