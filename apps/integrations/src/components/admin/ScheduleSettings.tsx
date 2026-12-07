// The staff schedule's settings page (/admin/schedule/settings): everything
// that sets the schedule up, in one place, grouped by what it shapes.
//
//   Hours & shifts   — the opening hours (weekly hours, shift slots, one-off
//                      days), how many people a shift needs, when staff
//                      arrive and leave, and how far ahead shifts are planned
//   Duties           — the jobs handed out on and off shift, and who is trained
//   Employee actions — what staff may ask for themselves
//   Locking & pay    — how far ahead the schedule is set in stone, and payday
//   AI drafter       — the standing instructions every draft follows
//
// Schedule managers edit the opening hours and duties. The rest has always
// been admin-only (each route checks requireAdmin); a manager who isn't an
// admin sees a note in its place.

import {
  MAX_CONFIRMED_HORIZON_DAYS,
  MAX_PLANNING_HORIZON_DAYS,
  MAX_STANDING_INSTRUCTIONS_LENGTH,
  MIN_CONFIRMED_HORIZON_DAYS,
  MIN_PLANNING_HORIZON_DAYS,
} from '@pyre/schedule-core';
import { type ReactNode, useEffect, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { buttonClass, cardClass, inputClass } from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { OpeningHours } from './OpeningHours';
import { PayScheduleSettings } from './PayScheduleSettings';
import { ShiftDutiesManager } from './ShiftDutiesManager';
import { StaffingRulesSettings } from './StaffingRulesSettings';
import { DaysSetting, MinutesSetting } from './scheduleSettingInputs';

const SETTINGS_URL = '/api/admin/schedule-settings';

interface Settings {
  shiftRequestsEnabled: boolean;
  subRequestsEnabled: boolean;
  hoursChangesEnabled: boolean;
  arriveBeforeMin: number;
  leaveAfterMin: number;
  confirmedHorizonDays: number;
  planningHorizonDays: number;
}

const SECTIONS = [
  { id: 'hours', label: 'Hours & shifts' },
  { id: 'duties', label: 'Duties' },
  { id: 'employee-actions', label: 'Employee actions' },
  { id: 'locking-pay', label: 'Locking & pay' },
  { id: 'ai-drafter', label: 'AI drafter' },
] as const;

const headingClass = 'font-mono text-sm font-bold uppercase tracking-wide text-white/80';
const helpClass = 'font-mono text-xs text-white/50';

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-24 space-y-3">
      <div className="border-b border-white/10 pb-2">
        <h2 className="font-mono text-base font-bold uppercase tracking-wide text-[var(--pyre-creme)]">
          {title}
        </h2>
        <p className={helpClass}>{description}</p>
      </div>
      {children}
    </section>
  );
}

function Card({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className={`${cardClass} space-y-3`}>
      <div>
        <h3 className={headingClass}>{title}</h3>
        {description && <p className={helpClass}>{description}</p>}
      </div>
      {children}
    </div>
  );
}

const AdminsOnly = ({ what }: { what: string }) => (
  <p className={`${cardClass} ${helpClass}`}>{what} are set by an admin.</p>
);

export function ScheduleSettings({ isAdmin }: { isAdmin: boolean }) {
  const settingsRes = useCachedJson<{ settings?: Settings; error?: string }>(
    isAdmin ? SETTINGS_URL : null
  );
  const settings = settingsRes.data?.settings ?? null;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // One setting saved: the route answers with every setting, which replaces
  // the cached copy; the board reads some of them, so its cache goes too.
  const save = async (body: Record<string, unknown>): Promise<string | null> => {
    setBusy(true);
    setError(null);
    try {
      const res = await sendJson<{ settings: Settings }>(SETTINGS_URL, 'POST', body);
      settingsRes.setData({ settings: res.settings });
      invalidateJson('/api/admin/schedule-board');
      return null;
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not save the setting';
      setError(message);
      return message;
    } finally {
      setBusy(false);
    }
  };

  const adminSettings = (render: (s: Settings) => ReactNode) =>
    settings ? render(settings) : <p className={helpClass}>{settingsRes.error ?? 'Loading…'}</p>;

  return (
    <div className="space-y-10">
      <nav aria-label="Settings sections" className="flex flex-wrap gap-2">
        {SECTIONS.map((s) => (
          <a key={s.id} href={`#${s.id}`} className={buttonClass}>
            {s.label}
          </a>
        ))}
      </nav>

      {error && <ErrorBanner>{error}</ErrorBanner>}

      <Section
        id="hours"
        title="Hours & shifts"
        description="When you are open, the shifts that staff it, and how far ahead they are planned."
      >
        <div id="opening-hours" className="scroll-mt-24">
          <OpeningHours />
        </div>
        {isAdmin ? (
          <>
            <Card
              title="People needed"
              description="How many people each shift needs, by rule. Rules are checked top to bottom and the first one that fits a shift sets its count; leave a condition empty to match anything. A shift slot's own count, or one set by hand on a shift, wins over the rules."
            >
              <StaffingRulesSettings onSaved={() => invalidateJson('/api/admin/schedule-board')} />
            </Card>
            <Card
              title="Shift hours"
              description="When someone added to a shift starts and finishes by default, counted from the shift's first and last session. Shifts from a slot or entered by hand use their own start and end."
            >
              {adminSettings((s) => (
                <div className="space-y-2">
                  <MinutesSetting
                    label="Arrive before the first session"
                    value={s.arriveBeforeMin}
                    disabled={busy}
                    onSave={(minutes) => save({ key: 'arrive_before_min', minutes })}
                  />
                  <MinutesSetting
                    label="Leave after the last session"
                    value={s.leaveAfterMin}
                    disabled={busy}
                    onSave={(minutes) => save({ key: 'leave_after_min', minutes })}
                  />
                </div>
              ))}
            </Card>
            <Card
              title="How far ahead shifts are planned"
              description="Shifts are created this many days ahead, from the opening hours and from Momence. The next sync (within the hour) uses a new value."
            >
              {adminSettings((s) => (
                <DaysSetting
                  label="Planned ahead"
                  value={s.planningHorizonDays}
                  min={MIN_PLANNING_HORIZON_DAYS}
                  max={MAX_PLANNING_HORIZON_DAYS}
                  disabled={busy}
                  onSave={(days) => save({ key: 'planning_horizon_days', days })}
                />
              ))}
            </Card>
          </>
        ) : (
          <AdminsOnly what="People needed, shift hours, and how far ahead shifts are planned" />
        )}
      </Section>

      <Section
        id="duties"
        title="Duties"
        description="The jobs you can assign on the schedule — on a shift, or off-shift on their own days — each linked to the SOP that defines it, and who is trained to do them. Retire a duty to stop offering it without touching shifts that already have it."
      >
        <ShiftDutiesManager />
      </Section>

      <Section
        id="employee-actions"
        title="Employee actions"
        description="What staff can ask for themselves from the schedule."
      >
        {isAdmin ? (
          <Card title="Employees can…">
            {adminSettings((s) => (
              <div className="space-y-2">
                <Toggle
                  checked={s.shiftRequestsEnabled}
                  disabled={busy}
                  onChange={(enabled) => save({ key: 'shift_requests', enabled })}
                >
                  Request open shifts (a manager approves before they're assigned)
                </Toggle>
                <Toggle
                  checked={s.subRequestsEnabled}
                  disabled={busy}
                  onChange={(enabled) => save({ key: 'sub_requests', enabled })}
                >
                  Request a sub (logs time off, emails the admins, and emails everyone available a
                  one-click link to take the shift)
                </Toggle>
                <Toggle
                  checked={s.hoursChangesEnabled}
                  disabled={busy}
                  onChange={(enabled) => save({ key: 'hours_changes', enabled })}
                >
                  Change their own arrive and leave times on a shift (a manager approves before the
                  schedule changes)
                </Toggle>
              </div>
            ))}
          </Card>
        ) : (
          <AdminsOnly what="Employee actions" />
        )}
      </Section>

      <Section
        id="locking-pay"
        title="Locking & pay"
        description="When the schedule stops changing, and when pay lands."
      >
        {isAdmin ? (
          <>
            <Card
              title="Set in stone"
              description="How far ahead the schedule is locked, counted from each Monday. Dates after that read as tentative on the board, the calendar, and Find a time, and stay out of subscribed calendar feeds until they lock or are confirmed by hand."
            >
              {adminSettings((s) => (
                <DaysSetting
                  label="Locked from each Monday"
                  value={s.confirmedHorizonDays}
                  min={MIN_CONFIRMED_HORIZON_DAYS}
                  max={MAX_CONFIRMED_HORIZON_DAYS}
                  disabled={busy}
                  onSave={(days) => save({ key: 'confirmed_horizon_days', days })}
                />
              ))}
            </Card>
            <Card
              title="Payday"
              description="When pay lands. Paydays show on the Week and Calendar views, and anyone can add them to their own calendar from the Subscribe panel on the Calendar tab."
            >
              <PayScheduleSettings onSaved={() => invalidateJson('/api/admin/schedule-board')} />
            </Card>
          </>
        ) : (
          <AdminsOnly what="Locking and payday" />
        )}
      </Section>

      <Section
        id="ai-drafter"
        title="AI drafter"
        description="What the scheduling agent follows every time it drafts a week."
      >
        {isAdmin ? (
          <StandingInstructions />
        ) : (
          <AdminsOnly what="The drafter's standing instructions" />
        )}
      </Section>
    </div>
  );
}

function Toggle({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex items-center gap-2 font-mono text-xs text-white/70">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {children}
    </label>
  );
}

/** The standing instructions: every draft the agent makes carries them. */
function StandingInstructions() {
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const body = await sendJson<{ instructions: { content: string } }>(
          '/api/admin/schedule-instructions',
          'GET'
        );
        if (cancelled) return;
        setSaved(body.instructions.content);
        setDraft(body.instructions.content);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load instructions');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = await sendJson<{ instructions: { content: string } }>(
        '/api/admin/schedule-instructions',
        'POST',
        { content: draft }
      );
      // The server sanitises, so echo its version back into the textarea.
      setSaved(body.instructions.content);
      setDraft(body.instructions.content);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save instructions');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Standing instructions"
      description="The requirements that hold every week — they go into every draft the agent makes."
    >
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <textarea
        id="standing-instructions"
        rows={6}
        maxLength={MAX_STANDING_INSTRUCTIONS_LENGTH}
        disabled={saved === null || busy}
        className={`${inputClass} w-full`}
        placeholder={
          saved === null
            ? 'Loading…'
            : 'e.g. Wes never works Sundays. Saturday evenings always need two full-shift people plus a setup. Trainees are never the only lead on a shift.'
        }
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={buttonClass}
          onClick={() => void save()}
          disabled={saved === null || busy || draft === saved}
        >
          {busy ? 'Saving…' : 'Save instructions'}
        </button>
        {saved !== null && draft !== saved && (
          <button
            type="button"
            className={buttonClass}
            onClick={() => setDraft(saved)}
            disabled={busy}
          >
            Discard changes
          </button>
        )}
        <span className="font-mono text-xs text-white/40">
          {saved !== null && draft === saved
            ? saved
              ? 'Saved — every draft from here on uses these.'
              : 'None set — drafts use the agent’s built-in rules only.'
            : `${MAX_STANDING_INSTRUCTIONS_LENGTH - draft.length} characters left`}
        </span>
      </div>
    </Card>
  );
}
