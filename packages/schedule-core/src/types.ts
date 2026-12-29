// Row shapes for the staff-scheduling tables (see the staff_scheduling and
// schedule_proposals migrations in apps/supabase). Dates are YYYY-MM-DD and
// times are local wall-clock 'HH:MM' / 'HH:MM:SS' strings — America/New_York,
// never UTC. Shared by apps/integrations (which re-exports them from lib/db)
// and apps/agents.

import type { AssignmentDuty } from "./duties";

/**
 * A person: one row covers both the scheduling roster and dashboard access
 * (the two used to be separate tables — see the merge migration). Managed from
 * /admin/users.
 */
export interface StaffRow {
	id: string;
	/** Full name. The database keeps it as "first_name last_name". */
	display_name: string;
	first_name: string;
	/** '' when none is known. */
	last_name: string;
	/**
	 * What the schedule and shift notes call them. Not a column: worked out
	 * from the whole roster when rows are read (integrations lib/staff/name).
	 */
	short_name?: string;
	/**
	 * Login email — the key a dashboard sign-in is matched against, for both
	 * "whose schedule is this" and "may they use the dashboard". Null until the
	 * person's email is confirmed.
	 */
	email: string | null;
	/**
	 * The auth.users row behind their dashboard login (Supabase Auth). Set
	 * when the person is added with dashboard access, or on first sign-in;
	 * null for roster-only people.
	 */
	user_id: string | null;
	is_founder: boolean;
	/**
	 * May anchor a shift. Anyone without this (and without is_founder) must be
	 * scheduled alongside a founder or a shift lead — the boards flag shifts
	 * whose whole crew is lead-less.
	 */
	is_shift_lead: boolean;
	/**
	 * May be named a shift's on-call person (ShiftRow.on_call_staff_id) —
	 * the founders today, possibly shift leads later. See on-call.ts.
	 */
	on_call_eligible: boolean;
	/** Available to be scheduled; false = off the roster, history preserved. */
	active: boolean;
	/** Dashboard: sees every admin page and manages people. */
	is_admin: boolean;
	/** Admin page hrefs / capability keys granted to a non-admin. */
	pages: string[];
	momence_member_id: number | null;
	/** Email of the admin who added them. */
	added_by: string | null;
	/**
	 * Secret for their personal shift calendar feed — the whole auth gate on
	 * /api/schedule/feed.ics, since calendar clients poll without cookies. Null
	 * until they first open the Subscribe panel. Only ever returned to its
	 * owner; redacted from every roster payload.
	 */
	calendar_token: string | null;
	/**
	 * Whether paydays (see payday.ts) ride along in their personal calendar
	 * feed as all-day events. Their own choice, from the Subscribe panel.
	 */
	calendar_payday: boolean;
	/**
	 * Hourly wage in dollars. Never null in the database (default 20; founders
	 * 0) — null here means "redacted": the API only ships the real value to
	 * admins and to the row's own person.
	 */
	pay_rate: number | null;
	/**
	 * Desired scheduled hours per week; null = no target set. Set on the
	 * schedule's Availability tab by the person or a schedule manager, and redacted
	 * (nulled) for viewers who are neither a schedule manager nor the owner.
	 */
	target_hours_per_week: number | null;
	/**
	 * Shifts-per-week preferences (one assignment = one shift); null = unset.
	 * min <= preferred <= max where set. The AI drafter aims at preferred,
	 * tries to reach min, and may not exceed max. Set and redacted like
	 * target_hours_per_week.
	 */
	min_shifts_per_week: number | null;
	preferred_shifts_per_week: number | null;
	max_shifts_per_week: number | null;
	/**
	 * Scheduling preferences in the person's own words ("1-2 mornings a
	 * month"); null = none. A soft preference for the AI drafter. Set and
	 * redacted like target_hours_per_week.
	 */
	scheduling_notes: string | null;
	/**
	 * Object key of their photo in the `staff-avatars` bucket; null = the
	 * initials badge. A new upload gets a new key, so it also busts caches.
	 */
	avatar_path: string | null;
	/** Palette key for the initials badge, picked at random per row. */
	avatar_color: string;
	created_at: string;
	updated_at: string;
}

export interface ShiftRow {
	id: string;
	shift_date: string;
	label: string;
	starts_at: string;
	ends_at: string;
	staff_needed: number;
	/**
	 * staff_needed was set by hand; the sync's staffing rules leave it alone
	 * (see staffing.ts). Optional until every reader selects it.
	 */
	staff_needed_manual?: boolean;
	/** Someone on it must be able to lead (leads.ts). Absent reads as true. */
	needs_shift_lead?: boolean;
	/** needs_shift_lead was set by hand; the sync leaves it alone. */
	needs_shift_lead_manual?: boolean;
	source: "momence" | "manual";
	momence_session_ids: Array<{ type: string; id: number | string }>;
	sync_locked: boolean;
	notes: string | null;
	status: "active" | "cancelled";
	/** Set when this row belongs (or belonged) to an agent draft batch. */
	proposal_id: string | null;
	/** Draft rows are only visible to the review UI until approved. */
	is_draft: boolean;
	/** Momence divergence the sync couldn't silently fix — needs admin eyes. */
	sync_flag: "sessions_cancelled" | "times_changed" | null;
	/**
	 * Momence shifts: the first session's start and the last session's end
	 * the window was padded around (null at a split cut, on manual shifts, and
	 * until the sync first records them). A new assignment's default hours
	 * count the arrive-before / leave-after settings from these — see
	 * defaultAssignmentWindow.
	 */
	sessions_start_at: string | null;
	sessions_end_at: string | null;
	/**
	 * Admin marked this shift set in stone ahead of the two-week horizon.
	 * Null follows the date rule (see horizon.ts isTentativeShift).
	 */
	confirmed_at: string | null;
	/**
	 * The person the crew calls for this shift; null = nobody yet. Filled by
	 * the board's Auto on-call action (planOnCall in on-call.ts) or by hand.
	 */
	on_call_staff_id: string | null;
	/**
	 * The on-call person was chosen by hand (nobody, when on_call_staff_id is
	 * null); the auto action leaves the shift alone.
	 */
	on_call_manual: boolean;
	created_at: string;
	updated_at: string;
}

export interface ShiftAssignmentRow {
	id: string;
	shift_id: string;
	staff_id: string;
	starts_at: string;
	ends_at: string;
	/**
	 * The jobs this person holds within those hours — set-up, the in-session
	 * roles (host, customer care), the break-down split. Empty means nobody
	 * assigned any. See
	 * DutyCatalog in duties.ts (the shift_duties table).
	 */
	duties: AssignmentDuty[];
	notes: string | null;
	proposal_id: string | null;
	is_draft: boolean;
	created_at: string;
	updated_at: string;
}

/**
 * An employee's ask to work a shift, decided by a schedule manager. Approval
 * creates the shift_assignments row; the request row stays as the paper
 * trail. Only one pending request per (shift, person).
 */
export interface ShiftRequestRow {
	id: string;
	shift_id: string;
	staff_id: string;
	status: "pending" | "approved" | "denied";
	/**
	 * The hours they asked to work, entered with the request. Null (both) on
	 * legacy rows — approval then falls back to the default hours.
	 */
	requested_starts_at: string | null;
	requested_ends_at: string | null;
	/** Optional message from the requester. */
	note: string | null;
	/** Dashboard email of the manager who decided; null while pending. */
	decided_by: string | null;
	decided_at: string | null;
	/** Optional reason from the manager, emailed to the requester. */
	decision_note: string | null;
	created_at: string;
	updated_at: string;
}

/**
 * An employee's ask to change their own arrive/leave times on a shift
 * they're assigned to (staying late, coming in early). The assignment keeps
 * its hours until a schedule manager approves; approval writes the requested
 * hours onto it. Only one pending request per assignment.
 */
export interface HoursChangeRequestRow {
	id: string;
	assignment_id: string;
	shift_id: string;
	staff_id: string;
	/** The assignment's hours when the ask was made. */
	from_starts_at: string;
	from_ends_at: string;
	/** The hours they're asking for. */
	requested_starts_at: string;
	requested_ends_at: string;
	status: "pending" | "approved" | "denied";
	/** Optional message from the requester. */
	note: string | null;
	/** Dashboard email of the manager who decided; null while pending. */
	decided_by: string | null;
	decided_at: string | null;
	/** Optional reason from the manager, emailed to the requester. */
	decision_note: string | null;
	created_at: string;
	updated_at: string;
}

/**
 * An employee's ask for a sub on a shift they're assigned to. Creating one
 * logs their hours as time off (time_off_id) and emails admins plus everyone
 * available that day; the requester keeps the assignment until a claim swaps
 * it to the claimer. The window and duties are copied from the
 * assignment at request time so the swap can recreate them.
 */
export interface SubRequestRow {
	id: string;
	shift_id: string;
	requester_staff_id: string;
	starts_at: string;
	ends_at: string;
	/** The assignment's duties, snapshotted so the claim can recreate them. */
	duties: AssignmentDuty[];
	/** The blackout entry created with the request; null if it was deleted. */
	time_off_id: string | null;
	status: "open" | "claimed" | "cancelled";
	claimed_by_staff_id: string | null;
	claimed_at: string | null;
	/** How many available people were emailed a claim link. */
	notified_count: number;
	/** Optional reason from the requester — manager-side only (redacted for teammates). */
	reason: string | null;
	/** They marked it an emergency (can't work it). Visible to everyone. */
	is_emergency: boolean;
	created_at: string;
	updated_at: string;
}

/**
 * A teammate's offer to swap shifts with someone who asked for a sub: the
 * offerer takes the requested shift, the requester takes the offerer's
 * `offered_shift_id`. The offerer's window and duties are snapshotted at
 * offer time so accepting can recreate them for the requester after the
 * original assignment row is deleted. Pending until the requester (or a
 * manager) decides, or the offerer withdraws; accepting also closes the
 * sub request as claimed by the offerer.
 */
export interface SubSwapOfferRow {
	id: string;
	sub_request_id: string;
	offerer_staff_id: string;
	offered_shift_id: string;
	starts_at: string;
	ends_at: string;
	/** The offerer's duties on the offered shift, snapshotted at offer time. */
	duties: AssignmentDuty[];
	/** Optional message to the requester — requester, offerer and managers only. */
	note: string | null;
	status: "pending" | "accepted" | "declined" | "withdrawn";
	decided_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface TimeOffRow {
	id: string;
	staff_id: string;
	kind: "range" | "recurring";
	start_date: string | null;
	end_date: string | null;
	/** 0 = Sunday .. 6 = Saturday (matches JS Date.getDay()). */
	days_of_week: number[];
	starts_at: string | null;
	ends_at: string | null;
	note: string | null;
	/** The person can't work this time (illness, family emergency). */
	is_emergency: boolean;
	created_by: "staff" | "admin";
	created_at: string;
	updated_at: string;
}

/**
 * A recurring weekly stipend: extra paid hours for off-schedule work
 * ("inventory & towel ordering, 1h/week"), priced at the person's pay_rate on
 * the hours report. Effective-dated by Monday week so editing or ending one
 * never rewrites weeks that were already paid out.
 */
export interface StaffStipendRow {
	id: string;
	staff_id: string;
	/** What the stipend is for, shown on the hours report. */
	label: string;
	hours_per_week: number;
	/** First Monday-start week this stipend pays (YYYY-MM-DD). */
	effective_from: string;
	/** Last Monday-start week this stipend pays; null = open-ended. */
	effective_until: string | null;
	created_at: string;
	updated_at: string;
}

/**
 * A one-off per-week replacement for a stipend's default hours — 0 means the
 * stipend was skipped that week. One row per (stipend, Monday week).
 */
export interface StipendOverrideRow {
	id: string;
	stipend_id: string;
	/** Monday of the overridden week (YYYY-MM-DD). */
	week_start: string;
	/** Replaces hours_per_week for this week. */
	hours: number;
	note: string | null;
	created_at: string;
	updated_at: string;
}

export interface ScheduleProposalRow {
	id: string;
	/** Monday of the drafted week. */
	week_start: string;
	status: "draft" | "approved" | "superseded" | "discarded";
	/** Agent's markdown summary shown on the board. */
	rationale: string | null;
	summary: Record<string, unknown>;
	source: "cron" | "manual";
	agent_session_id: string | null;
	decided_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface ScheduleDraftMessageRow {
	id: string;
	/** Eve session id of the drafting conversation; the thread key. */
	agent_session_id: string;
	/** Monday of the drafted week. */
	week_start: string;
	/** admin = a note sent to the agent; agent = the resulting rationale. */
	role: "admin" | "agent";
	content: string;
	/** For agent rows: the proposal that turn produced. */
	proposal_id: string | null;
	created_at: string;
}

/**
 * The single row of `schedule_agent_instructions` — the admin's standing
 * scheduling instructions, folded into the drafting agent's system prompt on
 * every run (see src/standing-instructions.ts).
 */
export interface ScheduleAgentInstructionsRow {
	/** Singleton guard: always true, so there is exactly one row. */
	id: boolean;
	/** The standing instructions; empty string when the admin has cleared them. */
	content: string;
	/** Dashboard email of the admin who last saved them; null for the seeded row. */
	updated_by: string | null;
	created_at: string;
	updated_at: string;
}
