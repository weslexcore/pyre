import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Service-role Supabase client for durable engine state (journey enrollments,
// the email send log, and the suppression list — see the email_marketing
// migration in apps/supabase). Server-side only: the service-role key bypasses
// RLS and must never reach a client bundle.
//
// Like getRedis()/getResend(), returns null when unconfigured so callers can
// degrade gracefully instead of crashing the webhook path.

export interface JourneyEnrollmentRow {
  id: string;
  journey_id: string;
  /** Null: not a Momence customer when they enrolled (a mailing-list sign-up); keyed on email. */
  member_id: number | null;
  email: string;
  /** Legacy position index — superseded by current_step_key, no longer written. */
  step: number;
  /** The step waiting to run; null once there is none left. */
  current_step_key: string | null;
  /** Re-entry run number (0 = first time through). */
  cycle: number;
  next_at: string | null;
  status: 'active' | 'completed' | 'exited';
  exit_reason: string | null;
  /** What step timing counts from (session end, or enrollment). */
  anchor_at: string | null;
  /** How they entered — see EnrollmentContext in lib/email/journeys/context.ts. */
  context: Record<string, unknown>;
  last_step_at: string | null;
  ended_at: string | null;
  enrolled_at: string;
  updated_at: string;
}

// A dashboard-built journey (/admin/journeys). `definition` is validated by
// lib/email/journeys/schema.ts on read and on every save.
export interface JourneyRow {
  id: string;
  name: string;
  enabled: boolean;
  test_mode: boolean;
  archived: boolean;
  revision: number;
  definition: unknown;
  /** The heading it sits under on /admin/journeys; null for the unnamed group. */
  section_id: string | null;
  /** Position within that group, lowest first (shared by everyone). */
  sort_order: number;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface JourneyRevisionRow {
  id: string;
  journey_id: string;
  revision: number;
  name: string;
  definition: unknown;
  edited_by: string | null;
  note: string | null;
  created_at: string;
}

/** A coded email's words (lib/email/templates); `content` is validated by the app. */
export interface EmailTemplateRow {
  key: string;
  subject: string;
  preheader: string;
  content: unknown;
  revision: number;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmailTemplateRevisionRow {
  id: string;
  template_key: string;
  revision: number;
  subject: string;
  preheader: string;
  content: unknown;
  edited_by: string | null;
  note: string | null;
  created_at: string;
}

/** A social post, menu, sign or card (lib/social); `files` and `sizes` are validated by the app. */
export interface SocialDesignRow {
  id: string;
  slug: string;
  kind: string;
  title: string;
  description: string;
  sizes: unknown;
  pages: number;
  files: unknown;
  template_slug: string | null;
  revision: number;
  created_by: string | null;
  updated_by: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SocialDesignRevisionRow {
  id: string;
  design_id: string;
  revision: number;
  title: string;
  sizes: unknown;
  pages: number;
  files: unknown;
  edited_by: string | null;
  note: string | null;
  created_at: string;
}

export interface EmailSendRow {
  id: string;
  email: string;
  member_id: number | null;
  template: string;
  kind: 'transactional' | 'marketing';
  journey_id: string | null;
  step_id: string | null;
  campaign: string | null;
  send_key: string | null;
  resend_id: string | null;
  status: 'sent' | 'skipped' | 'suppressed' | 'failed';
  error: string | null;
  subject: string | null;
  journey_revision: number | null;
  delivered_at: string | null;
  opened_at: string | null;
  clicked_at: string | null;
  bounced_at: string | null;
  sent_at: string;
}

// A reciprocal-discount partner. Managed from /admin/partners and read through
// the cached registry in lib/partner/registry.ts.
export interface PartnerRow {
  id: string;
  slug: string;
  name: string;
  tag_name: string;
  discount_percent: number;
  /** Everyone who receives the confirm/deny email; empty = not yet configured. */
  contact_emails: string[];
  /** Overrides the global PARTNER_CC_EMAIL when set. */
  cc_email: string | null;
  enabled: boolean;
  decision_expiry_days: number;
  reconciliation_enabled: boolean;
  /** What the partner gives Pyre members (the /perks flow); null = no member perk. */
  member_perk: string | null;
  notes: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PartnerVerificationRow {
  id: string;
  partner_slug: string;
  customer_first_name: string;
  customer_last_name: string;
  customer_email: string;
  partner_member_email: string | null;
  customer_phone: string | null;
  status: 'pending' | 'confirmed' | 'denied' | 'expired' | 'revoked';
  momence_member_id: number | null;
  decided_at: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
  /** null = partner link click, an email = admin action, 'cron' = expiry sweep. */
  decided_by: string | null;
  /** Partner contacts the request email actually reached; 0 = nobody. */
  notified_count: number;
  last_notified_at: string | null;
  created_at: string;
  updated_at: string;
}

// A Pyre member asking us to vouch for them at a partner (the /perks flow,
// lib/partner/member-verification.ts). Name and membership come from Momence
// at click time, never from the form.
export interface PartnerMemberVerificationRow {
  id: string;
  partner_slug: string;
  member_email: string;
  status: 'awaiting_confirmation' | 'verified' | 'not_member' | 'expired';
  momence_member_id: number | null;
  member_name: string | null;
  membership_name: string | null;
  membership_ends_at: string | null;
  /** Partner contacts the "membership is valid" email reached. */
  notified_count: number;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

// A referral tier: which Momence tag (and therefore which manually-created
// Price Rule) a given percent maps to. Managed from /admin/referrals.
export interface ReferralTierRow {
  percent: number;
  tag_name: string;
  enabled: boolean;
  created_at: string;
}

// A referrer — an individual member or a partner business — and their
// personalized code. Read through the cached registry in lib/referral/registry.ts.
export interface ReferrerRow {
  id: string;
  referrer_type: 'member' | 'partner';
  momence_member_id: number | null;
  partner_slug: string | null;
  email: string | null;
  display_name: string;
  code: string;
  discount_percent: number;
  enabled: boolean;
  notes: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReferralRedemptionRow {
  id: string;
  referrer_id: string;
  code: string;
  discount_percent: number;
  tag_name: string;
  friend_first_name: string;
  friend_last_name: string;
  friend_email: string;
  friend_momence_member_id: number | null;
  status: 'pending' | 'redeemed' | 'converted' | 'expired' | 'revoked';
  discount_tag_removed_at: string | null;
  converted_session_id: number | null;
  converted_session_booking_id: number | null;
  converted_at: string | null;
  cancelled_at: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
  /** null = system, an email = admin action, 'cron' = maintenance sweep. */
  decided_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReferralRewardRow {
  id: string;
  referrer_id: string;
  redemption_id: string;
  reward_tag_name: string;
  status: 'granted' | 'consumed' | 'expired' | 'revoked';
  granted_at: string;
  consumed_at: string | null;
  consumed_session_booking_id: number | null;
  reward_tag_removed_at: string | null;
  decided_by: string | null;
  created_at: string;
  updated_at: string;
}

// One chemical actually added to a tub with a water_tests entry. `grams` is
// what went in the water; `recommended_grams` is what the dosing chart said,
// so deviations stay auditable in the log.
export interface DoseRecord {
  chemical: string;
  grams: number;
  reason?: string;
  recommended_grams?: number;
}

// A cold plunge the water log tracks (/admin/water/plunges). Doses scale from
// the 120 gal charts by `gallons`.
export interface ColdPlungeRow {
  /** Permanent slug ("left", "garden-plunge"); water_tests.tub stores it. */
  id: string;
  name: string;
  gallons: number;
  /** Grams of oxidizer per weekly shock; null scales the chart amount by gallons. */
  shock_oxidizer_grams: number | null;
  sort_order: number;
  archived: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface WaterTestRow {
  id: string;
  /** The plunge (cold_plunges.id). */
  tub: string;
  entry_type: 'test' | 'shock' | 'refill' | 'filter';
  ta_ppm: number | null;
  ph: number | null;
  /** Free chlorine (FC) — the active sanitizer; the 1–3 ppm target. */
  free_chlorine_ppm: number | null;
  /** Combined chlorine (CC) — spent sanitizer; high CC means shock. */
  combined_chlorine_ppm: number | null;
  salt_ppm: number | null;
  test_method: 'strips' | 'digital_meter' | 'tf_pro_salt' | null;
  /** What was done to the cartridge; set only on a 'filter' entry. */
  filter_action: 'rinsed' | 'changed' | null;
  doses: DoseRecord[];
  notes: string | null;
  recorded_by: string;
  created_at: string;
  updated_at: string;
}

/** A bi-weekly pay period marked paid on the timesheet (no row = unpaid). */
export interface PayPeriodPaidRow {
  /** First Monday of the period (YYYY-MM-DD). */
  period_start: string;
  /** Lowercased email of whoever marked it paid. */
  paid_by: string;
  paid_at: string;
}

// Staff scheduling row types live in @pyre/schedule-core (shared with the
// agents app); re-exported here so app code keeps one import for row shapes.
export type {
  HoursChangeRequestRow,
  ScheduleDraftMessageRow,
  ScheduleProposalRow,
  ShiftAssignmentRow,
  ShiftRequestRow,
  ShiftRow,
  StaffRow,
  StaffStipendRow,
  StipendOverrideRow,
  SubRequestRow,
  SubSwapOfferRow,
  TimeOffRow,
} from '@pyre/schedule-core';

/**
 * Blank the personal calendar-feed secret before a roster row goes out in a
 * response. That token is the entire auth gate on someone's shift feed, so it
 * only ever travels back to its own owner (via /api/admin/calendar-feed) —
 * not to teammates and not to admins. Call this on every path that serializes
 * `staff` rows.
 */
export function redactCalendarToken<T extends { calendar_token?: string | null }>(row: T): T {
  return { ...row, calendar_token: null };
}

export interface EmailSuppressionRow {
  id: string;
  email: string;
  reason: 'unsubscribe' | 'complaint' | 'bounce' | 'momence' | 'manual';
  source: string | null;
  created_at: string;
}

// Delivery-gate overrides managed from /admin/email-templates and read through
// the cached gate in lib/email/dev-mode.ts. No row = env decides.
export interface EmailTemplateOverrideRow {
  template: string;
  live: boolean;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmailWhitelistRow {
  email: string;
  added_by: string | null;
  created_at: string;
}

// Raw Momence report-run results, one row per (report type, ET day), written
// by the business-report-sync cron job. raw_items is kept verbatim so
// normalization can be re-run without re-spending the API's report budget.
export interface MomenceReportSnapshotRow {
  id: string;
  report_type: string;
  snapshot_date: string;
  range_from: string;
  range_to: string;
  report_run_id: number | null;
  raw_items: unknown[];
  item_count: number;
  normalize_status: 'ok' | 'empty' | 'parse-partial';
  created_at: string;
}

// The normalized daily series lib/business/overview reads (ET calendar days).
export interface BusinessMetricRow {
  metric_date: string;
  metric: string;
  value: number;
  source_report_type: string;
  snapshot_date: string;
  updated_at: string;
}

// A standard operating procedure document on /admin/sops (see the sops
// migration). Access-tier semantics live in lib/sops/levels.ts.
export interface SopRow {
  id: string;
  slug: string;
  title: string;
  content_md: string;
  category: string;
  // Who may read and who may save, each as a set of roles plus a set of
  // individually named staff emails (see lib/sops/levels.ts). Roles are a set,
  // not a tier floor.
  view_roles: ('staff' | 'shift_lead' | 'admin')[];
  edit_roles: ('staff' | 'shift_lead' | 'admin')[];
  view_emails: string[];
  edit_emails: string[];
  sort_order: number;
  archived: boolean;
  current_version: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

// One save of an SOP: full snapshot + who/when + optional change note.
export interface SopVersionRow {
  id: string;
  sop_id: string;
  version: number;
  title: string;
  content_md: string;
  edited_by: string;
  change_note: string | null;
  /** The agent suggestion an admin approved to save this version, if any. */
  suggestion_id: string | null;
  created_at: string;
}

// Display order for SOP categories on /admin/sops (name matches the free-text
// sops.category; unranked categories sort last).
export interface SopCategoryRow {
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

// One execution of a checklist SOP (see the sop_runs migration): who
// started/ended it, when, against which document version.
export interface SopRunRow {
  id: string;
  sop_id: string;
  sop_version: number;
  task_count: number;
  status: 'in_progress' | 'completed' | 'abandoned';
  started_by: string;
  started_at: string;
  ended_by: string | null;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
}

// One resolved task item within a run — completed, or explicitly skipped —
// recording who resolved it and when. Un-resolving deletes the row.
export interface SopRunCheckRow {
  id: string;
  run_id: string;
  item_index: number;
  item_text: string;
  checked_by: string;
  checked_at: string;
  /** True when the item was skipped rather than completed. */
  skipped: boolean;
}

// One shift-lead note about how a shift went (see the shift_notes migration).
// Keyed by the shift's wall-clock date rather than a shifts row, so notes
// survive schedule resyncs and can cover days the board never held.
export interface ShiftNoteRow {
  id: string;
  /** YYYY-MM-DD, local wall-clock America/New_York. */
  note_date: string;
  body: string;
  author_email: string;
  /**
   * Only admins and the author see it; otherwise everyone who holds the page
   * does (lib/shift-notes/access). Notes written before sharing are all true.
   */
  admin_only: boolean;
  /** Session email of the last editor (author or admin); null until edited. */
  updated_by: string | null;
  /**
   * Triage state: open (untriaged), todo (follow-up owned), resolved. Set by
   * an admin, or by the classifier while no admin has (lib/shift-notes/triage).
   */
  status: ShiftNoteStatus;
  /** Admin who last set the status, and when; null while no admin has (the classifier leaves them null). */
  status_by: string | null;
  status_at: string | null;
  created_at: string;
  updated_at: string;
}

export type ShiftNoteStatus = 'open' | 'todo' | 'resolved';

// One entry in a shift note's activity thread: a comment (an admin
// responding in context, or the author replying back) or an event the app
// recorded — a status change, an edit, a classification. Private entries
// are admin-only (see lib/shift-notes/access).
export interface ShiftNoteReplyRow {
  id: string;
  note_id: string;
  /** What this entry is: a comment, or an event the app recorded. */
  kind: ShiftNoteActivityKind;
  /** The comment's text; '' on events. */
  body: string;
  /** Who wrote it; null on events the classifier wrote (never on a comment). */
  author_email: string | null;
  is_private: boolean;
  /** Event payload (see ShiftNoteActivityData); null on comments. */
  data: ShiftNoteActivityData | null;
  /** Session email of the last editor (reply author or admin); null until edited. */
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export type ShiftNoteActivityKind = 'comment' | 'status' | 'edit' | 'classification' | 'suggestion';

/** The edited fields of a note, as an edit event keeps them. */
export interface ShiftNoteEditValues {
  body?: string;
  note_date?: string;
  admin_only?: boolean;
}

/** The payload of an activity event, by kind (the jsonb `data` column). */
export interface ShiftNoteActivityData {
  /** status: the status before (absent on backfilled rows) and after. */
  from?: ShiftNoteStatus;
  to?: ShiftNoteStatus;
  /** status: set when the classifier triaged the note rather than an admin. */
  source?: 'classifier';
  /** edit: which of the note's fields changed. */
  fields?: Array<'body' | 'note_date' | 'admin_only'>;
  /** edit: those fields' values before and after (absent on edits recorded before this was kept). */
  before?: ShiftNoteEditValues;
  after?: ShiftNoteEditValues;
  /** classification: raw [{ type, probability }]; read it through readStoredSignals(). */
  signals?: unknown;
  model?: string | null;
  /** classification: the admin who asked for the run; absent when a write triggered it. */
  requested_by?: string;
  /** suggestion: which suggestion was decided, and how. */
  suggestion_id?: string;
  suggestion_kind?: string;
  action?: 'approved' | 'dismissed';
  /** suggestion: what approving it made, to link to. */
  result?: { type: string; id: string; href: string | null; label: string };
}

// A photo/video/document backing a shift note (see the shift-note media
// migration). Objects live in the private shift-note-media bucket and are
// served via signed URLs minted by /api/admin/shift-note-media.
export interface ShiftNoteAttachmentRow {
  id: string;
  /** Owning note; null while staged (uploaded from the composer before the note exists). */
  note_id: string | null;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: 'photo' | 'video' | 'document';
  uploaded_by: string;
  created_at: string;
}

// Agent suggestions (see the agent_suggestions migration and
// src/lib/suggestions): an AI agent's proposed action from a source record,
// applied only when an admin approves it.
export type AgentSuggestionKind =
  | 'board_card.create'
  | 'board_card.comment'
  | 'sop.edit'
  | 'sop.create'
  | 'shift_assignment.update'
  | 'inventory.count'
  | 'inventory.create'
  | 'inventory_order.receive'
  | 'message.create'
  | 'message.edit'
  | 'journey.create'
  | 'journey.edit'
  | 'newsletter.create'
  | 'newsletter.edit'
  | 'campaign.create'
  | 'campaign.edit'
  | 'email_template.edit';
export type AgentSuggestionStatus =
  | 'pending'
  | 'applying'
  | 'approved'
  | 'dismissed'
  | 'superseded';
export type AgentSuggestionSourceType = 'shift_note' | 'pyre_agent';
export type AgentSuggestionRunStatus = 'queued' | 'running' | 'done' | 'failed';

/** One pass of an agent over a source record. */
export interface AgentSuggestionRunRow {
  id: string;
  source_type: AgentSuggestionSourceType;
  source_id: string;
  source_hash: string;
  trigger: 'auto' | 'manual';
  requested_by: string | null;
  status: AgentSuggestionRunStatus;
  suggestion_count: number;
  agent_session_id: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * A board, inventory, schedule or memory change Pyre Agent proposed in a conversation
 * (/admin/ask), applied only when the asker presses Apply. See lib/pyre-agent.
 */
export interface PyreAgentActionRow {
  id: string;
  session_id: string;
  turn_id: string | null;
  asked_by: string;
  kind:
    | 'board.create'
    | 'board_card.create'
    | 'board_card.update'
    | 'board_card.comment'
    | 'goal_kpi.measure'
    | 'board_section.change'
    | 'inventory.update'
    | 'inventory.create'
    | 'inventory_order.create'
    | 'inventory_order.update'
    | 'inventory_order.receive'
    | 'schedule.review'
    | 'opening_hours.change'
    | 'schedule_shift.create'
    | 'schedule_crew.change'
    | 'schedule_request.decide'
    | 'schedule_availability.change'
    | 'memory.create'
    | 'memory.update'
    | 'memory.delete'
    | 'newsletter_section.change'
    | 'journey_section.change'
    | 'email_template_section.change'
    | 'email_template.create'
    | 'email_template.change'
    | 'subscriber.add'
    | 'subscriber.change'
    | 'subscriber.unsubscribe'
    | 'segment.create'
    | 'segment.change'
    | 'segment.remove';
  summary: string;
  details: string[];
  rationale: string;
  /** { steps: [{ method, path, body, resolveColumn? }] } — lib/pyre-agent/types ActionRequest. */
  request: Record<string, unknown>;
  status: 'pending' | 'applying' | 'applied' | 'dismissed';
  result_label: string | null;
  result_href: string | null;
  error: string | null;
  /** Applied as soon as it was proposed (the person's auto-approve). */
  auto_applied?: boolean;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
}

/** One proposed action. `payload` is the agent's original and never changes. */
export interface AgentSuggestionRow {
  id: string;
  run_id: string;
  position: number;
  kind: AgentSuggestionKind;
  status: AgentSuggestionStatus;
  source_type: AgentSuggestionSourceType;
  source_id: string;
  source_hash: string;
  payload: Record<string, unknown>;
  edited_payload: Record<string, unknown> | null;
  edited_by: string | null;
  edited_at: string | null;
  rationale: string;
  confidence: number | null;
  target_type:
    | 'board_card'
    | 'sop'
    | 'shift_assignment'
    | 'inventory_item'
    | 'inventory_order'
    | 'admin_message'
    | 'journey'
    | 'newsletter'
    | 'utm_campaign'
    | 'email_template'
    | null;
  /** A uuid for most target types; a journey id, a Redis campaign id or a template key for the email kinds. */
  target_id: string | null;
  result_type:
    | 'board_card'
    | 'board_event'
    | 'sop'
    | 'sop_version'
    | 'shift_assignment'
    | 'inventory_item'
    | 'inventory_order'
    | 'admin_message'
    | 'journey'
    | 'newsletter'
    | 'utm_campaign'
    | 'email_template'
    | null;
  /** A uuid for most result types; a journey id, a Redis campaign id or a template key for the email kinds. */
  result_id: string | null;
  applied_payload: Record<string, unknown> | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  error: string | null;
  agent_session_id: string | null;
  created_at: string;
  updated_at: string;
}

// What Jev (via pyre-agents) found in a record's text (see the
// content_classifications migration and src/lib/classify). One row per
// classified record; `signals` is validated against @pyre/signals-core.
export interface ContentClassificationRow {
  id: string;
  subject_type: string;
  subject_id: string;
  status: ContentClassificationStatus;
  /** Raw jsonb [{ type, probability }]; read it through readStoredSignals(). */
  signals: unknown;
  request_id: string;
  content_hash: string;
  /** Runs for this text so far (QStash retries and admin re-runs count). */
  attempts: number;
  /** The evaluation model that answered, e.g. typesafe-ai/jev. */
  model: string | null;
  error: string | null;
  requested_at: string;
  classified_at: string | null;
  created_at: string;
  updated_at: string;
}

export type ContentClassificationStatus = 'pending' | 'done' | 'failed';

// An admin-authored markdown message to staff (see the staff notifications
// migration). Audience semantics — roles as a set plus named people, admins
// always included — live in lib/messages/access.ts.
export interface AdminMessageRow {
  id: string;
  title: string;
  body_md: string;
  /** Session email of the admin who wrote it. */
  author_email: string;
  audience_roles: ('staff' | 'shift_lead' | 'admin')[];
  audience_emails: string[];
  /** Pinned messages sort first on /admin/messages. */
  pinned: boolean;
  /** Set when archived: hidden from staff, read-only. */
  archived_at: string | null;
  /** When it went out to its audience; null while it's a draft. */
  sent_at: string | null;
  /** Admins besides the author who may open and edit the draft; empty = private. */
  shared_with: string[];
  /** The audience is asked to acknowledge they've read it (admin_message_acks). */
  requires_ack: boolean;
  /** Session email of the last admin to edit it; null until edited. */
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

// A reusable starting point for an admin message (see the message templates
// migration). Placeholders in title/body are filled by lib/messages/templates.
export interface AdminMessageTemplateRow {
  id: string;
  /** What the picker calls it ("Weekly update"); unique ignoring case. */
  name: string;
  title: string;
  body_md: string;
  audience_roles: ('staff' | 'shift_lead' | 'admin')[];
  audience_emails: string[];
  pinned: boolean;
  /** A message started from it asks for acknowledgment. */
  requires_ack: boolean;
  /** Session email of the admin who made it. */
  created_by: string;
  /** Session email of the last admin to edit it; null until edited. */
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

// Someone confirming they read a message that requires it (see the
// admin message acknowledgments migration). One per person per message,
// and never taken back.
export interface AdminMessageAckRow {
  message_id: string;
  /** Session email (lowercased) of whoever acknowledged it. */
  email: string;
  acknowledged_at: string;
}

// One reply in a message's thread — anyone who can see the message may
// answer; editing and deleting is author-or-admin.
export interface AdminMessageReplyRow {
  id: string;
  message_id: string;
  body_md: string;
  author_email: string;
  /** Session email of the last editor (reply author or admin); null until edited. */
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export type NotificationKind =
  | 'admin_message'
  | 'message_reply'
  | 'mention'
  | 'sop_updated'
  | 'schedule_change'
  | 'shift_note_reply'
  | 'sub_request'
  | 'goal_activity'
  | 'agent_suggestion'
  | 'inventory_low'
  | 'agent_routine'
  | 'lost_found_claim'
  | 'agent_alert'
  | 'task_reminder';

// One row in one person's inbox (see the staff notifications migration).
// Written by the API routes that record the event; read/dismissed/expires
// drive the bell badge and the /admin/notifications list
// (lib/notifications/types.ts).
export interface StaffNotificationRow {
  id: string;
  /** Whose inbox (lowercased staff email). */
  recipient_email: string;
  kind: NotificationKind;
  title: string;
  /** Short plain-text detail; may be empty. */
  body: string;
  /** Where the row opens; null when the recipient can't open that page. */
  href: string | null;
  /** What produced it, e.g. 'shift' + shift id, 'admin_message' + message id. */
  source_type: string;
  source_id: string;
  /** Who caused it (session email); null for the Momence sync. */
  actor_email: string | null;
  read_at: string | null;
  /** Cleared from the inbox; implies read. */
  dismissed_at: string | null;
  /** Timely kinds fall away after this; null keeps the row until dismissed. */
  expires_at: string | null;
  created_at: string;
}

// One person's notification opt-outs (see the staff notification prefs
// migration). No row means every kind is delivered.
export interface StaffNotificationPrefsRow {
  user_email: string;
  /** Kinds this person has switched off (lib/notifications/types). */
  muted_kinds: NotificationKind[];
  /** Kinds kept in the inbox but not sent as push notifications. */
  push_muted_kinds: NotificationKind[];
  created_at: string;
  updated_at: string;
}

// One device a person turned push notifications on for (see the staff push
// notifications migration). Keyed by the push service endpoint.
export interface StaffPushSubscriptionRow {
  id: string;
  user_email: string;
  endpoint: string;
  /** The browser's P-256 public key, base64url. */
  p256dh: string;
  /** The browser's auth secret, base64url. */
  auth: string;
  device_label: string;
  last_success_at: string | null;
  last_failure_at: string | null;
  failure_count: number;
  created_at: string;
  updated_at: string;
}

// A bathhouse incident report (see the incidents migration). The taxonomy —
// categories, severities, areas, contributing factors — lives in
// lib/incidents/types.ts, which the table's check constraints mirror.
export interface IncidentRow {
  id: string;
  /** Human-quotable case number, generated by the database: INC-2026-0001. */
  reference: string;
  status: 'submitted' | 'under_review' | 'action_required' | 'resolved' | 'closed' | 'voided';
  category: string;
  severity: 'near_miss' | 'minor' | 'moderate' | 'severe' | 'critical';
  occurred_at: string;
  discovered_at: string | null;
  area: string;
  area_detail: string | null;
  /** AffectedPerson[] from lib/incidents/types.ts. */
  affected_people: unknown[];
  /** Witness[] from lib/incidents/types.ts. */
  witnesses: unknown[];
  staff_present: string[];
  description: string;
  immediate_actions: string;
  first_aid_given: boolean;
  first_aid_by: string | null;
  ems_called: boolean;
  ems_called_at: string | null;
  police_called: boolean;
  transported_to_hospital: boolean;
  treatment_refused: boolean;
  guest_left_premises: boolean | null;
  guest_informed_of_report: boolean | null;
  contributing_factors: string[];
  equipment_involved: string | null;
  sauna_temp_f: number | null;
  water_temp_f: number | null;
  follow_up_required: boolean;
  follow_up_notes: string | null;
  corrective_actions: string | null;
  resolution_notes: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  /** Session email of whoever filed it — never a value from the request body. */
  reported_by: string;
  reported_by_name: string | null;
  reported_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

// A photo, video, or document on an incident report. Objects live in the
// private incident-media bucket; storage_path is only ever exchanged for a
// short-lived signed URL by /api/admin/incident-media.
export interface IncidentAttachmentRow {
  id: string;
  incident_id: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: 'photo' | 'video' | 'document';
  caption: string | null;
  uploaded_by: string;
  created_at: string;
}

// One entry in an incident's append-only audit trail.
export interface IncidentEventRow {
  id: string;
  incident_id: string;
  action:
    | 'created'
    | 'updated'
    | 'status_changed'
    | 'note_added'
    | 'attachment_added'
    | 'attachment_removed'
    | 'notified';
  actor: string;
  detail: Record<string, unknown>;
  note: string | null;
  created_at: string;
}

// Something a guest left behind, logged from /admin/lost-found. `logged_by`
// and every other identity column are set by the route from the session,
// never from a request body. Unclaimed items are flagged for donation after
// 30 days; the flag is automatic, the donation never is.
export interface LostFoundItemRow {
  id: string;
  /** Human-quotable case number, generated by the database: LF-2026-0001. */
  reference: string;
  status:
    | 'unclaimed'
    | 'claim_pending'
    | 'claimed'
    | 'picked_up'
    | 'due_for_donation'
    | 'donated'
    | 'discarded';
  title: string;
  /** Distinguishing detail for staff to check at pickup — kept out of the guest email. */
  description: string | null;
  found_at: string;
  left_window_start: string;
  left_window_end: string;
  /** Momence sessions staff picked at log time. Pre-selected on the item page. */
  chosen_session_ids: string[];
  /** Where staff will find it: "front desk bin", "shelf B". Free text. */
  storage_location: string | null;
  owner_member_id: string | null;
  owner_name: string | null;
  owner_email: string | null;
  /**
   * The guest told us it's theirs — they reached out, or said so at the desk —
   * so there is nobody to ask. Weaker than claimed_by_*, which only the signed
   * claim link may write.
   */
  owner_confirmed: boolean;
  donate_after: string;
  claimed_by_email: string | null;
  claimed_by_name: string | null;
  claimed_at: string | null;
  picked_up_at: string | null;
  picked_up_by: string | null;
  picked_up_note: string | null;
  donated_at: string | null;
  donated_by: string | null;
  logged_by: string;
  logged_by_name: string | null;
  created_at: string;
  updated_at: string;
}

// A photo of a lost-and-found item. Objects live in the private
// lost-found-media bucket; storage_path is only ever exchanged for a
// short-lived signed URL by /api/admin/lost-found-media.
export interface LostFoundAttachmentRow {
  id: string;
  item_id: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: 'photo' | 'video' | 'document';
  uploaded_by: string;
  created_at: string;
}

// One person we asked about one item, and what they said. The claim link in
// the email carries this row's id (signed), so a click identifies the
// claimant without asking them to type anything.
export interface LostFoundNoticeRow {
  id: string;
  item_id: string;
  email: string;
  name: string | null;
  member_id: string | null;
  /** Which session put them in the building; null for a known-owner send. */
  session_id: string | null;
  session_name: string | null;
  session_starts_at: string | null;
  sent_at: string;
  responded_at: string | null;
  response: 'claimed' | 'not_mine' | null;
}

// One entry in an item's append-only audit trail.
export interface LostFoundEventRow {
  id: string;
  item_id: string;
  action:
    | 'created'
    | 'updated'
    | 'status_changed'
    | 'attachment_added'
    | 'attachment_removed'
    | 'notified'
    | 'claim_received'
    | 'picked_up'
    | 'donated'
    | 'discarded'
    | 'donation_due';
  /** Session email, 'cron' for the sweep, or 'guest' for a claim-link click. */
  actor: string;
  detail: Record<string, unknown>;
  note: string | null;
  created_at: string;
}

// A question on a guest profile, configured from /admin/guests/fields (see
// the guest_profiles migration). Answers on guest_profiles.field_values are
// keyed by `key`, which is permanent; everything else here can change.
export interface GuestProfileFieldRow {
  key: string;
  label: string;
  kind: 'text' | 'number' | 'yes_no' | 'choice' | 'multi_choice';
  /** Offered answers for choice / multi_choice; empty for other kinds. */
  options: string[];
  /** Heading the field sits under on the profile. */
  section: string;
  hint: string | null;
  /** Surfaced next to the guest's name on the session roster. */
  show_on_roster: boolean;
  sort_order: number;
  /** No longer asked, but existing answers still read back. */
  archived: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

/** One answer: shape depends on the field's kind (see GuestProfileFieldRow). */
export type GuestFieldValue = string | number | boolean | string[];

// What staff know about one Momence member (see the guest_profiles
// migration). Momence stays the source of truth for the account; name and
// email here are cached display copies so the list can be searched offline.
export interface GuestProfileRow {
  id: string;
  momence_member_id: string;
  email: string | null;
  name: string | null;
  /** The one line to read before greeting them; shown on the roster. */
  summary: string | null;
  /** Field key -> answer, validated against guest_profile_fields on write. */
  field_values: Record<string, GuestFieldValue>;
  /** Session emails, set by the route — never from a request body. */
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

// A dated observation about a guest, appended by whoever noticed it.
export interface GuestProfileNoteRow {
  id: string;
  profile_id: string;
  body: string;
  author_email: string;
  created_at: string;
  updated_at: string;
}

// When a guest checked in (and out), which Momence doesn't keep (see the
// guest_floor_checkins migrations and lib/guests/floor.ts, behind
// /admin/guests/check-ins). One row per Momence booking.
export interface GuestFloorCheckinRow {
  booking_id: string;
  session_id: string;
  member_id: string | null;
  checked_in_at: string;
  /** Null = the session's own length. */
  session_minutes: number | null;
  /** Check-ins marked done, keyed by the floor.checkpoints id. */
  checkpoints_done: Record<string, { at: string; by: string }>;
  /** The cancelled booking this guest moved from, when this row carries a move. */
  moved_from_booking_id: string | null;
  moved_from_session_id: string | null;
  /** When staff checked them out; null = still in. Momence keeps no check-out. */
  checked_out_at: string | null;
  checked_out_by: string | null;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

// One configured schedule-lint rule (see the schedule_lint_rules migration
// and lib/schedule-lint/registry.ts). Built-in rules are rows keyed by their
// kind, present only once an admin has changed something; custom rules are
// uuid-keyed instances of a custom kind.
export interface ScheduleLintRuleRow {
  id: string;
  kind: string;
  label: string;
  enabled: boolean;
  params: Record<string, unknown>;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

// One resolved schedule-lint finding (see the schedule_lint_resolutions
// migration). Keyed by the finding's own key; `summary` is what the finding
// said when it was resolved, kept because the session behind it may be gone.
export interface ScheduleLintResolutionRow {
  key: string;
  rule_id: string;
  summary: string;
  note: string | null;
  resolved_by: string | null;
  created_at: string;
  last_seen_at: string;
}

// OAuth tokens for a connected QuickBooks Online company (see the
// quickbooks_tokens migration and lib/quickbooks). Refresh tokens rotate on
// every refresh, so this row is rewritten each time; service-role only —
// tokens never travel to a browser.
export interface QuickBooksTokenRow {
  realm_id: string;
  access_token: string;
  refresh_token: string;
  access_token_expires_at: string;
  refresh_token_expires_at: string;
  environment: 'sandbox' | 'production';
  connected_by: string | null;
  created_at: string;
  updated_at: string;
}

// An admin-entered operating cost, from /admin/settings (see the business_costs
// migration). `amount` means dollars-per-cadence, total dollars, dollars per
// open hour, or a percent of revenue depending on `kind`; the amortization
// math lives in lib/business/costs.ts.
export interface BusinessCostRow {
  id: string;
  name: string;
  category: 'rent' | 'software' | 'supplies' | 'services' | 'fees' | 'other';
  kind: 'recurring' | 'one_off' | 'per_open_hour' | 'percent_of_revenue';
  amount: number;
  cadence: 'weekly' | 'biweekly' | 'monthly' | 'yearly' | null;
  monthly_cap: number | null;
  incurred_on: string | null;
  effective_from: string | null;
  effective_to: string | null;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

// Goals, KPIs, and the boards that serve them (/admin/boards and the pages
// under it). Hand-written mirrors of the goals_boards migration; the
// pure logic that reads them lives in lib/goals/* and lib/boards/*.

export type GoalStatus = 'planned' | 'active' | 'completed' | 'dropped';

/**
 * A goal: what we are trying to achieve, judged by its KPIs and advanced by
 * the cards filed under it. `parent_id` nests one level and no further (the
 * route enforces it). `completed_at` is only ever set by a person deciding
 * the goal was met — never by a task counter.
 */
export interface GoalRow {
  id: string;
  parent_id: string | null;
  title: string;
  description_md: string;
  status: GoalStatus;
  owner_email: string | null;
  area: string | null;
  /** First time it went active; never overwritten. */
  started_at: string | null;
  /** YYYY-MM-DD. */
  target_date: string | null;
  sort_order: number;
  completed_at: string | null;
  completed_by: string | null;
  /** What was true when it was called met. */
  completion_note: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export type KpiDirection = 'at_least' | 'at_most';

/** One number a goal is judged on. `current_value` is null until measured. */
export interface GoalKpiRow {
  id: string;
  goal_id: string;
  name: string;
  unit: string | null;
  direction: KpiDirection;
  start_value: number | null;
  target_value: number;
  current_value: number | null;
  /** Always 'manual' today; reserved for live sources (momence:*, posthog:*). */
  source: 'manual';
  measured_at: string | null;
  measured_by: string | null;
  sort_order: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * A column layout with a name — the task board, or a lead pipeline — and
 * the goal it serves. Every card on the board is filed under `goal_id`.
 */
export interface BoardRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  /** What one card is called here — 'task', 'lead'. */
  card_noun: string;
  include_in_all_tasks: boolean;
  /** Who a new card is put on when whoever made it named nobody. */
  default_assignee_emails: string[];
  /** Whether cards here put their due_date on the calendar, as an all-day entry. */
  due_on_calendar: boolean;
  /** With default_due_unit, how long after it is made a new card is due; null leaves it undated. */
  default_due_every: number | null;
  /** hour, day, week, or month (lib/boards/default-due.ts). */
  default_due_unit: 'hour' | 'day' | 'week' | 'month' | null;
  /** The goal this board serves, judged by its KPIs; null for a plain list. */
  goal_id: string | null;
  /** The index heading this board sits under; null for the unnamed group last. */
  section_id: string | null;
  sort_order: number;
  archived: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

/** A heading on the boards index, with its position. */
export interface BoardSectionRow {
  id: string;
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export type BoardColumnKind = 'open' | 'done' | 'dropped';

export interface BoardColumnRow {
  id: string;
  board_id: string;
  key: string;
  label: string;
  kind: BoardColumnKind;
  /** Who a card moving in here is handed to; [] leaves its assignees alone. */
  assignee_emails: string[];
  /** A card moving in here is unassigned from everyone (only with no assignee_emails). */
  clears_assignees: boolean;
  sort_order: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * A saved view of a board: its cards grouped by a built-in or one of its
 * fields. Shared by everyone who can open the board.
 */
export interface BoardViewRow {
  id: string;
  board_id: string;
  name: string;
  group_by: 'column' | 'assignee' | 'due_date' | 'created_at' | 'field';
  /** board_fields.key when group_by is 'field'; may name a field since deleted. */
  group_field_key: string | null;
  /** How a date grouping buckets; null when the grouping is not a date. */
  date_unit: 'day' | 'week' | 'month' | 'year' | null;
  layout: 'sections' | 'lanes';
  /** manual, due_date, title, created_at, or field:<key>. */
  sort_by: string;
  hide_finished: boolean;
  show_empty: boolean;
  /** Whether each card's row names its column; off shows neither name nor dot. */
  show_status: boolean;
  sort_order: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export type BoardFieldKind =
  | 'text'
  /** Text with room to breathe: paragraphs, wrapped, in a box that can be dragged taller. */
  | 'long_text'
  /** A line of text that has to be an address, stored lowercased. */
  | 'email'
  /** A phone number, stored as +<country><number> with nothing else in it. */
  | 'phone'
  | 'number'
  | 'yes_no'
  | 'choice'
  | 'multi_choice'
  | 'date'
  /** A day and an optional time, venue-local: 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' — one, or a list. */
  | 'datetime'
  | 'time'
  /** A start and an end, stored as a two-element ['HH:MM', 'HH:MM'] array. */
  | 'time_range'
  /** One to many attachments, stored as an array of board_attachments ids. */
  | 'files'
  /** Cards on another board (or this one); the links live in board_card_links. */
  | 'card_link'
  /** A list of items to complete or skip, stored as a ChecklistAnswer. */
  | 'checklist';

/** A per-board question. `board_cards.properties` is keyed by `key`. */
export interface BoardFieldRow {
  id: string;
  board_id: string;
  key: string;
  label: string;
  kind: BoardFieldKind;
  options: string[];
  hint: string | null;
  show_on_card: boolean;
  /** Include the field label beside its value on cards. */
  show_label_on_card: boolean;
  /** Only meaningful for kinds 'date' and 'datetime': this answer is an entry on the calendar. */
  show_on_calendar: boolean;
  /** A time/time_range field key on the same board that times this date; null is all day. */
  calendar_time_key: string | null;
  /** Only meaningful for kind 'card_link': the board whose cards answer it; null once deleted. */
  link_board_id: string | null;
  /** Only meaningful for kind 'card_link': column keys a card may be picked from; empty is any. */
  link_columns: string[];
  /** Only meaningful for kind 'card_link': more than one card may be linked. */
  link_multiple: boolean;
  /** Only meaningful for kind 'card_link': the field on the other board showing the far end. */
  link_inverse_field_id: string | null;
  /** Only meaningful for kind 'checklist': the default list, as markdown. */
  checklist_md: string;
  /** Only meaningful for kind 'checklist': the column key a finished card moves to; null stays put. */
  checklist_done_column: string | null;
  sort_order: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * One link answering a `card_link` field (see the board_card_links
 * migration). Stored under the primary half of a two-way pair; the inverse
 * field reads it with from/to swapped.
 */
export interface BoardCardLinkRow {
  id: string;
  field_id: string;
  from_card_id: string;
  to_card_id: string;
  created_by: string;
  created_at: string;
}

/** One resolved item of a card's checklist (lib/boards/checklist.ts). */
export interface ChecklistAnswerCheck {
  /** The item's index among the list's task items. */
  i: number;
  /** The item's text when it was resolved, so an edited list can find it again. */
  t: string;
  /** Skipped rather than completed. */
  s: boolean;
  /** Session email of whoever resolved it; stamped by the route. */
  by: string;
  /** When, ISO; stamped by the route. */
  at: string;
}

/** A card's answer to a checklist field: its own copy of the list, and what is resolved. */
export interface ChecklistAnswer {
  md: string;
  checks: ChecklistAnswerCheck[];
}

/** A stored answer to one board field. */
export type BoardFieldValue = string | number | boolean | string[] | ChecklistAnswer;

/**
 * One file answering a board's `files` field (see the board_field_files
 * migration). The card's answer lists ids; this is what an id names.
 */
export interface BoardAttachmentRow {
  id: string;
  board_id: string;
  /** Owning card; null while staged (uploaded before the answer naming it was saved). */
  card_id: string | null;
  /** The board_fields.key this answers; null for a file posted with a comment. */
  field_key: string | null;
  /** The comment (board_events) this was posted with; null while staged and for a field's files. */
  event_id: string | null;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: 'photo' | 'video' | 'document';
  /** Session email, or 'form' for a public submission. */
  uploaded_by: string;
  created_at: string;
}

/** One task or lead. */
/** How a card's reminder reaches people. */
export type ReminderChannel = 'notification' | 'email';

/** A quick pick somebody added to the reminder picker (lib/boards/reminder-presets). */
export interface BoardReminderPresetRow {
  id: string;
  user_email: string;
  amount: number;
  unit: 'minute' | 'hour' | 'day' | 'week';
  /** 'HH:MM', Eastern; null for minutes and hours. */
  at_time: string | null;
  created_at: string;
}

export interface BoardCardRow {
  id: string;
  board_id: string;
  column_id: string;
  goal_id: string | null;
  title: string;
  notes_md: string;
  /** Everyone the card is on, lowercased, in the order they were added. */
  assignee_emails: string[];
  /** YYYY-MM-DD. */
  due_date: string | null;
  /** With repeat_unit: finishing the card sends it back to do again, due this much later. */
  repeat_every: number | null;
  repeat_unit: 'day' | 'week' | 'month' | 'year' | null;
  /** Why it is stuck, while it stays in progress. */
  waiting_on: string | null;
  /** When the card's reminder goes off (lib/boards/reminders); null for none. */
  remind_at: string | null;
  /** How the reminder reaches people: the inbox and push, and/or email. */
  remind_channels: ReminderChannel[];
  /** Who hears the reminder, lowercased. */
  remind_emails: string[];
  /** Who set the reminder. */
  remind_set_by: string | null;
  /** When it went off (or was settled for a finished card); null while waiting. */
  reminded_at: string | null;
  area: string | null;
  sort_order: number;
  properties: Record<string, BoardFieldValue>;
  /**
   * manual: made in the admin. intake: the intake endpoint. form: the board's
   * own form. suggestion: an admin approved an agent's suggestion.
   */
  source: 'manual' | 'intake' | 'form' | 'suggestion';
  external_ref: string | null;
  /** The agent suggestion this card was approved from (source = suggestion). */
  suggestion_id: string | null;
  completed_at: string | null;
  completed_by: string | null;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export type BoardFormAccess = 'public' | 'admin';
export type BoardFormLayout = 'single' | 'stepped';
export type BoardFormTitleMode = 'ask' | 'template';

/** The card's own columns a form may ask for, beside the board's fields. */
export type BoardFormBuiltin = 'title' | 'notes' | 'due_date';

/**
 * One question on a board's form: a pointer at a board field (by key) or at
 * a builtin, with the form's own label and hint over the field's when set.
 */
export interface BoardFormQuestion {
  kind: 'field' | 'builtin';
  key: string;
  label: string | null;
  hint: string | null;
  required: boolean;
  /** For a date field: the form takes more than one date. Absent or false is one. */
  multiple?: boolean;
  /** For a date field: a date already gone is refused. Absent or false takes any. */
  future?: boolean;
}

/** The one form a board puts in front of people. Mirrors the board_forms migration. */
/** One SOP linked to one board (board_sops); many-to-many both ways. */
export interface BoardSopRow {
  board_id: string;
  sop_id: string;
  sort_order: number;
  created_by: string | null;
  created_at: string;
}

export interface BoardFormRow {
  id: string;
  board_id: string;
  enabled: boolean;
  /** The heading on the form page; blank means the board's name. */
  title: string;
  access: BoardFormAccess;
  layout: BoardFormLayout;
  title_mode: BoardFormTitleMode;
  /** Text with {field_key} placeholders, used when title_mode is 'template'. */
  title_template: string;
  intro: string;
  confirmation: string;
  submit_label: string;
  /** Object key in the board-form-media bucket of the image behind the form; null for none. */
  background_path: string | null;
  /** Roster addresses a submission wakes; empty means everyone who can view the board. */
  notify_emails: string[];
  /** Whether the thank-you celebrates with confetti. */
  confetti: boolean;
  /** Where the button under the thank-you goes; blank means the home page. */
  done_href: string;
  /** What that button says; blank means a label naming where it goes. */
  done_label: string;
  questions: BoardFormQuestion[];
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export type BoardEventAction =
  | 'created'
  | 'updated'
  | 'status_changed'
  | 'assigned'
  | 'due_changed'
  | 'moved'
  | 'kpi_updated'
  | 'completed'
  | 'comment'
  /** A card_link answer gained a card; logged on both cards. */
  | 'linked'
  | 'unlinked';

/** One line of the trail. Exactly one of goal_id / card_id is set. */
export interface BoardEventRow {
  id: string;
  goal_id: string | null;
  card_id: string | null;
  action: BoardEventAction;
  actor: string;
  detail: Record<string, unknown>;
  note: string | null;
  created_at: string;
}

let client: SupabaseClient | null | undefined;

export function getDb(): SupabaseClient | null {
  if (client !== undefined) return client;

  const url = import.meta.env.SUPABASE_URL;
  // Prefer the revocable sb_secret_* key; SUPABASE_SERVICE_ROLE_KEY is the
  // legacy fallback until it's removed from the environment.
  const secretKey =
    import.meta.env.SUPABASE_SECRET_KEY ?? import.meta.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !secretKey) {
    console.warn('[DB] Supabase not configured (SUPABASE_URL / SUPABASE_SECRET_KEY)');
    client = null;
    return client;
  }

  client = createClient(url, secretKey, {
    // passkey: auth.admin.passkey lists a person's passkeys (lib/auth/passkey.ts).
    auth: { persistSession: false, autoRefreshToken: false, experimental: { passkey: true } },
  });
  return client;
}
