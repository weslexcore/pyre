// What became of one email.

import type { PersonEmailDto } from '@/lib/email/newsletter/api-types';
import { type Moment, Timeline } from './Timeline';

function momentsOf(email: PersonEmailDto): Omit<Moment, 'key'>[] {
  const at = email.sentAt;
  if (email.status === 'pending') return [{ label: 'Sending', at, tone: 'plain' }];
  if (email.status === 'failed') return [{ label: 'Failed', at, tone: 'bad' }];
  if (email.status !== 'sent') return [{ label: 'Not sent', at, tone: 'bad' }];
  const reported: Omit<Moment, 'key'>[] = [
    { label: 'Delivered', at: email.deliveredAt, tone: 'plain' },
    { label: 'Bounced', at: email.bouncedAt, tone: 'bad' },
    // A click is an open, reported or not.
    { label: 'Opened', at: email.openedAt ?? email.clickedAt, tone: 'good' },
    { label: 'Clicked', at: email.clickedAt, tone: 'good' },
  ];
  return [
    { label: 'Sent', at, tone: 'plain' },
    ...reported
      .filter((moment) => moment.at !== null)
      // Filled in later from Resend, which kept what happened and not when.
      .map((moment) => (moment.at === at ? { ...moment, at: null } : moment)),
  ];
}

export function EmailTimeline({ email }: { email: PersonEmailDto }) {
  const why =
    email.error ??
    (email.status === 'suppressed' ? 'They had opted out, or their address bounced' : null);
  return (
    <>
      <Timeline moments={momentsOf(email).map((moment) => ({ ...moment, key: moment.label }))} />
      {email.status !== 'sent' && why && (
        <p className="ml-[1.125rem] mt-1 break-words text-xs text-white/45">{why}</p>
      )}
    </>
  );
}
