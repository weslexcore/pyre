// What became of one email, from top to bottom: a dot for each thing that
// happened, with when it did beside it.

import { etStampWithYear } from '@/lib/client/format';
import type { PersonEmailDto } from '@/lib/email/newsletter/api-types';

type Tone = 'plain' | 'good' | 'bad';
interface Moment {
  label: string;
  at: string;
  tone: Tone;
  note?: string | null;
}

const DOT: Record<Tone, string> = {
  plain: 'bg-white/45',
  good: 'bg-[var(--pyre-gold)]',
  bad: 'bg-[var(--pyre-red)]',
};

function momentsOf(email: PersonEmailDto): Moment[] {
  const { sentAt: at, error: note } = email;
  if (email.status === 'pending') return [{ label: 'Sending', at, tone: 'plain' }];
  if (email.status === 'failed') return [{ label: 'Failed', at, tone: 'bad', note }];
  if (email.status !== 'sent') {
    const why =
      email.status === 'suppressed' ? 'They had opted out, or their address bounced' : null;
    return [{ label: 'Not sent', at, tone: 'bad', note: note ?? why }];
  }
  const reported: { label: string; at: string | null; tone: Tone }[] = [
    { label: 'Delivered', at: email.deliveredAt, tone: 'plain' },
    { label: 'Bounced', at: email.bouncedAt, tone: 'bad' },
    // A click is an open, reported or not.
    { label: 'Opened', at: email.openedAt ?? email.clickedAt, tone: 'good' },
    { label: 'Clicked', at: email.clickedAt, tone: 'good' },
  ];
  return [
    { label: 'Sent', at, tone: 'plain' },
    ...reported.filter((moment): moment is Moment => moment.at !== null),
  ];
}

export function EmailTimeline({ email }: { email: PersonEmailDto }) {
  return (
    <ol className="mt-2 text-xs">
      {momentsOf(email).map((moment, i) => (
        <li key={moment.label} className="group relative flex gap-2.5 pb-2.5 last:pb-0">
          {/* The line down to the next dot. */}
          <span
            aria-hidden="true"
            className="absolute bottom-[-0.25rem] left-[3.5px] top-3 w-px bg-white/20 group-last:hidden"
          />
          <span
            aria-hidden="true"
            className={`mt-1 h-2 w-2 shrink-0 rounded-full ${DOT[moment.tone]}`}
          />
          <span className="w-16 shrink-0">{moment.label}</span>
          <span className="min-w-0 text-white/55">
            {/* Filled in later from Resend, which kept what happened and not when. */}
            {i > 0 && moment.at === email.sentAt ? (
              'Time not recorded'
            ) : (
              <time dateTime={moment.at}>{etStampWithYear(moment.at)}</time>
            )}
            {moment.note && <span className="mt-0.5 block break-words">{moment.note}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}
