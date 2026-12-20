// Under one of Pyre Agent's replies in a task's comments: the changes it
// proposed and the suggestions it filed while answering, as the same cards
// the chat draws under an answer, so they are read and decided where the
// work is. The thread's route says which the viewer sees
// (lib/pyre-agent/card-replies): a proposed change is its asker's to apply,
// a suggestion is for whoever decides its kind.

import { useEffect, useState } from 'react';
import type { CardAgentWork, CardReplyWork } from '@/lib/pyre-agent/card-replies';
import type { ActionView } from '@/lib/pyre-agent/types';
import type { SuggestionResultLink, SuggestionView } from '@/lib/suggestions/types';
import { AgentActions } from '../AgentActions';
import { AgentSuggestions } from '../AgentSuggestions';

const ACTIONS_URL = '/api/admin/agent-actions';

export function AgentReplyWork({
  work,
  context,
  onChanged,
}: {
  work: CardReplyWork;
  context: CardAgentWork['suggestions'];
  /** Something was applied or decided: the thread and the card may have changed. */
  onChanged: () => void;
}) {
  // Held here so a decision shows at once; the thread's next read replaces them.
  const [actions, setActions] = useState<ActionView[]>(work.actions);
  useEffect(() => setActions(work.actions), [work.actions]);
  const [edited, setEdited] = useState<Record<string, SuggestionView>>({});
  const [results, setResults] = useState<Record<string, SuggestionResultLink>>({});
  const [workingId, setWorkingId] = useState<string | null>(null);

  const decide = async (id: string, action: 'apply' | 'dismiss') => {
    setWorkingId(id);
    const fail = (message: string) =>
      setActions((prev) => prev.map((a) => (a.id === id ? { ...a, error: message } : a)));
    try {
      const res = await fetch(ACTIONS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      const body = (await res.json().catch(() => ({}))) as { action?: ActionView; error?: string };
      const updated = body.action;
      if (updated) {
        setActions((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
        onChanged();
      } else fail(body.error ?? 'Something went wrong');
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Something went wrong');
    } finally {
      setWorkingId(null);
    }
  };

  const suggestions = context.items
    .filter((item) => work.suggestionIds.includes(item.id))
    .map((item) => edited[item.id] ?? item);
  if (actions.length === 0 && suggestions.length === 0) return null;
  return (
    <div data-testid="agent-reply-work">
      <AgentActions
        actions={actions}
        workingId={workingId}
        onApply={(id) => void decide(id, 'apply')}
        onDismiss={(id) => void decide(id, 'dismiss')}
      />
      <AgentSuggestions
        suggestions={suggestions}
        context={{ ...context, results: { ...context.results, ...results } }}
        onChange={(next, result) => {
          setEdited((prev) => ({ ...prev, [next.id]: next }));
          if (result) setResults((prev) => ({ ...prev, [next.id]: result }));
          if (next.status !== 'pending') onChanged();
        }}
      />
    </div>
  );
}
