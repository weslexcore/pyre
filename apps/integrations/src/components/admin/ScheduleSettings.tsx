// The staff schedule's settings page (/admin/schedule/settings): everything
// that sets the schedule up, in one place, grouped by what it shapes.
//
//   AI drafter       — the standing instructions every draft follows
//   Hours & shifts   — the opening hours (weekly hours, shift slots, special
//                      days like closures and Payday), how many people a shift needs, when
//                      staff arrive and leave, and the planning horizon: how
//                      far ahead shifts are planned and how far they are locked
//   Duties           — the jobs handed out on and off shift, and who is trained
//   Employee actions — what staff may ask for themselves
//   Pay              — overtime (special-day pay is set on each special day)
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
import { ShiftDutiesManager } from './ShiftDutiesManager';
import { CountSetting, DaysSetting, MinutesSetting } from './scheduleSettingInputs';

const SETTINGS_URL = '/api/admin/schedule-settings';

interface Settings {
  shiftRequestsEnabled: boolean;
  subRequestsEnabled: boolean;
  hoursChangesEnabled: boolean;
  arriveBeforeMin: number;
  leaveAfterMin: number;
  confirmedHorizonDays: number;
  planningHorizonDays: number;
  defaultStaffNeeded: number;
}

const SECTIONS = [
  { id: 'ai-drafter', label: 'AI drafter' },
  { id: 'hours', label: 'Hours & shifts' },
  { id: 'duties', label: 'Duties' },
  { id: 'employee-actions', label: 'Employee actions' },
  { id: 'pay', label: 'Pay' },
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

      <Section
        id="hours"
        title="Hours & shifts"
        description="When you are open, the shifts that staff it, special days like closures and Payday, and how far ahead the schedule is planned and locked."
      >
        <div id="opening-hours" className="scroll-mt-24">
          <OpeningHours isAdmin={isAdmin} />
        </div>
        {isAdmin ? (
          <>
            <Card
              title="People needed"
              description="Shifts from a shift slot use the slot's own count, and extra open hours can set theirs. Every other shift (padded from a day's hours when it has no slots, or covering a Momence booking outside every slot) needs this many. A count changed by hand on a shift keeps it."
            >
              {adminSettings((s) => (
                <CountSetting
                  label="On a shift without its own count"
                  value={s.defaultStaffNeeded}
                  min={0}
                  max={20}
                  disabled={busy}
                  onSave={(count) => save({ key: 'default_staff_needed', count })}
                />
              ))}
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
              title="Planning ahead"
              description="How far ahead shifts are created, and how much of that is set in stone. Shifts are created from the opening hours and from Momence; the next sync (within the hour) uses a new value. The locked stretch counts from each Monday: dates after it read as tentative on the board, the calendar, and Find a time, and stay out of subscribed calendar feeds until they lock or are confirmed by hand."
            >
              {adminSettings((s) => (
                <div className="space-y-2">
                  <DaysSetting
                    label="Shifts planned ahead"
                    value={s.planningHorizonDays}
                    min={MIN_PLANNING_HORIZON_DAYS}
                    max={MAX_PLANNING_HORIZON_DAYS}
                    disabled={busy}
                    onSave={(days) => save({ key: 'planning_horizon_days', days })}
                  />
                  <DaysSetting
                    label="Set in stone, counted from the start of each week"
                    value={s.confirmedHorizonDays}
                    min={MIN_CONFIRMED_HORIZON_DAYS}
                    max={MAX_CONFIRMED_HORIZON_DAYS}
                    disabled={busy}
                    onSave={(days) => save({ key: 'confirmed_horizon_days', days })}
                  />
                </div>
              ))}
            </Card>
          </>
        ) : (
          <AdminsOnly what="People needed, shift hours, and planning ahead" />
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
        id="pay"
        title="Pay"
        description="Hours that pay more than each person's own rate, as the timesheet, insights and labor cost price them. Holidays and other special days get their own pay on the special day itself (Hours & shifts, above)."
      >
        {isAdmin ? <OvertimeSettings /> : <AdminsOnly what="Pay settings" />}
      </Section>
    </div>
  );
}

interface Overtime {
  enabled: boolean;
  afterHours: number;
  mode: 'multiplier' | 'rate';
  value: number;
}

interface OvertimeDraft {
  enabled: boolean;
  afterHours: string;
  mode: Overtime['mode'];
  value: string;
}

const PAY_SETTINGS_URL = '/api/admin/pay-settings';

const overtimeDraft = (o: Overtime): OvertimeDraft => ({
  enabled: o.enabled,
  afterHours: String(o.afterHours),
  mode: o.mode,
  value: String(o.value),
});

/** Weekly overtime: on or off, the threshold, and a multiplier or a set rate. */
function OvertimeSettings() {
  const res = useCachedJson<{ overtime?: Overtime; error?: string }>(PAY_SETTINGS_URL);
  const saved = res.data?.overtime ?? null;
  const [draft, setDraft] = useState<OvertimeDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (saved && !draft) setDraft(overtimeDraft(saved));
  }, [saved, draft]);

  if (!draft) {
    return (
      <Card title="Overtime">
        <p className={helpClass}>{res.error ?? res.data?.error ?? 'Loading…'}</p>
      </Card>
    );
  }

  const dirty =
    !saved ||
    draft.enabled !== saved.enabled ||
    Number(draft.afterHours) !== saved.afterHours ||
    draft.mode !== saved.mode ||
    Number(draft.value) !== saved.value;

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body = await sendJson<{ overtime: Overtime }>(PAY_SETTINGS_URL, 'PUT', {
        enabled: draft.enabled,
        afterHours: Number(draft.afterHours),
        mode: draft.mode,
        value: Number(draft.value),
      });
      res.setData({ overtime: body.overtime });
      setDraft(overtimeDraft(body.overtime));
      invalidateJson('/api/admin/schedule-board');
      setNotice('Saved. The timesheet and insights price every week with it, past weeks included.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save overtime');
    } finally {
      setBusy(false);
    }
  };

  const multiplier = draft.mode === 'multiplier';
  return (
    <Card
      title="Overtime"
      description="Shift hours a person works past the threshold in a Monday–Sunday week pay more. Stipend hours don't count toward it and are always paid at the person's own rate. A multiplier applies to each person's own rate; a set rate never lowers anyone's pay. Founders on $0 stay at $0. An overtime hour inside a special day with its own pay gets whichever rate is higher, not both."
    >
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <label className="flex items-center gap-2 font-mono text-xs text-white/70">
        <input
          type="checkbox"
          checked={draft.enabled}
          disabled={busy}
          onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
        />
        Pay overtime
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <label className="font-mono text-xs text-white/70">
          <span className="block">After this many hours a week</span>
          <input
            type="number"
            min={0.5}
            max={80}
            step={0.5}
            inputMode="decimal"
            className={`${inputClass} w-24`}
            disabled={busy || !draft.enabled}
            value={draft.afterHours}
            onChange={(e) => setDraft({ ...draft, afterHours: e.target.value })}
          />
        </label>
        <label className="font-mono text-xs text-white/70">
          <span className="block">Pay</span>
          <select
            className={inputClass}
            disabled={busy || !draft.enabled}
            value={draft.mode}
            onChange={(e) => {
              const mode = e.target.value as Overtime['mode'];
              setDraft({ ...draft, mode, value: mode === 'multiplier' ? '1.5' : '' });
            }}
          >
            <option value="multiplier">Multiplier of each rate</option>
            <option value="rate">Set hourly rate</option>
          </select>
        </label>
        <label className="font-mono text-xs text-white/70">
          <span className="block">{multiplier ? 'Times their rate' : 'Dollars an hour'}</span>
          <input
            type="number"
            min={multiplier ? 1 : 0.01}
            max={multiplier ? 5 : 9999.99}
            step={multiplier ? 0.05 : 0.25}
            inputMode="decimal"
            className={`${inputClass} w-24`}
            disabled={busy || !draft.enabled}
            placeholder={multiplier ? '1.5' : '30.00'}
            value={draft.value}
            onChange={(e) => setDraft({ ...draft, value: e.target.value })}
          />
        </label>
        <button
          type="button"
          className={buttonClass}
          disabled={busy || !dirty || draft.afterHours === '' || draft.value === ''}
          onClick={() => void save()}
        >
          {busy ? 'Saving…' : 'Save overtime'}
        </button>
      </div>
      {notice && <p className="font-mono text-xs text-[var(--pyre-gold)]">{notice}</p>}
    </Card>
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
