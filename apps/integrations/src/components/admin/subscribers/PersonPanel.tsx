// Someone's profile, opened from their row in the Subscribers table: who they
// are, their contact info, which an admin can edit, and under tabs the emails
// they were sent, the journeys they went through and the history of their details.

import { type ReactNode, useId, useState } from 'react';
import {
  EditIcon,
  EyeIcon,
  HistoryIcon,
  JourneyIcon,
  MailIcon,
  PersonIcon,
} from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import { badgeClass, sectionHeading } from '@/components/admin/journeys/journeyUi';
import { SideDrawer } from '@/components/admin/SideDrawer';
import { cardClass, iconButtonClass } from '@/components/admin/ui';
import { formatPhone, phoneOf } from '@/lib/boards/validate';
import { useCachedJson } from '@/lib/client/cachedJson';
import type {
  PersonDto,
  PersonEmailDto,
  PersonEventDto,
  PersonGuestResponse,
  PersonJourneyDto,
  PersonProfileResponse,
} from '@/lib/email/newsletter/api-types';
import { journeyMoments } from '@/lib/email/newsletter/journey-steps';
import { describeEvent } from '@/lib/email/newsletter/person-events';
import { sourceLabel } from '@/lib/email/newsletter/segment-rules';
import { EmailTimeline } from './EmailTimeline';
import { EmailViewer } from './EmailViewer';
import { PersonForm } from './PersonForm';
import { PersonTags } from './PersonTags';
import { fmtDay, howTheyLeft, STATUS_LABELS } from './person';
import { Timeline } from './Timeline';
import { useJsonOnce } from './useJsonOnce';

const JOURNEY_LABELS: Record<PersonJourneyDto['status'], string> = {
  active: 'In it now',
  completed: 'Finished',
  exited: 'Left early',
};

const TABS = {
  emails: { label: 'Emails', Icon: MailIcon, PersonIcon },
  journeys: { label: 'Journeys', Icon: JourneyIcon },
  history: { label: 'History', Icon: HistoryIcon },
} as const;
type Tab = keyof typeof TABS;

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
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<Tab>('emails');
  const [viewing, setViewing] = useState<PersonEmailDto | null>(null);
  const { data, error, reload } = useCachedJson<PersonProfileResponse>(
    `/api/admin/subscribers/person?email=${encodeURIComponent(row.email)}`,
    { freshMs: 0 }
  );
  // Momence takes a moment to answer, so the rest doesn't wait for it.
  const guest = useJsonOnce<PersonGuestResponse>(
    data?.findGuest ? `/api/admin/subscribers/guest?email=${encodeURIComponent(row.email)}` : null
  );
  const guestHref = data?.guestHref ?? guest.data?.href;
  const noGuest =
    guest.error ?? (guest.data && !guest.data.href ? 'No guest profile with this email' : null);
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
          {noGuest && <span className="text-xs text-white/45">{noGuest}</span>}
        </>
      }
      actions={
        guestHref && (
          <IconTip label="Guest profile">
            <a href={guestHref} aria-label="Guest profile" className={iconButtonClass}>
              <PersonIcon />
            </a>
          </IconTip>
        )
      }
      canClose={() => {
        // Escape closes an open email, which sees to itself, or leaves the form first.
        if (viewing) return false;
        if (editing) setEditing(false);
        return !editing;
      }}
      onClose={onClose}
    >
      <div className="flex flex-col gap-5 border-t border-white/10 pt-4">
        <section aria-labelledby={`${id}-contact`} className={cardClass}>
          <div className="mb-3 flex min-h-[1.875rem] items-center justify-between gap-3">
            <h3 id={`${id}-contact`} className={sectionHeading}>
              Contact info
            </h3>
            {data?.canEdit && !editing && (
              <IconTip label="Edit details">
                <button
                  type="button"
                  aria-label="Edit details"
                  className={iconButtonClass}
                  onClick={() => setEditing(true)}
                >
                  <EditIcon />
                </button>
              </IconTip>
            )}
          </div>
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
                <Detail label="Tags">
                  <PersonTags
                    subscriberId={person.subscriberId}
                    momence={data.tags}
                    own={data.ownTags}
                    onChanged={() => {
                      onSaved();
                      return reload();
                    }}
                  />
                </Detail>
              </>
            )}
          </dl>
        </section>

        {error && <ErrorBanner>{error}</ErrorBanner>}
        {!data && !error && <p className="text-sm text-white/50">Loading...</p>}

        {data && (
          <div>
            <Tabs id={id} current={tab} onChange={setTab} />
            <section
              role="tabpanel"
              id={`${id}-panel`}
              aria-labelledby={`${id}-${tab}`}
              className="pt-4"
            >
              <h3 className={sectionHeading}>
                {TABS[tab].label}
                {tab !== 'history' && ` (${data[tab].length})`}
              </h3>
              {tab === 'emails' && <Emails emails={data.emails} onView={setViewing} />}
              {tab === 'journeys' && <Journeys journeys={data.journeys} />}
              {tab === 'history' && <History events={data.history} cut={data.historyCut} />}
            </section>
          </div>
        )}
        {viewing && <EmailViewer email={viewing} onClose={() => setViewing(null)} />}
      </div>
    </SideDrawer>
  );
}

/** Icons only: the heading under them names the one that is open. */
function Tabs({
  id,
  current,
  onChange,
}: {
  id: string;
  current: Tab;
  onChange: (tab: Tab) => void;
}) {
  const keys = Object.keys(TABS) as Tab[];
  return (
    <div role="tablist" aria-label="Profile" className="flex border-b border-white/10">
      {keys.map((key, i) => {
        const { label, Icon } = TABS[key];
        return (
          <IconTip key={key} label={label}>
            <button
              type="button"
              role="tab"
              id={`${id}-${key}`}
              aria-label={label}
              aria-selected={key === current}
              aria-controls={`${id}-panel`}
              // The arrow keys move between tabs; Tab goes on to what is in it.
              tabIndex={key === current ? 0 : -1}
              className={`-mb-px flex h-10 w-14 items-center justify-center border-b-2 transition-colors ${
                key === current
                  ? 'border-[var(--pyre-gold)] text-[var(--pyre-gold)]'
                  : 'border-transparent text-white/50 hover:text-white'
              }`}
              onClick={() => onChange(key)}
              onKeyDown={(e) => {
                const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
                if (!step) return;
                const next = keys[(i + step + keys.length) % keys.length];
                onChange(next);
                document.getElementById(`${id}-${next}`)?.focus();
              }}
            >
              <Icon className="h-5 w-5" />
            </button>
          </IconTip>
        );
      })}
    </div>
  );
}

function Journeys({ journeys }: { journeys: PersonJourneyDto[] }) {
  if (journeys.length === 0) return <p className="mt-3 text-sm text-white/50">No journeys yet.</p>;
  return (
    <ul className="mt-2 divide-y divide-white/5 text-sm">
      {journeys.map((journey) => (
        <li key={journey.id} className="py-3">
          <div className="flex items-start justify-between gap-3">
            <p className="min-w-0 break-words">{journey.name}</p>
            <span className={`${badgeClass(journey.status === 'active' ? 'on' : 'off')} shrink-0`}>
              {JOURNEY_LABELS[journey.status]}
            </span>
          </div>
          <Timeline
            labelClassName="min-w-0 flex-1"
            moments={journeyMoments(journey).map((moment, i) => ({ ...moment, key: i }))}
          />
        </li>
      ))}
    </ul>
  );
}

function Emails({
  emails,
  onView,
}: {
  emails: PersonEmailDto[];
  onView: (email: PersonEmailDto) => void;
}) {
  if (emails.length === 0) return <p className="mt-3 text-sm text-white/50">No emails yet.</p>;
  return (
    <ul className="mt-2 divide-y divide-white/5">
      {emails.map((email) => (
        <li key={email.id} className="py-3 text-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="break-words">{email.title}</p>
              {email.from && <p className="text-xs text-white/45">{email.from}</p>}
            </div>
            {email.viewable && (
              <IconTip label="View email" className="shrink-0">
                <button
                  type="button"
                  aria-label={`View email: ${email.title}`}
                  className={iconButtonClass}
                  onClick={() => onView(email)}
                >
                  <EyeIcon />
                </button>
              </IconTip>
            )}
          </div>
          <EmailTimeline email={email} />
        </li>
      ))}
    </ul>
  );
}

function History({ events, cut }: { events: PersonEventDto[]; cut: boolean }) {
  if (events.length === 0) return <p className="mt-3 text-sm text-white/50">Nothing yet.</p>;
  return (
    <div className="mt-3">
      <Timeline
        labelClassName="min-w-0 flex-1"
        moments={events.map((event) => ({ key: event.id, at: event.at, ...describeEvent(event) }))}
      />
      {cut && <p className="mt-3 text-xs text-white/45">Older changes aren't shown.</p>}
    </div>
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
