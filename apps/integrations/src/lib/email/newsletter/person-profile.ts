// Everything we hold on one person of the Subscribers view: their place on the
// list, tags, segments and journeys, and every email in the send log with what
// Resend reported back about it. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { allRows } from '@/lib/all-rows';
import type { EmailSendRow, JourneyEnrollmentRow } from '@/lib/db';
import type { StepEventDto } from '@/lib/email/journeys/api-types';
import { describeReason } from '@/lib/email/journeys/reasons';
import { definitionSchema } from '@/lib/email/journeys/schema';
import { isEditableTemplateKey, TEMPLATE_CATALOG } from '@/lib/email/templates/catalog';
import type { PersonEmailDto, PersonEventDto, PersonProfileResponse } from './api-types';
import { findPerson, loadSegments } from './segments';
import { mayReadEmail } from './sent-email';

/** More than anyone scrolls through; under the 1000 a request returns. */
const HISTORY_MAX = 300;

type Send = Pick<
  EmailSendRow,
  | 'id'
  | 'member_id'
  | 'template'
  | 'journey_id'
  | 'subject'
  | 'error'
  | 'sent_at'
  | 'delivered_at'
  | 'opened_at'
  | 'clicked_at'
  | 'bounced_at'
> & { status: PersonEmailDto['status'] };

type Enrollment = Pick<
  JourneyEnrollmentRow,
  | 'id'
  | 'journey_id'
  | 'member_id'
  | 'status'
  | 'exit_reason'
  | 'enrolled_at'
  | 'ended_at'
  | 'current_step_key'
  | 'next_at'
> & {
  journey_step_events: {
    kind: StepEventDto['kind'];
    step_key: string | null;
    detail: string | null;
    created_at: string;
  }[];
};

/** What an email is called: its subject if the log has it, and where it came from. */
export function nameEmail(
  send: Pick<Send, 'template' | 'journey_id' | 'subject'>,
  journeyNames: ReadonlyMap<string, string>
): Pick<PersonEmailDto, 'title' | 'from'> {
  const from =
    send.template === 'newsletter'
      ? 'Newsletter'
      : send.journey_id
        ? (journeyNames.get(send.journey_id) ?? send.journey_id)
        : isEditableTemplateKey(send.template)
          ? TEMPLATE_CATALOG[send.template].label
          : send.template.replace(/-/g, ' ');
  return send.subject ? { title: send.subject, from } : { title: from, from: null };
}

/** Null when nobody on the list, or off it, has this address (in lower case). */
export async function loadPersonProfile(
  db: SupabaseClient,
  email: string,
  isAdmin: boolean
): Promise<
  | (Omit<PersonProfileResponse, 'guestHref' | 'findGuest' | 'canEdit'> & {
      memberId: number | null;
    })
  | null
> {
  const person = await findPerson(db, email);
  if (!person) return null;

  const [subscriber, segments, enrollments, journeys, history, sends] = await Promise.all([
    db.from('newsletter_subscribers').select('momence_tags, tags').eq('email', email).maybeSingle(),
    person.subscriberId ? segmentsOf(db, email) : [],
    db
      .from('journey_enrollments')
      .select(
        'id, journey_id, member_id, status, exit_reason, enrolled_at, ended_at, current_step_key, next_at, journey_step_events(kind, step_key, detail, created_at)'
      )
      .eq('email', email)
      .order('enrolled_at', { ascending: false })
      .order('created_at', { referencedTable: 'journey_step_events' }),
    db.from('journeys').select('id, name, definition'),
    db
      .from('newsletter_person_events')
      .select('id, at, kind, detail, actor')
      .eq('email', email)
      .order('at', { ascending: false })
      .order('id', { ascending: false })
      .limit(HISTORY_MAX + 1),
    allRows<Send>(() =>
      db
        .from('email_sends')
        .select(
          'id, member_id, template, journey_id, subject, status, error, sent_at, delivered_at, opened_at, clicked_at, bounced_at'
        )
        .eq('email', email)
        .order('sent_at', { ascending: false })
        .order('id')
    ),
  ]);
  const failed =
    subscriber.error ?? enrollments.error ?? journeys.error ?? history.error ?? sends.error;
  if (failed) throw new Error(`Could not read the profile: ${failed.message}`);

  const journeyNames = new Map(
    (journeys.data ?? []).map((row) => [row.id as string, row.name as string])
  );
  const enrolled = (enrollments.data ?? []) as Enrollment[];
  return {
    person,
    tags: (subscriber.data?.momence_tags as string[] | undefined) ?? [],
    ownTags: (subscriber.data?.tags as string[] | undefined) ?? [],
    segments,
    journeys: enrolled.map((row) => {
      const steps = stepNames(journeys.data?.find(({ id }) => id === row.journey_id)?.definition);
      const next = row.status === 'active' ? row.current_step_key : null;
      return {
        id: row.id,
        name: journeyNames.get(row.journey_id) ?? row.journey_id,
        status: row.status,
        exitReason: row.exit_reason ? describeReason(row.exit_reason) : null,
        enrolledAt: row.enrolled_at,
        endedAt: row.ended_at,
        steps: row.journey_step_events.map((event) => ({
          kind: event.kind,
          step: event.step_key && (steps.get(event.step_key) ?? event.step_key),
          detail: describeReason(event.detail),
          at: event.created_at,
        })),
        next: next && row.next_at ? { step: steps.get(next) ?? next, at: row.next_at } : null,
      };
    }),
    emails: sends.data.map((row) => ({
      id: row.id,
      ...nameEmail(row, journeyNames),
      status: row.status,
      error: row.error,
      sentAt: row.sent_at,
      deliveredAt: row.delivered_at,
      openedAt: row.opened_at,
      clickedAt: row.clicked_at,
      bouncedAt: row.bounced_at,
      viewable: row.status === 'sent' && mayReadEmail(row.template, isAdmin),
    })),
    history: ((history.data ?? []) as PersonEventDto[]).slice(0, HISTORY_MAX),
    historyCut: (history.data ?? []).length > HISTORY_MAX,
    memberId: [...sends.data, ...enrolled].find((row) => row.member_id !== null)?.member_id ?? null,
  };
}

/** What a journey's steps are called now, by key. One taken out since keeps its key. */
function stepNames(definition: unknown): Map<string, string> {
  const { data } = definitionSchema.safeParse(definition);
  return new Map((data?.steps ?? []).map((step) => [step.key, step.name || step.key]));
}

/** The segments someone on the list is in, by rule or by hand. */
async function segmentsOf(
  db: SupabaseClient,
  email: string
): Promise<PersonProfileResponse['segments']> {
  const all = await loadSegments(db);
  const inIt = await Promise.all(
    all.map(async ({ id }) => {
      const { data, error } = await db
        .rpc('newsletter_segment_members', { p_segment: id })
        .select('id')
        .eq('email', email);
      if (error) throw new Error(`Could not read the segment: ${error.message}`);
      return ((data ?? []) as unknown[]).length > 0;
    })
  );
  return all.filter((_, i) => inIt[i]).map(({ id, name }) => ({ id, name }));
}
