// Approvals, on a person's own Pyre Agent settings (/admin/ask/settings):
// whether the changes Pyre Agent proposes apply without waiting for Apply,
// and the kinds of change that always wait anyway. Only the kinds their
// pages let the agent propose are listed. Saved on the server
// (/api/admin/agent-preferences), because changes are applied there — in
// scheduled requests and assigned cards too — and the same choice decides
// whether a change made from an artifact's page asks first.

import { useEffect, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { sendJson } from '@/lib/client/api';
import type { ActionKind, AgentPreferences } from '@/lib/pyre-agent/types';
import { ActionKindList } from './ActionKindList';

const API = '/api/admin/agent-preferences';

export function AgentApprovals() {
  const [prefs, setPrefs] = useState<AgentPreferences | null>(null);
  const [kinds, setKinds] = useState<ActionKind[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    sendJson<{ preferences: AgentPreferences; kinds: ActionKind[] }>(API, 'GET')
      .then((body) => {
        if (!live) return;
        setPrefs(body.preferences);
        setKinds(body.kinds);
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : 'Could not load approvals'));
    return () => {
      live = false;
    };
  }, []);

  const save = async (next: AgentPreferences) => {
    const before = prefs;
    setPrefs(next);
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const body = await sendJson<{ preferences: AgentPreferences }>(API, 'PUT', next);
      setPrefs(body.preferences);
      setSaved(true);
    } catch (e) {
      setPrefs(before);
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  const toggleKind = (kind: ActionKind, ask: boolean) => {
    if (!prefs) return;
    const alwaysAsk = ask
      ? [...new Set([...prefs.alwaysAsk, kind])]
      : prefs.alwaysAsk.filter((k) => k !== kind);
    void save({ ...prefs, alwaysAsk });
  };

  return (
    <section
      aria-labelledby="approvals-heading"
      className="rounded border border-white/10 bg-white/[0.03] p-4"
    >
      <h2
        id="approvals-heading"
        className="font-mono text-xs uppercase tracking-wide text-[var(--pyre-gold)]"
      >
        Approvals
      </h2>
      <p className="mt-1 text-xs text-white/50">
        Pyre Agent proposes changes and waits for you to press Apply. With auto-approve on, it
        applies them as soon as it proposes them, as you, with the same rules and notifications as
        pressing Apply. That includes scheduled requests and cards assigned to it. Changes made from
        an artifact follow the same choice: the ones that always ask are confirmed first. One chat
        can set its own from the + menu beside the message box: ask first, or auto-approve.
      </p>
      {error && (
        <div className="mt-3">
          <ErrorBanner>{error}</ErrorBanner>
        </div>
      )}
      {!prefs ? (
        !error && <p className="mt-4 text-xs text-white/40">Loading</p>
      ) : (
        <>
          <label className="mt-4 flex cursor-pointer items-start gap-3 rounded border border-white/10 p-3 hover:border-white/30">
            <input
              type="checkbox"
              role="switch"
              aria-checked={prefs.autoApprove}
              checked={prefs.autoApprove}
              disabled={saving}
              onChange={(event) => void save({ ...prefs, autoApprove: event.target.checked })}
              className="mt-0.5 size-4 shrink-0 accent-[var(--pyre-gold)]"
            />
            <span>
              <span className="block text-sm text-[var(--pyre-creme)]">Auto-approve</span>
              <span className="block text-xs text-white/50">
                Apply the changes Pyre Agent proposes without asking, except the ones ticked below.
              </span>
            </span>
          </label>
          {kinds.length === 0 ? (
            <p className="mt-4 text-xs text-white/40">
              Your pages do not let Pyre Agent change anything for you yet.
            </p>
          ) : (
            <fieldset className="mt-4" disabled={saving}>
              <legend className="text-sm text-[var(--pyre-creme)]">Always ask before</legend>
              <p className="text-xs text-white/50">
                {prefs.autoApprove
                  ? 'These wait for Apply even with auto-approve on.'
                  : 'With auto-approve off, everything waits for Apply. These will keep asking once you turn it on.'}
              </p>
              <ActionKindList
                kinds={kinds}
                checked={(kind) => prefs.alwaysAsk.includes(kind)}
                onToggle={toggleKind}
              />
            </fieldset>
          )}
          <p className="mt-3 h-4 text-xs text-white/40" aria-live="polite">
            {saving ? 'Saving' : saved ? 'Saved' : ''}
          </p>
        </>
      )}
    </section>
  );
}
