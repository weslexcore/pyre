// One proposed change on its own page (/admin/ask/changes/<id>), where the
// link a connected app hands over leads: what it would do, and Apply or
// Dismiss, as in the Pyre Agent chat.

import { useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { CONNECTED_APPS_HREF } from '@/lib/connected-apps/links';
import type { ActionView } from '@/lib/pyre-agent/types';
import { AgentActions } from './AgentActions';
import { useDecideAction } from './useDecideAction';
import { useHydrated } from './useHydrated';

export function ProposedChange({
  action: initial,
  appName,
}: {
  action: ActionView;
  /** The connected app that suggested it; null when Pyre Agent did. */
  appName: string | null;
}) {
  const hydrated = useHydrated();
  const [action, setAction] = useState(initial);
  const { workingId, error, apply, dismiss } = useDecideAction(setAction);
  return (
    <div className="max-w-xl">
      <p className="break-words text-sm text-white/70">
        {appName
          ? `Suggested by ${appName}, connected to your account.`
          : 'Suggested by Pyre Agent.'}
      </p>
      <AgentActions
        actions={[action]}
        workingId={hydrated ? workingId : 'not yet'}
        onApply={apply}
        onDismiss={dismiss}
      />
      {error && (
        <div className="mt-3">
          <ErrorBanner>{error}</ErrorBanner>
        </div>
      )}
      <p className="mt-4 text-xs text-white/50">
        <a className="underline hover:text-white" href={CONNECTED_APPS_HREF}>
          Everything your connected apps did
        </a>
      </p>
    </div>
  );
}
