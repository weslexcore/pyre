// Someone's profile, opened from their row in the Subscribers table: what we
// hold on them, which an admin can edit, and every email they were sent with
// what became of it.

import { type ReactNode, useId, useState } from 'react';
import { EditIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { InfoTip } from '@/components/admin/InfoTip';
import { badgeClass, sectionHeading } from '@/components/admin/journeys/journeyUi';
import { SideDrawer } from '@/components/admin/SideDrawer';
import { iconButtonClass } from '@/components/admin/ui';
import { formatPhone, phoneOf } from '@/lib/boards/validate';
import { useCachedJson } from '@/lib/client/cachedJson';
import type {
  PersonDto,
  PersonJourneyDto,
  PersonProfileResponse,
} from '@/lib/email/newsletter/api-types';
import { sourceLabel } from '@/lib/email/newsletter/segment-rules';
import { EmailTimeline } from './EmailTimeline';
import { PersonForm } from './PersonForm';
import { fmtDay, howTheyLeft, STATUS_LABELS } from './person';

const JOURNEY_LABELS: Record<PersonJourneyDto['status'], string> = {
  active: 'In it now',
  completed: 'Finished',
  exited: 'Left early',
};

export function PersonPanel({
  person: row,
  onSaved,
  onClose,
}: {
  /** As the table has them, shown until the rest has loaded. */
  person: PersonDto;
  /** Their details were edited, so the table is out of date. */
  onSaved: () => void;
  onClose: () => void;
}) {
  const headingId = useId();
  const [editing, setEditing] = useState(false);
  const { data, error, reload } = useCachedJson<PersonProfileResponse>(
    `/api/admin/subscribers/person?email=${encodeURIComponent(row.email)}`,
    { freshMs: 0 }
  );
  const person = data?.person ?? row;
  const name = [person.firstName, person.lastName].filter(Boolean).join(' ');

  return (
    <SideDrawer
      title={name || person.email}
      meta={
        <>
          <span className={badgeClass(person.status === 'subscribed' ? 'on' : 'warn')}>
            {STATUS_LABELS[person.status]}
          </span>
          {person.status !== 'subscribed' && (
            <span className="text-xs text-white/45">{howTheyLeft(person)}</span>
          )}
          {data?.guestHref && (
            <a href={data.guestHref} className="text-xs text-white/55 underline hover:text-white">
              Guest profile
            </a>
          )}
        </>
      }
      actions={
        data?.canEdit &&
        !editing && (
          <button
            type="button"
            aria-label="Edit details"
            title="Edit details"
            className={iconButtonClass}
            onClick={() => setEditing(true)}
          >
            <EditIcon />
          </button>
        )
      }
      canClose={() => {
        // Escape leaves the form first.
        if (editing) setEditing(false);
        return !editing;
      }}
      onClose={onClose}
    >
      <div className="flex flex-col gap-5">
        {editing && (
          <PersonForm
            person={person}
            onCancel={() => setEditing(false)}
            onSaved={async () => {
              onSaved();
              await reload();
              setEditing(false);
            }}
          />
        )}
        <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
          <Detail label="Email">
            <a href={`mailto:${person.email}`} className="hover:underline">
              {person.email}
            </a>
          </Detail>
          {!editing && (
            <Detail label="Phone">
              {person.phone && (
                <a
                  href={`tel:${phoneOf(person.phone) ?? person.phone}`}
                  className="hover:underline"
                >
                  {formatPhone(phoneOf(person.phone) ?? person.phone)}
                </a>
              )}
            </Detail>
          )}
          <Detail label="Joined">{person.joinedAt && fmtDay(person.joinedAt)}</Detail>
          <Detail label="Source">{person.source && sourceLabel(person.source)}</Detail>
          {data && (
            <>
              <Detail label="Segments">{data.segments.map((s) => s.name).join(', ')}</Detail>
              <Detail label="Tags">{data.tags.join(', ')}</Detail>
            </>
          )}
        </dl>

        {error && <ErrorBanner>{error}</ErrorBanner>}
        {!data && !error && <p className="text-sm text-white/50">Loading...</p>}

        {data && data.journeys.length > 0 && (
          <section aria-labelledby={`${headingId}-journeys`}>
            <h3 id={`${headingId}-journeys`} className={sectionHeading}>
              Journeys
            </h3>
            <ul className="mt-2 divide-y divide-white/5 text-sm">
              {data.journeys.map((journey) => (
                <li key={journey.id} className="py-2">
                  <p className="break-words">{journey.name}</p>
                  <p className="text-xs text-white/45">
                    {JOURNEY_LABELS[journey.status]}
                    {journey.exitReason && `: ${journey.exitReason}`} · started{' '}
                    {fmtDay(journey.enrolledAt)}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}

        {data && (
          <section aria-labelledby={`${headingId}-emails`}>
            <div className="flex items-center gap-2">
              <h3 id={`${headingId}-emails`} className={sectionHeading}>
                Emails ({data.emails.length})
              </h3>
              <InfoTip
                label="opened"
                text="Opens aren't tracked on their own: an email counts as opened once a link in it is clicked."
              />
            </div>
            {data.emails.length === 0 ? (
              <p className="mt-2 text-sm text-white/50">No emails yet.</p>
            ) : (
              <ul className="mt-2 divide-y divide-white/5">
                {data.emails.map((email) => (
                  <li key={email.id} className="py-3 text-sm">
                    <p className="break-words">{email.title}</p>
                    {email.from && <p className="text-xs text-white/45">{email.from}</p>}
                    <EmailTimeline email={email} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </SideDrawer>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-white/45">{label}</dt>
      <dd className="min-w-0 break-words">{children || '-'}</dd>
    </>
  );
}
