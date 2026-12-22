// Someone's profile, opened from their row in the Subscribers table: what we
// hold on them, and every email they were sent with what became of it. A side
// panel, and on a phone a sheet that can be pulled down.

import { type ReactNode, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { InfoTip } from '@/components/admin/InfoTip';
import { badgeClass, sectionHeading } from '@/components/admin/journeys/journeyUi';
import { iconButtonClass } from '@/components/admin/ui';
import { useSheetSwipe } from '@/components/admin/useSheetSwipe';
import { formatPhone, phoneOf } from '@/lib/boards/validate';
import { useCachedJson } from '@/lib/client/cachedJson';
import { etStampWithYear } from '@/lib/client/format';
import type {
  PersonDto,
  PersonEmailDto,
  PersonJourneyDto,
  PersonProfileResponse,
} from '@/lib/email/newsletter/api-types';
import { sourceLabel } from '@/lib/email/newsletter/segment-rules';
import { fmtDay, howTheyLeft, STATUS_LABELS } from './person';

const JOURNEY_LABELS: Record<PersonJourneyDto['status'], string> = {
  active: 'In it now',
  completed: 'Finished',
  exited: 'Left early',
};

export function PersonPanel({
  person: row,
  onClose,
}: {
  /** As the table has them, shown until the rest has loaded. */
  person: PersonDto;
  onClose: () => void;
}) {
  const headingId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const { data, error } = useCachedJson<PersonProfileResponse>(
    `/api/admin/subscribers/person?email=${encodeURIComponent(row.email)}`,
    { freshMs: 0 }
  );
  const person = data?.person ?? row;
  const name = [person.firstName, person.lastName].filter(Boolean).join(' ');

  useEffect(() => {
    const opener = document.activeElement;
    // Focusing a moving panel must not scroll it into view mid-animation.
    closeRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, []);

  useSheetSwipe(panelRef, { enabled: true, requestClose: async () => true, onClosed: onClose });

  // Over the whole page, whatever the table sits in.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-end overflow-clip sm:items-stretch">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-black/70"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        className="card-drawer-panel relative flex max-h-[92vh] w-full flex-col gap-5 overflow-y-auto overflow-x-hidden overscroll-contain rounded-t-lg border border-white/15 bg-[var(--pyre-black)] p-4 shadow-xl sm:max-h-none sm:max-w-lg sm:rounded-none sm:rounded-l-lg"
      >
        <div
          aria-hidden="true"
          className="touch-only mx-auto -mb-2 h-1 w-9 shrink-0 rounded-full bg-white/25 sm:hidden"
        />
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={headingId} className="break-words text-lg font-semibold">
              {name || person.email}
            </h2>
            {data?.guestHref && (
              <a href={data.guestHref} className="text-xs text-white/55 underline hover:text-white">
                Guest profile
              </a>
            )}
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close profile"
            className={`${iconButtonClass} shrink-0`}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
          <Detail label="Status">
            <span className={badgeClass(person.status === 'subscribed' ? 'on' : 'warn')}>
              {STATUS_LABELS[person.status]}
            </span>
            {person.status !== 'subscribed' && (
              <span className="mt-1 block text-xs text-white/45">{howTheyLeft(person)}</span>
            )}
          </Detail>
          <Detail label="Email">
            <a href={`mailto:${person.email}`} className="hover:underline">
              {person.email}
            </a>
          </Detail>
          <Detail label="Phone">
            {person.phone && (
              <a href={`tel:${phoneOf(person.phone) ?? person.phone}`} className="hover:underline">
                {formatPhone(phoneOf(person.phone) ?? person.phone)}
              </a>
            )}
          </Detail>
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
                  <Email key={email.id} email={email} />
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>,
    document.body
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

function Email({ email }: { email: PersonEmailDto }) {
  const failed = email.status === 'failed';
  const events = [
    { label: 'Delivered', at: email.deliveredAt },
    { label: 'Bounced', at: email.bouncedAt },
    // A click is an open, reported or not.
    { label: 'Opened', at: email.openedAt ?? email.clickedAt },
    { label: 'Clicked', at: email.clickedAt },
  ];
  return (
    <li className="py-2.5 text-sm">
      <p className="break-words">{email.title}</p>
      {email.from && <p className="text-xs text-white/45">{email.from}</p>}
      <dl className="mt-1.5 grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs text-white/70">
        {email.status === 'sent' ? (
          <>
            <Event label="Sent">{etStampWithYear(email.sentAt)}</Event>
            {events.map(
              ({ label, at }) =>
                at && (
                  <Event key={label} label={label}>
                    {/* Filled in later from Resend, which kept what happened and not when. */}
                    {at === email.sentAt ? 'Yes' : etStampWithYear(at)}
                  </Event>
                )
            )}
          </>
        ) : (
          <Event label={email.status === 'pending' ? 'Sending' : failed ? 'Failed' : 'Not sent'}>
            {etStampWithYear(email.sentAt)}
            {email.status === 'suppressed' && ', opted out or bounced'}
            {email.error && <span className="block break-words text-white/45">{email.error}</span>}
          </Event>
        )}
      </dl>
    </li>
  );
}

function Event({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-white/45">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}
