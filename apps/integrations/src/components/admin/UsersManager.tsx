// People manager for /admin/users: one row per person, covering pay, roles
// (admin, founder, shift lead, available to schedule), and dashboard access
// (per-page grants — every page is ticked explicitly, admins included; the
// admin role only unlocks the manage side of the pages ticked). Each person is a one-line summary that expands into an
// editor, one at a time. Scheduling preferences (hours target, shifts per
// week) live on the schedule's Availability tab, not here. The API enforces the real
// guards (People-page gate, last-admin/self/last-People protection, access
// needs an email);
// this island just mirrors them in the UI.
import { weekStartOf } from '@pyre/schedule-core';
import { type ReactNode, useMemo, useState } from 'react';
import { confirmAction } from '@/components/admin/ConfirmDialog';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { buttonClass, inputClass } from '@/components/admin/ui';
import { readError, sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { optimistic, rowKey, settleRow, tempId } from '@/lib/client/optimistic';
import type { StaffRow, StaffStipendRow } from '@/lib/db';
import { joinName, namePartsOf } from '@/lib/staff/name';
import {
  ADMIN_TOOL_SECTIONS,
  ADMIN_TOOLS,
  ASK_HREF,
  BOARDS_HREF,
  BUSINESS_DATA,
  EMAIL_VIEW_GRANTS,
  EMAILS_HREF,
  GUESTS_MANAGE,
  INCIDENTS_MANAGE,
  INVENTORY_MANAGE,
  isBoardGrantKey,
  isEmailView,
  LOST_FOUND_MANAGE,
  PARTNERS_MANAGE,
  REFERRALS_MANAGE,
  SCHEDULE_CHANGES,
  SCHEDULE_MANAGE,
  SCHEDULE_TIMESHEET,
  SHIFT_NOTES_HREF,
  USERS_HREF,
} from './adminTools';
import { StaffAvatar } from './StaffAvatar';

/** One board a 'board:<slug>' checkbox can grant, as the API lists them. */
interface BoardOption {
  slug: string;
  name: string;
  grantKey: string;
}

interface EnvUser {
  email: string;
  isAdmin: boolean;
  pages: string[];
}

interface UsersResponse {
  staff: StaffRow[];
  stipends?: StaffStipendRow[];
  boards?: BoardOption[];
  envUsers: EnvUser[];
  envActive: boolean;
  self: string;
  source: 'db' | 'env';
}

const checkClass = 'flex items-center gap-1.5 font-mono text-xs text-white/60';

// What the add form starts with ticked.
const DEFAULT_NEW_PAGES = ['/admin/schedule', SHIFT_NOTES_HREF];

/** A row's typed-but-unsaved text fields, as the inputs hold them. */
interface PersonDraft {
  firstName: string;
  lastName: string;
  email: string;
  payRate: string;
}

const draftFor = (s: StaffRow): PersonDraft => {
  const name = namePartsOf(s);
  return {
    firstName: name.first,
    lastName: name.last,
    email: s.email ?? '',
    payRate: String(s.pay_rate ?? ''),
  };
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const todayLocal = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
};

// Pages that split the plain grant from extra powers: granting the page is
// the read/participate level, and each box under it adds one thing. Each is
// only offered once the page itself is granted, and is dropped with it.
interface Capability {
  key: string;
  label: string;
  hint: string;
}

const MANAGE_CAPABILITIES: Record<string, Capability[]> = {
  [ASK_HREF]: [
    {
      key: BUSINESS_DATA,
      label: 'business numbers',
      hint: 'Ask about and build dashboards from revenue, labor and operating costs, profit, attendance and members. With the Settings page too: edit the operating costs. Without it: Pyre Agent refuses those figures.',
    },
  ],
  '/admin/schedule': [
    {
      key: SCHEDULE_MANAGE,
      label: 'can manage',
      hint: "Edit shifts and the roster, sync Momence, review AI drafts, and manage everyone's time off. Without it: view the schedule and manage own blackout dates only.",
    },
    {
      key: SCHEDULE_TIMESHEET,
      label: "everyone's timesheet",
      hint: "Read-only: everyone's hours, stipends, pay rates, and labor cost on the Timesheet, with CSV export. Without it: own hours only (can manage shows everyone's hours, but no pay).",
    },
    {
      key: SCHEDULE_CHANGES,
      label: 'change log',
      hint: 'Read-only: the Change Log tab — every schedule edit and who made it.',
    },
  ],
  '/admin/partners': [
    {
      key: PARTNERS_MANAGE,
      label: 'can manage',
      hint: 'Edit partners and act on verification requests. Without it: browse the registry and the queue read-only.',
    },
  ],
  '/admin/referrals': [
    {
      key: REFERRALS_MANAGE,
      label: 'can manage',
      hint: 'Create and edit referrers and tiers, and revoke redemptions and rewards. Without it: read-only.',
    },
  ],
  '/admin/incidents': [
    {
      key: INCIDENTS_MANAGE,
      label: 'can manage',
      hint: 'Read the whole incident log, review and edit reports, and resolve them. Without it: file reports and read back the ones you were part of.',
    },
  ],
  '/admin/guests': [
    {
      key: GUESTS_MANAGE,
      label: 'can manage',
      hint: 'Add, rename, re-order, and retire the questions on a guest profile. Without it: look guests up, edit their preferences and notes, and see who is booked into each session.',
    },
  ],
  '/admin/inventory': [
    {
      key: INVENTORY_MANAGE,
      label: 'can manage',
      hint: 'Add and delete items and edit their category, re-order level, count schedule, cost, vendor, and how to order. Without it: browse the list and update how many are in stock.',
    },
  ],
  '/admin/lost-found': [
    {
      key: LOST_FOUND_MANAGE,
      label: 'can manage',
      hint: 'Email guests to ask whether a found item is theirs, and record donations to Furbish. Without it: log what you find, browse the log, and hand things back at the desk.',
    },
  ],
};

/**
 * A person's recurring weekly stipends (extra paid hours for off-schedule
 * work like inventory or ordering), managed next to their pay rate. Weeks
 * snap to their Monday. One-week adjustments live on the hours report, where
 * the weeks are visible. Mutations go through /api/admin/stipends.
 */
function PersonStipends({
  person,
  stipends,
  disabled,
  onChanged,
}: {
  person: StaffRow;
  stipends: StaffStipendRow[];
  disabled: boolean;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Edits are typed before they're saved, so they live here until the row's
  // Save button goes (same pattern as the name/rate drafts above).
  const [drafts, setDrafts] = useState<
    Record<string, { label: string; hours: string; from: string; until: string }>
  >({});

  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newHours, setNewHours] = useState('');
  const [newFrom, setNewFrom] = useState(() => weekStartOf(todayLocal()));

  const call = async (method: string, body?: unknown, query = ''): Promise<boolean> => {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/admin/stipends${query}`, {
      method,
      ...(body !== undefined
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
    if (!res.ok) setError(await readError(res));
    // Rebuild row drafts from the fresh rows (the server may have snapped
    // dates to Mondays or trimmed the label).
    else setDrafts({});
    await onChanged();
    setBusy(false);
    return res.ok;
  };

  const off = disabled || busy;

  return (
    <div className="space-y-1.5">
      {error && <ErrorBanner mono>{error}</ErrorBanner>}

      {stipends.map((stipend) => {
        const draft = drafts[stipend.id] ?? {
          label: stipend.label,
          hours: String(stipend.hours_per_week),
          from: stipend.effective_from,
          until: stipend.effective_until ?? '',
        };
        const dirty =
          draft.label.trim() !== stipend.label ||
          draft.hours.trim() !== String(stipend.hours_per_week) ||
          draft.from !== stipend.effective_from ||
          draft.until !== (stipend.effective_until ?? '');
        const setDraft = (fields: Partial<typeof draft>) =>
          setDrafts({ ...drafts, [stipend.id]: { ...draft, ...fields } });

        return (
          <div key={stipend.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span
              className="rounded border border-white/20 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white/50"
              title="Recurring weekly hours for off-schedule work, paid at the hourly rate and included in the hours report. To adjust a single week, use the hours report."
            >
              stipend
            </span>
            <input
              className={`${inputClass} w-48`}
              value={draft.label}
              disabled={off}
              onChange={(e) => setDraft({ label: e.target.value })}
              aria-label={`${person.display_name} stipend label`}
            />
            <label className="flex items-center gap-1.5 font-mono text-xs text-white/60">
              <input
                className={`${inputClass} w-20`}
                type="number"
                min={0.1}
                max={40}
                step={0.1}
                value={draft.hours}
                disabled={off}
                onChange={(e) => setDraft({ hours: e.target.value })}
                aria-label={`${person.display_name} stipend hours per week`}
              />
              h/wk
            </label>
            <label className="flex items-center gap-1.5 font-mono text-xs text-white/60">
              from
              <input
                className={inputClass}
                type="date"
                value={draft.from}
                disabled={off}
                onChange={(e) => e.target.value && setDraft({ from: e.target.value })}
                aria-label={`${person.display_name} stipend first week`}
              />
            </label>
            <label
              className="flex items-center gap-1.5 font-mono text-xs text-white/60"
              title="Last week this stipend pays — past weeks keep paying out. Leave blank to keep it running."
            >
              until
              <input
                className={inputClass}
                type="date"
                value={draft.until}
                disabled={off}
                onChange={(e) => setDraft({ until: e.target.value })}
                aria-label={`${person.display_name} stipend last week (blank = ongoing)`}
              />
            </label>
            {dirty && (
              <button
                type="button"
                className={buttonClass}
                disabled={off}
                onClick={() =>
                  void call('PATCH', {
                    id: stipend.id,
                    label: draft.label.trim(),
                    hoursPerWeek: Number(draft.hours),
                    effectiveFrom: draft.from,
                    effectiveUntil: draft.until || null,
                  })
                }
              >
                Save
              </button>
            )}
            <button
              type="button"
              className={buttonClass}
              disabled={off}
              onClick={async () => {
                if (
                  await confirmAction({
                    title: `Delete ${person.display_name}'s "${stipend.label}" stipend?`,
                    body: 'It disappears from every week on the hours report, including ones already paid. To stop it going forward, set its last week instead.',
                    confirmLabel: 'Delete',
                    danger: true,
                  })
                )
                  void call('DELETE', undefined, `?id=${encodeURIComponent(stipend.id)}`);
              }}
            >
              Delete
            </button>
          </div>
        );
      })}

      {adding ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="rounded border border-white/20 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white/50">
            stipend
          </span>
          <input
            className={`${inputClass} w-48`}
            placeholder="what it's for"
            value={newLabel}
            disabled={off}
            onChange={(e) => setNewLabel(e.target.value)}
            aria-label={`${person.display_name} new stipend label`}
          />
          <label className="flex items-center gap-1.5 font-mono text-xs text-white/60">
            <input
              className={`${inputClass} w-20`}
              type="number"
              min={0.1}
              max={40}
              step={0.1}
              placeholder="1"
              value={newHours}
              disabled={off}
              onChange={(e) => setNewHours(e.target.value)}
              aria-label={`${person.display_name} new stipend hours per week`}
            />
            h/wk
          </label>
          <label className="flex items-center gap-1.5 font-mono text-xs text-white/60">
            from
            <input
              className={inputClass}
              type="date"
              value={newFrom}
              disabled={off}
              onChange={(e) => e.target.value && setNewFrom(e.target.value)}
              aria-label={`${person.display_name} new stipend first week`}
            />
          </label>
          <button
            type="button"
            className={buttonClass}
            disabled={off || !newLabel.trim() || !(Number(newHours) > 0)}
            onClick={() =>
              void call('POST', {
                staffId: person.id,
                label: newLabel.trim(),
                hoursPerWeek: Number(newHours),
                effectiveFrom: newFrom,
              }).then((ok) => {
                if (ok) {
                  setAdding(false);
                  setNewLabel('');
                  setNewHours('');
                }
              })
            }
          >
            Add
          </button>
          <button
            type="button"
            className={buttonClass}
            disabled={off}
            onClick={() => setAdding(false)}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className={buttonClass}
          disabled={off}
          title="Recurring weekly hours for off-schedule work (inventory, ordering...), paid at the hourly rate and included in the hours report."
          onClick={() => setAdding(true)}
        >
          Add stipend
        </button>
      )}
    </div>
  );
}

/** Titled block inside an open person editor. */
function EditorSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="font-mono text-[10px] font-bold uppercase tracking-widest text-white/35">
        {title}
      </h3>
      {children}
    </section>
  );
}

function PagePicker({
  pages,
  boards,
  disabled,
  locked = [],
  onChange,
}: {
  pages: string[];
  /** The live boards, from the users API. */
  boards: BoardOption[];
  disabled: boolean;
  /** Granted pages that can't be unticked here (your own People access). */
  locked?: string[];
  onChange: (next: string[]) => void;
}) {
  // Dropping a page drops its capabilities with it, so a revoked page can't
  // leave a dangling privilege behind. The Boards page is every board,
  // so granting it clears the per-board grants rather than leaving dead keys
  // nobody would think to untick later.
  const apply = (grant: string[], revoke: string[]) => {
    const revoked = new Set(revoke.filter((key) => !locked.includes(key)));
    for (const key of revoke) {
      for (const capability of MANAGE_CAPABILITIES[key] ?? []) revoked.add(capability.key);
      if (key === EMAILS_HREF) for (const view of EMAIL_VIEW_GRANTS) revoked.add(view.href);
    }
    let next = [...pages.filter((p) => !revoked.has(p)), ...grant];
    if (grant.includes(BOARDS_HREF)) next = next.filter((p) => !isBoardGrantKey(p));
    onChange([...new Set(next)]);
  };
  const toggle = (key: string, granted: boolean) => (granted ? apply([key], []) : apply([], [key]));

  return (
    <div className="space-y-4">
      {ADMIN_TOOL_SECTIONS.map((section) => {
        const tools = ADMIN_TOOLS.filter((tool) => tool.section === section.key);
        if (tools.length === 0) return null;
        const hrefs = tools.map((tool) => tool.href);
        const granted = hrefs.filter((href) => pages.includes(href)).length;
        const hasBoards = hrefs.includes(BOARDS_HREF);
        const partGranted =
          (hasBoards && pages.some(isBoardGrantKey)) ||
          (hrefs.includes(EMAILS_HREF) && pages.some(isEmailView));
        return (
          <div key={section.key} className="space-y-1.5">
            <div className="flex items-center gap-3 border-b border-white/5 pb-1">
              <span className="font-mono text-xs text-white/60">{section.label}</span>
              <span className="font-mono text-[10px] text-white/30">
                {granted}/{tools.length}
              </span>
              <span className="ml-auto flex gap-2">
                <button
                  type="button"
                  className="font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white disabled:opacity-40"
                  disabled={disabled || granted === tools.length}
                  onClick={() => apply(hrefs, [])}
                >
                  All
                </button>
                <button
                  type="button"
                  className="font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white disabled:opacity-40"
                  disabled={disabled || (granted === 0 && !partGranted)}
                  onClick={() =>
                    apply([], [...hrefs, ...(hasBoards ? pages.filter(isBoardGrantKey) : [])])
                  }
                >
                  None
                </button>
              </span>
            </div>
            <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {tools.map((tool) => {
                const on = pages.includes(tool.href);
                const capabilities = MANAGE_CAPABILITIES[tool.href] ?? [];
                // One checkbox per board under Boards, so a community manager
                // can be given the rental pipeline and nothing else. Hidden
                // once the whole page is granted — that covers every board.
                const perBoard = tool.href === BOARDS_HREF && !on ? boards : [];
                return (
                  <div key={tool.href} className="space-y-1">
                    <label className={checkClass} title={tool.description}>
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={disabled || (on && locked.includes(tool.href))}
                        onChange={(e) => toggle(tool.href, e.target.checked)}
                      />
                      <span className={on ? 'text-[var(--pyre-creme)]' : ''}>{tool.navLabel}</span>
                    </label>
                    {on &&
                      capabilities.map((capability) => (
                        <label
                          key={capability.key}
                          className="ml-5 flex items-center gap-1.5 font-mono text-xs text-[var(--pyre-gold)]"
                          title={capability.hint}
                        >
                          <input
                            type="checkbox"
                            checked={pages.includes(capability.key)}
                            disabled={disabled}
                            onChange={(e) => toggle(capability.key, e.target.checked)}
                          />
                          {capability.label}
                        </label>
                      ))}
                    {/* Likewise one checkbox per view of Emails. */}
                    {tool.href === EMAILS_HREF && !on && (
                      <div className="ml-5 space-y-1">
                        <p className="font-mono text-[10px] text-white/30">or only these views:</p>
                        {EMAIL_VIEW_GRANTS.map((view) => (
                          <label
                            key={view.href}
                            className="flex items-center gap-1.5 font-mono text-xs text-[var(--pyre-gold)]"
                            title={view.hint}
                          >
                            <input
                              type="checkbox"
                              checked={pages.includes(view.href)}
                              disabled={disabled}
                              onChange={(e) => toggle(view.href, e.target.checked)}
                            />
                            {view.title}
                          </label>
                        ))}
                      </div>
                    )}
                    {perBoard.length > 0 && (
                      <div className="ml-5 space-y-1">
                        <p className="font-mono text-[10px] text-white/30">or only these boards:</p>
                        {perBoard.map((board) => (
                          <label
                            key={board.grantKey}
                            className="flex items-center gap-1.5 font-mono text-xs text-[var(--pyre-gold)]"
                            title={`Opens only the ${board.name} board`}
                          >
                            <input
                              type="checkbox"
                              checked={pages.includes(board.grantKey)}
                              disabled={disabled}
                              onChange={(e) => toggle(board.grantKey, e.target.checked)}
                            />
                            {board.name}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface Roles {
  isAdmin: boolean;
  isFounder: boolean;
  isShiftLead: boolean;
  onCallEligible: boolean;
  active: boolean;
}

const ROLE_OPTIONS: Array<{ key: keyof Roles; label: string; hint: string }> = [
  {
    key: 'isAdmin',
    label: 'Admin',
    hint: 'Can manage everything on the pages ticked below: every can-manage option, plus admin-only views like the whole shift notes log. Opens no page by itself.',
  },
  {
    key: 'active',
    label: 'Available to schedule',
    hint: 'Can be assigned shifts. Turn off for anyone who does not work shifts: they keep the pages ticked below and still get messages. When someone leaves, turn this off and untick their pages too; their past shifts and hours stay.',
  },
  {
    key: 'isShiftLead',
    label: 'Shift lead',
    hint: 'Can anchor a shift. Anyone who is not a shift lead or founder must be scheduled alongside one.',
  },
  {
    key: 'onCallEligible',
    label: 'On call',
    hint: 'Can be the on-call person for a day. Auto on-call on the schedule puts them on call for days they work, and splits the other days evenly between everyone with this ticked.',
  },
  {
    key: 'isFounder',
    label: 'Founder',
    hint: 'Counts toward the % founders metric on the hours report.',
  },
];

function RoleToggles({
  roles,
  disabled,
  lockAdmin,
  onChange,
}: {
  roles: Roles;
  disabled: boolean;
  /** Your own admin box: you can't demote yourself. */
  lockAdmin?: boolean;
  onChange: (key: keyof Roles, value: boolean) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {ROLE_OPTIONS.map(({ key, label, hint }) => (
        <label
          key={key}
          className={`flex items-start gap-2 rounded border px-3 py-2 transition-colors ${
            roles[key] ? 'border-white/25 bg-white/[0.05]' : 'border-white/10'
          }`}
        >
          <input
            type="checkbox"
            className="mt-0.5"
            checked={roles[key]}
            disabled={disabled || (key === 'isAdmin' && lockAdmin)}
            onChange={(e) => onChange(key, e.target.checked)}
          />
          <span>
            <span className="block font-mono text-xs text-[var(--pyre-creme)]">{label}</span>
            <span className="block text-xs text-white/40">{hint}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

const chipClass =
  'rounded border border-white/15 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white/50';

/** One-line access summary for a collapsed row. */
function accessLabel(person: StaffRow): string {
  const tools = person.pages.filter((p) => ADMIN_TOOLS.some((t) => t.href === p)).length;
  // One or more views of Emails without the whole of it is still one page.
  const emailViews = !person.pages.includes(EMAILS_HREF) && person.pages.some(isEmailView);
  const pages = tools + (emailViews ? 1 : 0);
  const boards = person.pages.filter(isBoardGrantKey).length;
  const parts = [
    pages > 0 ? `${pages} page${pages === 1 ? '' : 's'}` : '',
    boards > 0 ? `${boards} board${boards === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  const summary = parts.length > 0 ? parts.join(' + ') : 'No pages';
  if (person.is_admin) return `Admin · ${summary}`;
  return parts.length > 0 ? summary : 'No access';
}

const isFormer = (person: StaffRow): boolean =>
  !person.active && !person.is_admin && person.pages.length === 0;

const fmtRate = (rate: number | null): string =>
  rate == null
    ? ''
    : `$${Number.isInteger(Number(rate)) ? Number(rate) : Number(rate).toFixed(2)}/hr`;

/** The page's one read; lib/client/pageData warms it when a link here is hovered. */
const USERS_URL = '/api/admin/users';

const NO_STAFF: StaffRow[] = [];
const NO_STIPENDS: StaffStipendRow[] = [];
const NO_ENV_USERS: EnvUser[] = [];
const NO_BOARDS: BoardOption[] = [];

/** The row as it will read once the API applies `fields` (its camelCase keys). */
function applyFields(person: StaffRow, fields: Record<string, unknown>): StaffRow {
  const next = { ...person };
  if (typeof fields.firstName === 'string' && typeof fields.lastName === 'string') {
    next.first_name = fields.firstName;
    next.last_name = fields.lastName;
    next.display_name = joinName(fields.firstName, fields.lastName);
  }
  if ('email' in fields) next.email = (fields.email as string | null) || null;
  if (typeof fields.payRate === 'number') next.pay_rate = fields.payRate;
  if (typeof fields.isAdmin === 'boolean') next.is_admin = fields.isAdmin;
  if (typeof fields.isFounder === 'boolean') next.is_founder = fields.isFounder;
  if (typeof fields.isShiftLead === 'boolean') next.is_shift_lead = fields.isShiftLead;
  if (typeof fields.onCallEligible === 'boolean') next.on_call_eligible = fields.onCallEligible;
  if (typeof fields.active === 'boolean') next.active = fields.active;
  if (Array.isArray(fields.pages)) next.pages = fields.pages as string[];
  return next;
}

/** The API's order: by display name. */
const byName = (a: StaffRow, b: StaffRow) => a.display_name.localeCompare(b.display_name);

export function UsersManager() {
  // Cached across navigations: coming back here paints the last roster at
  // once and revalidates behind it. Every edit below changes the roster on
  // screen first and writes through to that cache; the server's row replaces
  // the guess when the call lands, and a refusal restores the previous row.
  const {
    data,
    loading,
    error: loadError,
    reload,
    setData,
  } = useCachedJson<UsersResponse>(USERS_URL);
  const staff = data?.staff ?? NO_STAFF;
  const stipends = data?.stipends ?? NO_STIPENDS;
  const envUsers = data?.envUsers ?? NO_ENV_USERS;
  const boards = data?.boards ?? NO_BOARDS;
  const envActive = data?.envActive ?? false;
  const self = data?.self ?? '';
  const source = data?.source ?? 'db';
  // Only the add form and the env imports guard against a double submit;
  // the rows stay editable while any save is out.
  const [adding, setAdding] = useState(false);
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? loadError;
  const [notice, setNotice] = useState<string | null>(null);

  // Which person's editor is open ('new' = the add form); one at a time.
  const [openId, setOpenId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [showFormer, setShowFormer] = useState(false);

  // Name/email/rate edits are typed before they're saved, so they live here
  // until the row's Save button goes (a row without one shows its saved row).
  const [drafts, setDrafts] = useState<Record<string, PersonDraft>>({});

  const [newFirstName, setNewFirstName] = useState('');
  const [newLastName, setNewLastName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  // Blank = let the API default apply (20, or 0 for founders).
  const [newPayRate, setNewPayRate] = useState('');
  const [newRoles, setNewRoles] = useState<Roles>({
    isAdmin: false,
    isFounder: false,
    isShiftLead: false,
    onCallEligible: false,
    active: true,
  });
  // Employee default: view the schedule (managing their own blackout dates)
  // and write shift notes.
  const [newPages, setNewPages] = useState<string[]>(DEFAULT_NEW_PAGES);

  // Staff rows ride along in the schedule-board payload that the Calendar
  // and Timesheet tabs cache, so every roster edit drops their entries too.
  const dropScheduleCaches = () => invalidateJson('/api/admin/schedule-board');

  const patch = async (id: string, fields: Record<string, unknown>) => {
    setError(null);
    setNotice(null);
    dropScheduleCaches();
    const body = await optimistic(
      setData,
      (prev) =>
        prev && {
          ...prev,
          staff: prev.staff.map((p) => (p.id === id ? applyFields(p, fields) : p)).sort(byName),
        },
      () =>
        sendJson<{ person: StaffRow; momenceMatch?: boolean }>(USERS_URL, 'PATCH', {
          id,
          ...fields,
        }),
      {
        reconcile: (prev, { person }) =>
          prev && { ...prev, staff: prev.staff.map((p) => (p.id === id ? person : p)) },
        onError: setError,
      }
    );
    if (!body) return;
    // The saved row is the draft now (the server may have trimmed it).
    setDrafts(({ [id]: _saved, ...rest }) => rest);
    if (body.momenceMatch === false) {
      setNotice(
        `No Momence member matched ${body.person.email}. Sign-in still works; the schedule sync just won't match their Momence shifts until the emails agree.`
      );
    }
  };

  const remove = async (person: StaffRow) => {
    if (
      !(await confirmAction({
        title: `Remove ${person.display_name}?`,
        body: 'Their schedule history is kept.',
        confirmLabel: 'Remove',
        danger: true,
      }))
    )
      return;
    setError(null);
    setNotice(null);
    dropScheduleCaches();
    setOpenId((current) => (current === person.id ? null : current));
    const body = await optimistic(
      setData,
      (prev) =>
        prev && {
          ...prev,
          staff: prev.staff.filter((p) => p.id !== person.id),
          stipends: (prev.stipends ?? []).filter((s) => s.staff_id !== person.id),
        },
      () =>
        sendJson<{ deactivated: boolean }>(
          `${USERS_URL}?id=${encodeURIComponent(person.id)}`,
          'DELETE'
        ),
      { onError: setError }
    );
    if (body?.deactivated) {
      setNotice(
        `${person.display_name} has shifts or time off on record, so they were taken off the schedule and had their access removed instead of being deleted.`
      );
      // They are still on the roster, as a former person: fetch that row back.
      void reload();
    }
  };

  // The new person is on the list under a temporary id until the server
  // names the row; a refusal takes them off again.
  const create = async (
    fields: Record<string, unknown>,
    pending: StaffRow
  ): Promise<StaffRow | null> => {
    setAdding(true);
    setError(null);
    setNotice(null);
    dropScheduleCaches();
    const body = await optimistic(
      setData,
      (prev) =>
        prev && {
          ...prev,
          staff: [...prev.staff, pending].sort(byName),
          envUsers: prev.envUsers.filter((u) => u.email !== pending.email),
        },
      () => sendJson<{ person: StaffRow; momenceMatch: boolean }>(USERS_URL, 'POST', fields),
      {
        reconcile: (prev, { person }) =>
          prev && { ...prev, staff: settleRow(prev.staff, pending.id, person) },
        onError: setError,
      }
    );
    setAdding(false);
    if (!body) return null;
    if (body.person.email && !body.momenceMatch) {
      setNotice(
        `Added ${body.person.display_name} — no Momence member matched ${body.person.email}. Sign-in still works; the schedule sync just won't match their Momence shifts until the emails agree.`
      );
    }
    return body.person;
  };

  const pendingRow = (fields: {
    firstName: string;
    lastName: string;
    email: string | null;
    roles: Roles;
    pages: string[];
    payRate: number | null;
  }): StaffRow => ({
    id: tempId(),
    display_name: joinName(fields.firstName, fields.lastName),
    first_name: fields.firstName,
    last_name: fields.lastName,
    email: fields.email,
    is_founder: fields.roles.isFounder,
    is_shift_lead: fields.roles.isShiftLead,
    on_call_eligible: fields.roles.onCallEligible,
    active: fields.roles.active,
    is_admin: fields.roles.isAdmin,
    pages: fields.pages,
    momence_member_id: null,
    user_id: null,
    added_by: self || null,
    calendar_token: null,
    calendar_payday: false,
    // The API's defaults when no rate is given: 20, or 0 for a founder.
    pay_rate: fields.payRate ?? (fields.roles.isFounder ? 0 : 20),
    target_hours_per_week: null,
    min_shifts_per_week: null,
    preferred_shifts_per_week: null,
    max_shifts_per_week: null,
    scheduling_notes: null,
    avatar_path: null,
    avatar_color: 'ember',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  const importEnvUser = async (envUser: EnvUser) => {
    const person = await create(
      {
        email: envUser.email,
        isAdmin: envUser.isAdmin,
        pages: envUser.pages,
      },
      pendingRow({
        firstName: envUser.email,
        lastName: '',
        email: envUser.email,
        roles: {
          isAdmin: envUser.isAdmin,
          isFounder: false,
          isShiftLead: false,
          onCallEligible: false,
          active: true,
        },
        pages: envUser.pages,
        payRate: null,
      })
    );
    if (person) setNotice(`Imported ${envUser.email} — they're now managed from this page.`);
  };

  const resetNew = () => {
    setNewFirstName('');
    setNewLastName('');
    setNewEmail('');
    setNewPayRate('');
    setNewRoles({
      isAdmin: false,
      isFounder: false,
      isShiftLead: false,
      onCallEligible: false,
      active: true,
    });
    setNewPages(DEFAULT_NEW_PAGES);
  };

  const addPerson = async () => {
    const payRate = newPayRate.trim() !== '' ? Number(newPayRate) : null;
    const person = await create(
      {
        firstName: newFirstName.trim(),
        lastName: newLastName.trim(),
        email: newEmail.trim(),
        isAdmin: newRoles.isAdmin,
        pages: newPages,
        isFounder: newRoles.isFounder,
        isShiftLead: newRoles.isShiftLead,
        onCallEligible: newRoles.onCallEligible,
        active: newRoles.active,
        ...(payRate !== null ? { payRate } : {}),
      },
      pendingRow({
        firstName: newFirstName.trim() || newEmail.trim(),
        lastName: newLastName.trim(),
        email: newEmail.trim() || null,
        roles: newRoles,
        pages: newPages,
        payRate,
      })
    );
    if (person) {
      resetNew();
      setOpenId(person.id);
    }
  };

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return staff.filter(
      (person) =>
        (showFormer || !isFormer(person) || person.id === openId) &&
        (!needle ||
          person.display_name.toLowerCase().includes(needle) ||
          (person.email ?? '').includes(needle))
    );
  }, [staff, filter, showFormer, openId]);

  if (loading) {
    return <p className="font-mono text-sm text-white/40">Loading…</p>;
  }

  const formerCount = staff.filter(isFormer).length;
  const trimmedNewEmail = newEmail.trim();
  const grantsAccess = newRoles.isAdmin || newPages.length > 0;
  const canAdd =
    (trimmedNewEmail ? EMAIL_RE.test(trimmedNewEmail) : !grantsAccess) &&
    (newFirstName.trim().length > 0 || trimmedNewEmail.length > 0);

  const missingEmails = staff.filter((s) => s.active && !s.email);

  const banner = (tone: 'red' | 'gold', text: ReactNode) => (
    <p
      className={`rounded border px-3 py-2 font-mono text-xs ${
        tone === 'red'
          ? 'border-[var(--pyre-red)]/40 bg-[var(--pyre-red)]/10 text-[var(--pyre-red)]'
          : 'border-[var(--pyre-gold)]/40 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)]'
      }`}
    >
      {text}
    </p>
  );

  return (
    <div className="space-y-6">
      {error && banner('red', error)}
      {notice && banner('gold', notice)}

      {source === 'env' &&
        banner(
          'gold',
          'Access is still coming from the ADMIN_EMAILS env allowlist (no admin exists here yet). Add yourself as an admin below — from then on this page is the source of truth and the env vars are ignored.'
        )}

      {missingEmails.length > 0 &&
        banner(
          'gold',
          `Missing Momence emails: ${missingEmails.map((s) => s.display_name).join(', ')} — they can be scheduled, but can't sign in or see their own shifts until it's set.`
        )}

      <div className="flex flex-wrap items-center gap-3">
        <input
          className={`${inputClass} w-full sm:w-64`}
          type="search"
          placeholder="Find by name or email"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Find a person"
        />
        {formerCount > 0 && (
          <label className={checkClass}>
            <input
              type="checkbox"
              checked={showFormer}
              onChange={(e) => setShowFormer(e.target.checked)}
            />
            show {formerCount} former
          </label>
        )}
        <button
          type="button"
          className={`${buttonClass} ml-auto`}
          disabled={adding}
          onClick={() => setOpenId(openId === 'new' ? null : 'new')}
        >
          {openId === 'new' ? 'Cancel' : 'Add person'}
        </button>
      </div>

      {openId === 'new' && (
        <div className="space-y-5 rounded border border-white/20 bg-white/[0.04] px-4 py-4">
          <h2 className="font-mono text-xs font-bold uppercase tracking-wide text-white/60">
            Add person
          </h2>
          <EditorSection title="Details">
            <div className="flex flex-wrap items-center gap-3">
              <input
                className={`${inputClass} w-36`}
                placeholder="first name"
                value={newFirstName}
                onChange={(e) => setNewFirstName(e.target.value)}
                aria-label="First name"
              />
              <input
                className={`${inputClass} w-36`}
                placeholder="last name"
                value={newLastName}
                onChange={(e) => setNewLastName(e.target.value)}
                aria-label="Last name"
              />
              <input
                className={`${inputClass} w-64`}
                type="email"
                placeholder="login email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                aria-label="Login email"
              />
              <label className="flex items-center gap-1.5 font-mono text-xs text-white/60">
                <input
                  className={`${inputClass} w-24`}
                  type="number"
                  min={0}
                  step={0.5}
                  placeholder={newRoles.isFounder ? '0' : '20'}
                  value={newPayRate}
                  onChange={(e) => setNewPayRate(e.target.value)}
                  aria-label="Hourly pay rate"
                />
                $/hr
              </label>
            </div>
            <p className="font-mono text-xs text-white/40">
              Leave the email blank for someone who is only scheduled. It can be filled in later,
              and dashboard access needs it.
            </p>
          </EditorSection>
          <EditorSection title="Roles">
            <RoleToggles
              roles={newRoles}
              disabled={adding}
              onChange={(key, value) => setNewRoles({ ...newRoles, [key]: value })}
            />
          </EditorSection>
          <EditorSection title="Page access">
            <PagePicker pages={newPages} boards={boards} disabled={adding} onChange={setNewPages} />
          </EditorSection>
          <div className="flex gap-2">
            <button
              type="button"
              className={buttonClass}
              disabled={adding || !canAdd}
              onClick={() => void addPerson()}
            >
              Add person
            </button>
            <button
              type="button"
              className={buttonClass}
              disabled={adding}
              onClick={() => {
                resetNew();
                setOpenId(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <ul className="divide-y divide-white/5 rounded border border-white/10 bg-white/[0.02]">
        {visible.map((person) => {
          const saved = draftFor(person);
          const draft = drafts[person.id] ?? saved;
          const dirty = (Object.keys(saved) as Array<keyof PersonDraft>).some(
            (k) => draft[k].trim() !== saved[k]
          );
          const isSelf = !!person.email && person.email === self;
          const open = openId === person.id;
          const setDraft = (fields: Partial<PersonDraft>) =>
            setDrafts({ ...drafts, [person.id]: { ...draft, ...fields } });

          return (
            <li key={rowKey(person.id)} className={open ? 'bg-white/[0.04]' : ''}>
              <button
                type="button"
                className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left hover:bg-white/[0.04] ${
                  isFormer(person) ? 'opacity-50' : ''
                }`}
                aria-expanded={open}
                onClick={() => setOpenId(open ? null : person.id)}
              >
                <span
                  className={`inline-block w-3 font-mono text-xs text-white/40 transition-transform ${open ? 'rotate-90' : ''}`}
                >
                  ›
                </span>
                <StaffAvatar email={person.email} name={person.display_name} size="md" />
                <span className="font-medium text-[var(--pyre-creme)]">{person.display_name}</span>
                {isSelf && <span className={chipClass}>you</span>}
                <span className="truncate font-mono text-xs text-white/35">
                  {person.email ?? 'no email'}
                </span>
                <span className="ml-auto flex flex-wrap items-center gap-1.5">
                  {person.is_founder && <span className={chipClass}>founder</span>}
                  {person.is_shift_lead && <span className={chipClass}>shift lead</span>}
                  {person.on_call_eligible && <span className={chipClass}>on call</span>}
                  {!person.active && <span className={chipClass}>not scheduled</span>}
                  <span
                    className={`${chipClass} ${person.is_admin ? 'border-[var(--pyre-red)]/50 text-[var(--pyre-creme)]' : ''}`}
                  >
                    {accessLabel(person)}
                  </span>
                  <span className="w-20 text-right font-mono text-xs text-white/60">
                    {fmtRate(person.pay_rate)}
                  </span>
                </span>
              </button>

              {open && (
                <div className="space-y-5 border-t border-white/5 px-4 pb-4 pt-3">
                  <EditorSection title="Details">
                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        className={`${inputClass} w-36`}
                        placeholder="first name"
                        value={draft.firstName}
                        onChange={(e) => setDraft({ firstName: e.target.value })}
                        aria-label={`${person.display_name} first name`}
                      />
                      <input
                        className={`${inputClass} w-36`}
                        placeholder="last name"
                        value={draft.lastName}
                        onChange={(e) => setDraft({ lastName: e.target.value })}
                        aria-label={`${person.display_name} last name`}
                      />
                      <input
                        className={`${inputClass} w-64`}
                        type="email"
                        placeholder="login email"
                        value={draft.email}
                        disabled={isSelf}
                        onChange={(e) => setDraft({ email: e.target.value })}
                        aria-label={`${person.display_name} login email`}
                      />
                      <label className="flex items-center gap-1.5 font-mono text-xs text-white/60">
                        <input
                          className={`${inputClass} w-24`}
                          type="number"
                          min={0}
                          step={0.5}
                          value={draft.payRate}
                          onChange={(e) => setDraft({ payRate: e.target.value })}
                          aria-label={`${person.display_name} hourly pay rate`}
                        />
                        $/hr
                      </label>
                      {dirty && (
                        <button
                          type="button"
                          className={buttonClass}
                          onClick={() =>
                            void patch(person.id, {
                              firstName: draft.firstName.trim(),
                              lastName: draft.lastName.trim(),
                              email: draft.email.trim() || null,
                              // Blank keeps the stored rate — Number('') would be 0.
                              ...(draft.payRate.trim() !== ''
                                ? { payRate: Number(draft.payRate) }
                                : {}),
                            })
                          }
                        >
                          Save
                        </button>
                      )}
                      <button
                        type="button"
                        className={`${buttonClass} ml-auto`}
                        disabled={isSelf}
                        onClick={() => void remove(person)}
                      >
                        Remove
                      </button>
                    </div>
                    <p className="font-mono text-xs text-white/40">
                      Shift preferences (hours target, shifts per week) are set on{' '}
                      <a
                        href="/admin/schedule/availability"
                        className="underline decoration-white/20 hover:text-white"
                      >
                        Schedule → Availability
                      </a>
                      .
                    </p>
                  </EditorSection>

                  <EditorSection title="Roles">
                    <RoleToggles
                      roles={{
                        isAdmin: person.is_admin,
                        isFounder: person.is_founder,
                        isShiftLead: person.is_shift_lead,
                        onCallEligible: person.on_call_eligible,
                        active: person.active,
                      }}
                      disabled={false}
                      lockAdmin={isSelf}
                      onChange={(key, value) => void patch(person.id, { [key]: value })}
                    />
                  </EditorSection>

                  <EditorSection title="Page access">
                    <PagePicker
                      pages={person.pages}
                      boards={boards}
                      disabled={false}
                      locked={isSelf ? [USERS_HREF] : []}
                      onChange={(next) => void patch(person.id, { pages: next })}
                    />
                  </EditorSection>

                  <EditorSection title="Stipends">
                    <PersonStipends
                      person={person}
                      stipends={stipends.filter((s) => s.staff_id === person.id)}
                      disabled={false}
                      onChanged={async () => {
                        // The hours report folds stipends into its cached
                        // schedule-board payload, so stipend edits drop it too.
                        // The fresh rows arrive behind the ones on screen.
                        dropScheduleCaches();
                        await reload();
                      }}
                    />
                  </EditorSection>
                </div>
              )}
            </li>
          );
        })}
        {visible.length === 0 && (
          <li className="px-3 py-4 font-mono text-xs text-white/40">
            {staff.length === 0 ? 'Nobody yet.' : 'Nobody matches.'}
          </li>
        )}
      </ul>

      {envUsers.length > 0 && (
        <div className="space-y-2">
          <h2 className="font-mono text-xs font-bold uppercase tracking-wide text-white/40">
            From env vars
          </h2>
          <p className="font-mono text-xs text-white/40">
            {envActive
              ? 'These come from ADMIN_EMAILS / STAFF_EMAILS and currently grant access (no admin exists here yet). Import them to manage access from this page instead.'
              : 'These are still listed in ADMIN_EMAILS / STAFF_EMAILS but no longer grant access — this page is the source of truth. Import anyone who should keep access; the env vars can be deleted from the deployment.'}
          </p>
          <ul className="space-y-2">
            {envUsers.map((u) => (
              <li
                key={u.email}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded border border-dashed border-white/15 bg-white/[0.02] px-3 py-2"
              >
                <span className={`font-medium ${envActive ? '' : 'text-white/50'}`}>{u.email}</span>
                <span className={chipClass}>{u.isAdmin ? 'admin_emails' : 'staff_emails'}</span>
                <span className="font-mono text-xs text-white/40">
                  {u.isAdmin
                    ? 'all pages'
                    : u.pages
                        .map((p) => ADMIN_TOOLS.find((t) => t.href === p)?.navLabel ?? p)
                        .join(', ')}
                </span>
                <button
                  type="button"
                  className={`${buttonClass} ml-auto`}
                  disabled={adding}
                  onClick={() => void importEnvUser(u)}
                >
                  Import
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
