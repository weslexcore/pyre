// /admin/account: the signed-in person's own name and login email. The name
// saves straight away. The email changes only once a code sent to the new
// address is typed in here, and then the page reloads: the email is the key
// everything on the dashboard knows them by, so nothing loaded under the old
// one should stay on screen.

import { type SubmitEvent, useState } from 'react';
import { sendJson } from '@/lib/client/api';
import { patchStaffEntry } from '@/lib/client/staffDirectory';
import { MAX_NAME_LENGTH } from '@/lib/staff/name';
import { ErrorBanner } from './ErrorBanner';

const CARD = 'rounded-lg border border-white/10 bg-white/[0.03] p-4';
const FIELD =
  'w-full rounded-md border border-white/10 bg-white/5 px-3 py-2 text-sm text-[var(--pyre-creme)] outline-none transition-colors focus:border-white/30';
const LABEL = 'mb-1 block font-mono text-[10px] uppercase tracking-wide text-white/50';
const PRIMARY =
  'rounded border border-[var(--pyre-red)]/50 bg-[var(--pyre-red)]/10 px-3 py-1.5 font-mono text-xs uppercase tracking-wide text-[var(--pyre-red)] transition-colors hover:border-[var(--pyre-red)] disabled:opacity-40';
const QUIET =
  'font-mono text-xs uppercase tracking-wide text-white/50 underline hover:text-white disabled:opacity-40';

const messageOf = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

interface AccountProfileProps {
  email: string;
  firstName: string;
  lastName: string;
}

export function AccountProfile({ email, firstName, lastName }: AccountProfileProps) {
  return (
    <div className="space-y-6">
      <NameSection email={email} firstName={firstName} lastName={lastName} />
      <EmailSection email={email} />
    </div>
  );
}

function NameSection({ email, firstName, lastName }: AccountProfileProps) {
  const [saved, setSaved] = useState({ first: firstName, last: lastName });
  const [first, setFirst] = useState(firstName);
  const [last, setLast] = useState(lastName);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = first.trim() !== saved.first || last.trim() !== saved.last;

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const body = await sendJson<{ firstName: string; lastName: string; displayName: string }>(
        '/api/auth/account/name',
        'POST',
        { firstName: first, lastName: last }
      );
      setSaved({ first: body.firstName, last: body.lastName });
      setFirst(body.firstName);
      setLast(body.lastName);
      patchStaffEntry(email, { name: body.displayName });
      setDone(true);
    } catch (e) {
      setError(messageOf(e, 'Could not save your name'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={CARD}>
      <h2 className="text-base font-semibold">Name</h2>
      <p className="text-xs text-white/50">
        How you appear on the schedule and across the dashboard.
      </p>
      <form onSubmit={save} className="mt-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            <span className={LABEL}>First name</span>
            <input
              className={FIELD}
              autoComplete="given-name"
              required
              maxLength={MAX_NAME_LENGTH}
              value={first}
              onChange={(e) => setFirst(e.target.value)}
            />
          </label>
          <label>
            <span className={LABEL}>Last name</span>
            <input
              className={FIELD}
              autoComplete="family-name"
              maxLength={MAX_NAME_LENGTH}
              value={last}
              onChange={(e) => setLast(e.target.value)}
            />
          </label>
        </div>
        {error && <ErrorBanner mono>{error}</ErrorBanner>}
        <div className="flex items-center gap-4">
          <button type="submit" className={PRIMARY} disabled={busy || !dirty || !first.trim()}>
            {busy ? 'Saving…' : 'Save name'}
          </button>
          {done && !dirty && (
            <p role="status" className="font-mono text-xs text-white/60">
              Name saved.
            </p>
          )}
        </div>
      </form>
    </section>
  );
}

function EmailSection({ email }: { email: string }) {
  const [step, setStep] = useState<'closed' | 'address' | 'code'>('closed');
  const [next, setNext] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setStep('closed');
    setNext('');
    setCode('');
    setError(null);
  };

  const send = async (event: SubmitEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await sendJson('/api/auth/account/email', 'POST', { email: next });
      setCode('');
      setStep('code');
    } catch (e) {
      setError(messageOf(e, 'Could not send the code'));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (event: SubmitEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await sendJson('/api/auth/account/email/verify', 'POST', { email: next, token: code });
      window.location.reload();
    } catch (e) {
      setError(messageOf(e, 'Could not change your email'));
      setBusy(false);
    }
  };

  return (
    <section className={CARD}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">Email</h2>
          <p className="truncate font-mono text-xs text-white/60">{email}</p>
        </div>
        {step === 'closed' && (
          <button type="button" className={PRIMARY} onClick={() => setStep('address')}>
            Change email
          </button>
        )}
      </div>
      {step === 'address' && (
        <form onSubmit={send} className="mt-4 space-y-3">
          <label className="block">
            <span className={LABEL}>New email</span>
            <input
              className={FIELD}
              type="email"
              autoComplete="email"
              required
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          </label>
          <p className="text-xs text-white/50">
            You will sign in with it, and your notifications go to it. Your notes, tasks and chats
            move with you.
          </p>
          {error && <ErrorBanner mono>{error}</ErrorBanner>}
          <div className="flex items-center gap-4">
            <button type="submit" className={PRIMARY} disabled={busy || !next.trim()}>
              {busy ? 'Sending…' : 'Send code'}
            </button>
            <button type="button" className={QUIET} disabled={busy} onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {step === 'code' && (
        <form onSubmit={confirm} className="mt-4 space-y-3">
          <p className="text-sm text-white/60">
            We sent a 6-digit code to <span className="font-mono text-white/80">{next.trim()}</span>
            .
          </p>
          <label className="block">
            <span className={LABEL}>Six-digit code</span>
            <input
              className={FIELD}
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          {error && <ErrorBanner mono>{error}</ErrorBanner>}
          <div className="flex items-center gap-4">
            <button
              type="submit"
              className={PRIMARY}
              disabled={busy || code.replace(/\D/g, '').length !== 6}
            >
              {busy ? 'Checking…' : 'Confirm email'}
            </button>
            <button
              type="button"
              className={QUIET}
              disabled={busy}
              onClick={() => {
                setError(null);
                setStep('address');
              }}
            >
              Back
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
