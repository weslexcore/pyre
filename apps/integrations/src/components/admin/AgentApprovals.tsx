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
import {
  ACTION_KIND_DESCRIPTIONS,
  ACTION_KIND_LABELS,
  type ActionKind,
  type AgentPreferences,
  BOARD_ACTION_KINDS,
  INVENTORY_ACTION_KINDS,
  JOURNEY_ACTION_KINDS,
  MEMORY_ACTION_KINDS,
  NEWSLETTER_ACTION_KINDS,
  SUBSCRIBER_ACTION_KINDS,
  TEMPLATE_ACTION_KINDS,
} from '@/lib/pyre-agent/types';

const API = '/api/admin/agent-preferences';

const GROUPS: { label: string; has: (kind: ActionKind) => boolean }[] = [
  { label: 'Boards', has: (kind) => BOARD_ACTION_KINDS.includes(kind) },
  { label: 'Inventory', has: (kind) => INVENTORY_ACTION_KINDS.includes(kind) },
  {
    label: 'Schedule',
    has: (kind) =>
      !BOARD_ACTION_KINDS.includes(kind) &&
      !INVENTORY_ACTION_KINDS.includes(kind) &&
      !NEWSLETTER_ACTION_KINDS.includes(kind) &&
      !JOURNEY_ACTION_KINDS.includes(kind) &&
      !TEMPLATE_ACTION_KINDS.includes(kind) &&
      !SUBSCRIBER_ACTION_KINDS.includes(kind) &&
      !MEMORY_ACTION_KINDS.includes(kind),
  },
  { label: 'Newsletters', has: (kind) => NEWSLETTER_ACTION_KINDS.includes(kind) },
  { label: 'Journeys', has: (kind) => JOURNEY_ACTION_KINDS.includes(kind) },
  { label: 'Email templates', has: (kind) => TEMPLATE_ACTION_KINDS.includes(kind) },
  { label: 'Subscribers', has: (kind) => SUBSCRIBER_ACTION_KINDS.includes(kind) },
  { label: 'Memory', has: (kind) => MEMORY_ACTION_KINDS.includes(kind) },
];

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
              <div className="mt-3 space-y-4">
                {GROUPS.map((group) => {
                  const mine = kinds.filter(group.has);
                  if (mine.length === 0) return null;
                  return (
                    <div key={group.label}>
                      <h3 className="font-mono text-[10px] uppercase tracking-wide text-white/40">
                        {group.label}
                      </h3>
                      <ul className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
                        {mine.map((kind) => (
                          <li key={kind}>
                            <label className="flex cursor-pointer items-start gap-2.5 rounded px-1.5 py-1 hover:bg-white/5">
                              <input
                                type="checkbox"
                                checked={prefs.alwaysAsk.includes(kind)}
                                onChange={(event) => toggleKind(kind, event.target.checked)}
                                className="mt-0.5 size-4 shrink-0 accent-[var(--pyre-gold)]"
                              />
                              <span className="min-w-0">
                                <span className="block text-sm text-[var(--pyre-creme)]">
                                  {ACTION_KIND_LABELS[kind]}
                                </span>
                                <span className="block text-xs text-white/50">
                                  {ACTION_KIND_DESCRIPTIONS[kind]}
                                </span>
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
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
