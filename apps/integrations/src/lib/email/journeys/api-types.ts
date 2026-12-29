import type { EmailSection } from '@/lib/email/sections';
import type { JourneyDefinition } from './schema';

// Shapes the /api/admin/journeys routes return — shared by the routes and the
// admin islands. Client-bundle-safe (types only).

export interface JourneyStatsDto {
  active: number;
  completed: number;
  exited: number;
  sent30d: number;
  delivered30d: number;
  opened30d: number;
  clicked30d: number;
}

export interface JourneySummaryDto {
  id: string;
  name: string;
  enabled: boolean;
  testMode: boolean;
  archived: boolean;
  revision: number;
  /** The section it is filed under; null for the unnamed group. */
  sectionId: string | null;
  sortOrder: number;
  updatedAt: string;
  updatedBy: string | null;
  /** Null when the stored definition no longer validates. */
  definition: JourneyDefinition | null;
  definitionError: string | null;
  stats: JourneyStatsDto;
}

export interface JourneyListResponse {
  journeys: JourneySummaryDto[];
  sections: EmailSection[];
  /** False when the shared `journey` template is gated — block emails only reach the whitelist. */
  journeyTemplateLive: boolean;
}

export interface JourneyRevisionDto {
  revision: number;
  name: string;
  definition: unknown;
  editedBy: string | null;
  note: string | null;
  createdAt: string;
}

export interface JourneyDetailResponse {
  journey: JourneySummaryDto;
  revisions: JourneyRevisionDto[];
  /** Momence tag names (lowercased), for suggestions. */
  tags: string[];
  /** Tags the journey names that Momence doesn't have; null = couldn't check. */
  missingTags: string[] | null;
  journeyTemplateLive: boolean;
  /** The signed-in admin, the default test-send recipient. */
  viewerEmail: string;
  whitelist: string[];
  /** Campaigns-tool campaigns a journey's links can report into. */
  campaigns: { id: string; slug: string; name: string; archived: boolean }[];
}

export interface EnrollmentSendDto {
  stepId: string | null;
  subject: string | null;
  status: string;
  sentAt: string;
  deliveredAt: string | null;
  openedAt: string | null;
  clickedAt: string | null;
  bouncedAt: string | null;
  error: string | null;
}

export interface EnrollmentDto {
  id: string;
  /** Null: enrolled by email, not a Momence customer at the time (a mailing-list sign-up). */
  memberId: number | null;
  email: string;
  status: 'active' | 'completed' | 'exited';
  cycle: number;
  currentStepKey: string | null;
  nextAt: string | null;
  exitReason: string | null;
  enrolledAt: string;
  endedAt: string | null;
  sends: EnrollmentSendDto[];
  /** What happened at each step, oldest first. */
  events: StepEventDto[];
  /** Whitelisted address: the test controls (run now, move, restart) apply. */
  testable: boolean;
}

export interface StepEventDto {
  kind:
    | 'enrolled'
    | 'sent'
    | 'skipped'
    | 'deferred'
    | 'exited'
    | 'completed'
    | 'moved'
    | 'restarted'
    | 'not-enrolled';
  stepKey: string | null;
  /** In words (see lib/email/journeys/reasons.ts). */
  detail: string;
  at: string;
}

/** Someone a purchase, booking or sign-up handed to the journey that it did not enroll. */
export interface NotEnrolledDto {
  /** Null for a sign-up who is not a Momence customer. */
  memberId: number | null;
  email: string;
  /** In words (see lib/email/journeys/reasons.ts). */
  reason: string;
  at: string;
}

export interface EnrollmentsResponse {
  enrollments: EnrollmentDto[];
  counts: { active: number; completed: number; exited: number };
  truncated: boolean;
  /** The newest refusals (last 50), newest first; narrowed by the email search like enrollments. */
  notEnrolled: NotEnrolledDto[];
}

export interface PreviewResponse {
  subject: string;
  html: string;
  missing: string[];
  /** Events the email would go out without, and why. */
  eventProblems: string[];
  values: Record<string, string>;
}

export interface AudienceResponse {
  kind: 'sweep' | 'event' | 'manual';
  scanned: number;
  totalCandidates: number;
  /** Matched the audience settings (days away, visits, tags). */
  inAudience: number;
  /** Of those, how many had the enroll conditions checked, and how many passed. */
  checked: number;
  passed: number;
  /** Estimated enrollments right now. */
  estimated: number;
  sample: string[];
  /** The scan hit its page limit before the end of the list. */
  partial: boolean;
}

// --- Performance tab (/api/admin/journeys/[id]/performance) ---

export interface StepPerformance {
  key: string;
  name: string;
  archived: boolean;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  skipped: number;
  /** Most common skip reasons, in words, with counts. */
  skipReasons: { reason: string; count: number }[];
}

export interface JourneyPerformanceResponse {
  days: number;
  entered: number;
  finished: number;
  left: number;
  /** In the journey right now (any start date). */
  active: number;
  leaveReasons: { reason: string; count: number }[];
  /** People a purchase or booking handed to the journey that it did not enroll, in this period. */
  turnedAway: number;
  turnedAwayReasons: { reason: string; count: number }[];
  totals: { sent: number; delivered: number; opened: number; clicked: number; bounced: number };
  steps: StepPerformance[];
  /** The step log only exists from when it shipped; skip counts before then are unknown. */
  stepLogSince: string | null;
}
