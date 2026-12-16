// One lost-and-found item: its photos, who has been asked, who claimed it, and
// everything that has happened to it.
//
// The page is ordered by what a staff member is here to do. Handing something
// back is the commonest reason this page is open at all — someone is at the
// desk, waiting — so picked up / donated / discarded sit directly under the
// title rather than at the bottom of everything. Then who claimed it, then the
// ask panel, because an item is only useful to its owner if its owner hears
// about it. The audit trail is last: it matters when something goes wrong, not
// when things are going right.

import { useEffect, useMemo, useState } from 'react';
import { formButtonClass } from '@/components/admin/ui';
import { readError, sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { optimistic } from '@/lib/client/optimistic';
import type {
  LostFoundAttachmentRow,
  LostFoundEventRow,
  LostFoundItemRow,
  LostFoundNoticeRow,
} from '@/lib/db';
import {
  CAMERA_ACCEPT,
  checkFile,
  downscaleImage,
  LIBRARY_ACCEPT,
  MAX_ATTACHMENTS_PER_ITEM,
} from '@/lib/lost-found/media';
import { CLOSED_STATUSES, DONATION_PARTNER, daysUntilDonation } from '@/lib/lost-found/types';
import { FIELD_LIMITS } from '@/lib/lost-found/validate';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { BackLink } from './BackLink';
import { ConfirmDialog } from './ConfirmDialog';
import { DetailHeader } from './DetailHeader';
import { type PersonResult, useGuestSearch } from './GuestSearch';
import {
  cardClass,
  formatDateTime,
  formatDayAndTime,
  inputClass,
  labelClass,
  primaryButtonClass,
  SectionTitle,
} from './incidentUi';
import { LostFoundSessionPicker } from './LostFoundSessionPicker';
import { LostFoundStatusBadge } from './LostFoundStatusBadge';

interface DetailResponse {
  item: LostFoundItemRow;
  attachments: LostFoundAttachmentRow[];
  notices: LostFoundNoticeRow[];
  events: LostFoundEventRow[];
  people: PeopleNames;
  canManage: boolean;
  self: string;
}

interface PendingAction {
  status: string;
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
}

/** Same masking as the sessions route, so the two lists can be compared. */
function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '•••';
  return `${local.slice(0, 1)}${'•'.repeat(Math.max(2, Math.min(local.length - 1, 5)))}@${domain}`;
}

const EVENT_LABELS: Record<string, string> = {
  created: 'Logged',
  updated: 'Edited',
  status_changed: 'Status changed',
  attachment_added: 'Photo added',
  attachment_removed: 'Photo removed',
  notified: 'Asked guests',
  claim_received: 'Claimed',
  picked_up: 'Picked up',
  donated: 'Donated',
  discarded: 'Discarded',
  donation_due: 'Flagged for donation',
};

/** How an edited column reads in the history, e.g. "Kept: Front desk bin → Shelf B". */
const FIELD_LABELS: Record<string, string> = {
  title: 'Item',
  description: 'Details',
  storage_location: 'Kept',
  owner_name: 'Owner',
};

/**
 * The lines an 'updated' event adds under itself. Where an item moved to is
 * the edit people come looking for later ("it was on shelf B yesterday"), so
 * the history spells it out rather than just saying "Edited". The details
 * text can be long, so it is named rather than quoted.
 */
function describeEdit(detail: Record<string, unknown>): string[] {
  const lines: string[] = [];
  for (const [key, change] of Object.entries(detail)) {
    const label = FIELD_LABELS[key];
    if (!label || !change || typeof change !== 'object') continue;
    const { from, to } = change as { from: unknown; to: unknown };
    if (key === 'description') {
      lines.push(to ? 'Details updated' : 'Details removed');
      continue;
    }
    lines.push(`${label}: ${from || '—'} → ${to || '—'}`);
  }
  return lines;
}

/**
 * Naming the owner after the item was logged — staff learn whose it is from a
 * call, a message, or someone at the desk. Its own component so the guest
 * search hook isn't called conditionally by the page.
 */
function OwnerPicker({
  disabled,
  onSelect,
}: {
  disabled: boolean;
  onSelect: (person: PersonResult) => void;
}) {
  const { field } = useGuestSearch({
    selected: null,
    onSelect: (person) => {
      if (person && !disabled) onSelect(person);
    },
  });
  return (
    <section className={cardClass}>
      <SectionTitle note="Naming someone sends nothing. You can then ask just them.">
        Know whose it is?
      </SectionTitle>
      {field}
    </section>
  );
}

/** Which part of the item is open for editing: just where it's kept, or all of it. */
type EditMode = 'none' | 'location' | 'details';

/**
 * What the log form couldn't finish saying. It hands over through the URL
 * rather than holding that page open: the item is saved by then, and a staff
 * member who has already put the bottle in the bin should not be watching a
 * spinner to learn whether an email went.
 *
 * Pure — the query is cleared in an effect below, because a state initializer
 * runs more than once and a wipe in here would eat its own second read.
 */
function landingNotice(): { notice: string | null; problem: string | null } {
  if (typeof window === 'undefined') return { notice: null, problem: null };
  const params = new URLSearchParams(window.location.search);
  const asked = params.get('asked');
  const uploads = params.get('uploads');
  if (!asked && !uploads) return { notice: null, problem: null };

  const problems: string[] = [];
  if (uploads === 'failed') problems.push("Some photos didn't upload — add them again below.");
  if (asked === 'failed') {
    problems.push("Logged, but the email didn't go. Ask them below when you get a moment.");
  }
  if (asked === 'denied') {
    problems.push(
      'Logged. Emailing guests needs the lost-found:manage permission, so nobody was contacted.'
    );
  }

  const notice =
    asked === 'sent'
      ? "Logged, and we've emailed them about it."
      : asked === 'silent'
        ? "Logged as theirs. Nobody was emailed — it's set aside until they collect it."
        : null;

  return { notice, problem: problems.length > 0 ? problems.join(' ') : null };
}

export function LostFoundDetail({ itemId }: { itemId: string }) {
  const url = itemId ? `/api/admin/lost-found?id=${itemId}` : null;
  const { data, error, loading, reload, setData } = useCachedJson<DetailResponse>(url);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(() => landingNotice().notice);
  const [actionError, setActionError] = useState<string | null>(() => landingNotice().problem);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [editing, setEditing] = useState<EditMode>('none');
  const [draft, setDraft] = useState({ title: '', description: '', storageLocation: '' });

  // Said once. A refresh should show the item, not re-announce an email that
  // went out minutes ago.
  useEffect(() => {
    if (window.location.search) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const item = data?.item ?? null;
  const closed = item ? (CLOSED_STATUSES as readonly string[]).includes(item.status) : false;

  const askedMasked = useMemo(
    () => new Set((data?.notices ?? []).map((n) => maskEmail(n.email))),
    [data?.notices]
  );

  const refresh = async () => {
    invalidateJson('/api/admin/lost-found');
    await reload();
  };

  /**
   * An edit to the item shows at once (`next` is how the row will carry the
   * body); the request goes out behind it, and a refusal puts the old row
   * back. The list page and the event log read the server afterwards, in
   * the background — the audit trail is the server's to write.
   */
  const patchItem = async (
    body: Record<string, unknown>,
    next: Partial<LostFoundItemRow>
  ): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    const result = await optimistic(
      setData,
      (prev) => (prev ? { ...prev, item: { ...prev.item, ...next } } : prev),
      () => sendJson('/api/admin/lost-found', 'PATCH', { id: itemId, ...body }),
      { onError: setActionError }
    );
    setBusy(false);
    if (result === null) return false;
    void refresh();
    return true;
  };

  const setStatus = async (status: string) => {
    await patchItem({ status }, { status: status as LostFoundItemRow['status'] });
    setPending(null);
  };

  /**
   * "They told us it's theirs" — the same thing the log form's second button
   * records, for when the guest gets in touch after the item was logged.
   * Sends nothing; the route moves the item out of the donation queue.
   */
  const setOwnerConfirmed = async (confirmed: boolean) => {
    if (await patchItem({ ownerConfirmed: confirmed }, { owner_confirmed: confirmed })) {
      setNotice(
        confirmed
          ? 'Marked as theirs. No email went out.'
          : "Unmarked — it's back in the queue with everything else."
      );
    }
  };

  /** Name the owner, or (null) clear them. Sends nothing either way. */
  const setOwner = async (person: PersonResult | null) => {
    const ok = await patchItem(
      {
        ownerMemberId: person?.memberId ?? null,
        ownerName: person?.name ?? null,
        ownerEmail: person?.email ?? null,
      },
      person
        ? {
            owner_member_id: person.memberId,
            owner_name: person.name,
            owner_email: person.email.toLowerCase(),
          }
        : { owner_member_id: null, owner_name: null, owner_email: null, owner_confirmed: false }
    );
    if (ok) {
      setNotice(
        person ? 'Saved. Ask them below, or mark it as theirs.' : 'Cleared. Nobody is named now.'
      );
    }
  };

  const startEditing = (mode: EditMode) => {
    if (!item) return;
    setDraft({
      title: item.title,
      description: item.description ?? '',
      storageLocation: item.storage_location ?? '',
    });
    setActionError(null);
    setEditing(mode);
  };

  /**
   * Saves only what the open editor shows. A move sends the location alone,
   * so moving an item can't overwrite a title someone else fixed a minute ago.
   * The route drops unchanged fields before it writes or audits anything.
   */
  const saveEdit = async () => {
    if (editing === 'details' && !draft.title.trim()) {
      setActionError('Say what the item is');
      return;
    }
    const fields =
      editing === 'location'
        ? { storageLocation: draft.storageLocation }
        : {
            title: draft.title,
            description: draft.description,
            storageLocation: draft.storageLocation,
          };

    const mode = editing;
    setEditing('none');
    const ok = await patchItem(
      fields,
      mode === 'location'
        ? { storage_location: draft.storageLocation.trim() || null }
        : {
            title: draft.title.trim(),
            description: draft.description.trim() || null,
            storage_location: draft.storageLocation.trim() || null,
          }
    );
    if (ok) setNotice(mode === 'location' ? 'Moved.' : 'Saved.');
    // Refused: reopen the editor with what was typed, so nothing is lost.
    else setEditing(mode);
  };

  const askOwner = async () => {
    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch('/api/admin/lost-found-notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId, mode: 'owner' }),
      });
      if (!res.ok) {
        setActionError(await readError(res));
        return;
      }
      const result = (await res.json()) as { sent: number; alreadyAsked: number };
      setNotice(result.sent > 0 ? 'Asked them.' : 'They have already been asked about this one.');
      await refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const addPhoto = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setActionError(null);
    try {
      for (const file of [...files]) {
        const rejection = checkFile(file);
        if (rejection) {
          setActionError(rejection);
          continue;
        }
        const body = new FormData();
        body.set('itemId', itemId);
        body.set('file', await downscaleImage(file));
        const res = await fetch('/api/admin/lost-found-media', { method: 'POST', body });
        if (!res.ok) setActionError(await readError(res));
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <p className="font-mono text-xs text-white/40">Loading…</p>;
  if (error || !item) {
    return <p className="text-sm text-[var(--pyre-red)]">Couldn't load that item.</p>;
  }

  const days = daysUntilDonation(item.donate_after);
  const media = (data?.attachments ?? []).filter((a) => a.kind === 'photo' || a.kind === 'video');
  const addTileClass =
    'flex h-32 w-32 cursor-pointer items-center justify-center rounded border border-dashed border-white/20 px-2 text-center font-mono text-[10px] uppercase tracking-wide text-white/50 hover:border-white/40';

  return (
    <div className="mx-auto max-w-3xl space-y-8 pb-24">
      <BackLink href="/admin/lost-found">All items</BackLink>

      <header>
        <DetailHeader
          title={
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-xl font-primary-semibold text-[var(--pyre-creme)]">
                {item.title}
              </h1>
              <LostFoundStatusBadge status={item.status} />
            </div>
          }
          meta={
            <p className="mt-2 font-mono text-xs text-white/45">
              {item.reference} · Found {formatDayAndTime(item.found_at)}
            </p>
          }
        />
      </header>

      {notice && <p className="text-sm text-[var(--pyre-sage)]">{notice}</p>}
      {actionError && <p className="text-sm text-[var(--pyre-red)]">{actionError}</p>}

      {!closed && (
        <section className="flex flex-wrap gap-2 border-b border-white/10 pb-6">
          <button
            type="button"
            className={primaryButtonClass}
            disabled={busy}
            onClick={() =>
              setPending({
                status: 'picked_up',
                title: 'Hand it back?',
                body: `Marks ${item.reference} as collected. Check the distinguishing details against what they describe first.`,
                confirmLabel: 'Picked up',
              })
            }
          >
            Picked up
          </button>

          {data?.canManage && (
            <button
              type="button"
              className={formButtonClass}
              disabled={busy}
              onClick={() =>
                setPending({
                  status: 'donated',
                  title: `Donated to ${DONATION_PARTNER}?`,
                  body: `Records that ${item.reference} went to ${DONATION_PARTNER}. Only mark this once it has actually been dropped off.`,
                  confirmLabel: 'Donated',
                  danger: true,
                })
              }
            >
              Donated to {DONATION_PARTNER}
            </button>
          )}

          <button
            type="button"
            className={formButtonClass}
            disabled={busy}
            onClick={() =>
              setPending({
                status: 'discarded',
                title: 'Bin it?',
                body: `Records that ${item.reference} was thrown away. For things nobody would want back.`,
                confirmLabel: 'Discard',
                danger: true,
              })
            }
          >
            Discard
          </button>
        </section>
      )}

      {item.claimed_by_email && !closed && (
        <div className={`${cardClass} border-[var(--pyre-gold)]/50`}>
          <SectionTitle note="Check the description against what they tell you before handing it over.">
            {item.claimed_by_name || item.claimed_by_email} says this is theirs
          </SectionTitle>
          <p className="font-mono text-xs text-white/45">
            {item.claimed_by_email} · claimed {formatDateTime(item.claimed_at)}
          </p>
        </div>
      )}

      {(media.length > 0 || !closed) && (
        <div className="flex flex-wrap gap-3">
          {media.map((file) => (
            <a
              key={file.id}
              href={`/api/admin/lost-found-media?id=${file.id}`}
              target="_blank"
              rel="noreferrer"
            >
              {file.kind === 'video' ? (
                <video
                  src={`/api/admin/lost-found-media?id=${file.id}#t=0.1`}
                  muted
                  playsInline
                  preload="metadata"
                  aria-label={file.file_name}
                  className="h-32 w-32 rounded border border-white/10 object-cover"
                />
              ) : (
                <img
                  src={`/api/admin/lost-found-media?id=${file.id}`}
                  alt={file.file_name}
                  className="h-32 w-32 rounded border border-white/10 object-cover"
                />
              )}
            </a>
          ))}
          {!closed && media.length < MAX_ATTACHMENTS_PER_ITEM && (
            <>
              {/* `capture` opens the camera and skips the library, so uploading
                  something already on the phone needs its own input. */}
              <label className={`${addTileClass} ${busy ? 'pointer-events-none opacity-40' : ''}`}>
                Take photo or video
                <input
                  type="file"
                  accept={CAMERA_ACCEPT}
                  capture="environment"
                  className="hidden"
                  onChange={(e) => {
                    void addPhoto(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
              <label className={`${addTileClass} ${busy ? 'pointer-events-none opacity-40' : ''}`}>
                Upload
                <input
                  type="file"
                  accept={LIBRARY_ACCEPT}
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void addPhoto(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
            </>
          )}
        </div>
      )}

      {editing === 'details' ? (
        <section className={`${cardClass} space-y-4`}>
          <div>
            <label className={labelClass} htmlFor="lf-edit-title">
              Item
            </label>
            <input
              id="lf-edit-title"
              className={inputClass}
              value={draft.title}
              maxLength={FIELD_LIMITS.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
            {(data?.notices ?? []).length > 0 && (
              <p className="mt-1 text-xs text-white/40">
                Guests already emailed keep the name they were sent.
              </p>
            )}
          </div>
          <div>
            <label className={labelClass} htmlFor="lf-edit-description">
              Distinguishing details — staff only
            </label>
            <textarea
              id="lf-edit-description"
              className={`${inputClass} min-h-24`}
              value={draft.description}
              maxLength={FIELD_LIMITS.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </div>
          <div>
            <label className={labelClass} htmlFor="lf-edit-storage">
              Where it's kept
            </label>
            <input
              id="lf-edit-storage"
              className={inputClass}
              value={draft.storageLocation}
              maxLength={FIELD_LIMITS.storageLocation}
              placeholder="Front desk bin"
              onChange={(e) => setDraft({ ...draft, storageLocation: e.target.value })}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primaryButtonClass}
              disabled={busy}
              onClick={() => void saveEdit()}
            >
              Save
            </button>
            <button
              type="button"
              className={formButtonClass}
              disabled={busy}
              onClick={() => setEditing('none')}
            >
              Cancel
            </button>
          </div>
        </section>
      ) : (
        <section className={cardClass}>
          <div className="mb-3 flex justify-end">
            <button
              type="button"
              className={formButtonClass}
              disabled={busy}
              onClick={() => startEditing('details')}
            >
              Edit details
            </button>
          </div>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {item.description && (
              <div className="sm:col-span-2">
                <dt className="font-mono text-xs uppercase tracking-wide text-white/40">
                  Distinguishing details
                </dt>
                <dd className="text-white/80">{item.description}</dd>
              </div>
            )}
            <div>
              <dt className="font-mono text-xs uppercase tracking-wide text-white/40">Kept</dt>
              {editing === 'location' ? (
                <dd className="mt-1 space-y-2">
                  <input
                    className={inputClass}
                    aria-label="Where it's kept"
                    value={draft.storageLocation}
                    maxLength={FIELD_LIMITS.storageLocation}
                    placeholder="Front desk bin"
                    // biome-ignore lint/a11y/noAutofocus: only ever opened by pressing Move
                    autoFocus
                    onChange={(e) => setDraft({ ...draft, storageLocation: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveEdit();
                      if (e.key === 'Escape') setEditing('none');
                    }}
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className={primaryButtonClass}
                      disabled={busy}
                      onClick={() => void saveEdit()}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      className={formButtonClass}
                      disabled={busy}
                      onClick={() => setEditing('none')}
                    >
                      Cancel
                    </button>
                  </div>
                </dd>
              ) : (
                <dd className="flex items-baseline gap-3 text-white/80">
                  {item.storage_location || '—'}
                  {/* The edit that happens most: the bin got emptied onto a shelf. */}
                  {!closed && (
                    <button
                      type="button"
                      className="font-mono text-xs text-white/45 underline-offset-2 hover:text-white/80 hover:underline"
                      disabled={busy}
                      onClick={() => startEditing('location')}
                    >
                      Move
                    </button>
                  )}
                </dd>
              )}
            </div>
            <div>
              <dt className="font-mono text-xs uppercase tracking-wide text-white/40">Logged by</dt>
              <dd className="text-white/80">
                {item.logged_by_name || personName(item.logged_by, data?.people)}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="font-mono text-xs uppercase tracking-wide text-white/40">
                Could have been left
              </dt>
              <dd className="text-white/80">
                {formatDayAndTime(item.left_window_start)} –{' '}
                {formatDayAndTime(item.left_window_end)}
              </dd>
            </div>
            {/* A countdown the sweep will never reach is worse than no countdown. */}
            {!closed && !item.owner_confirmed && (
              <div className="sm:col-span-2">
                <dt className="font-mono text-xs uppercase tracking-wide text-white/40">
                  {DONATION_PARTNER}
                </dt>
                <dd className={days <= 7 ? 'text-[var(--pyre-red)]' : 'text-white/80'}>
                  {days <= 0
                    ? 'Ready to go on the next run'
                    : `${days} ${days === 1 ? 'day' : 'days'} left — ${formatDateTime(item.donate_after)}`}
                </dd>
              </div>
            )}
          </dl>
        </section>
      )}

      {/*
        The person on the record, and the two different things that can be true
        of them. Outside the manage gate on purpose: writing down that a guest
        told us it's theirs sends nothing, and the person who took that message
        is whoever happened to be on shift.
      */}
      {!closed && item.owner_email && (
        <section className={cardClass}>
          {item.owner_confirmed ? (
            <>
              <SectionTitle note="They told us it was theirs, so nobody was emailed. It's held for them and out of the donation queue.">
                Held for {item.owner_name || item.owner_email}
              </SectionTitle>
              <p className="mb-3 font-mono text-xs text-white/45">{item.owner_email}</p>
              <button
                type="button"
                className={formButtonClass}
                disabled={busy}
                onClick={() => void setOwnerConfirmed(false)}
              >
                Not theirs after all
              </button>
            </>
          ) : (
            <>
              <SectionTitle note="Asking emails them the photo and a claim link. If they are the one who told us it was missing, there is nothing to ask.">
                We think this is {item.owner_name || item.owner_email}'s
              </SectionTitle>
              <p className="mb-3 font-mono text-xs text-white/45">{item.owner_email}</p>
              <div className="flex flex-wrap gap-2">
                {data?.canManage && (
                  <button
                    type="button"
                    className={primaryButtonClass}
                    disabled={busy}
                    onClick={() => void askOwner()}
                  >
                    Ask them
                  </button>
                )}
                <button
                  type="button"
                  className={formButtonClass}
                  disabled={busy}
                  onClick={() => void setOwnerConfirmed(true)}
                >
                  They already told us — no email
                </button>
                <button
                  type="button"
                  className={formButtonClass}
                  disabled={busy}
                  onClick={() => void setOwner(null)}
                >
                  Not them
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {!closed && !item.owner_email && (
        <OwnerPicker disabled={busy} onSelect={(person) => void setOwner(person)} />
      )}

      {/* No blast for an item we already know the owner of. */}
      {!closed && !item.owner_confirmed && data?.canManage && (
        <section>
          <SectionTitle note="Everyone is asked once per item, and the email says when it goes to Furbish.">
            Ask whoever was here
          </SectionTitle>

          <LostFoundSessionPicker
            itemId={itemId}
            windowStart={item.left_window_start}
            windowEnd={item.left_window_end}
            chosenSessionIds={item.chosen_session_ids ?? []}
            alreadyAsked={askedMasked}
            onSent={(summary) => {
              setNotice(summary);
              void refresh();
            }}
          />
        </section>
      )}

      {!closed && !item.owner_confirmed && !data?.canManage && (
        <p className="text-xs text-white/40">
          Emailing guests about an item needs the lost-found:manage permission — ask an admin.
        </p>
      )}

      {(data?.notices ?? []).length > 0 && (
        <section>
          <SectionTitle>Who we asked</SectionTitle>
          <ul className="divide-y divide-white/5 rounded border border-white/10">
            {(data?.notices ?? []).map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <span className="min-w-0">
                  <span className="block truncate text-sm text-white/80">
                    {row.name || row.email}
                  </span>
                  <span className="block truncate font-mono text-xs text-white/35">
                    {row.session_name ?? 'Named on the item'} · {formatDateTime(row.sent_at)}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[10px] uppercase tracking-wide">
                  {row.response === 'claimed' ? (
                    <span className="text-[var(--pyre-gold)]">Claimed</span>
                  ) : row.response === 'not_mine' ? (
                    <span className="text-white/30">Not theirs</span>
                  ) : (
                    <span className="text-white/25">No answer</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(data?.events ?? []).length > 0 && (
        <section>
          <SectionTitle>History</SectionTitle>
          <ol className="space-y-1.5">
            {(data?.events ?? []).map((event) => (
              <li key={event.id} className="font-mono text-xs text-white/40">
                <span className="text-white/60">{EVENT_LABELS[event.action] ?? event.action}</span>{' '}
                · {formatDateTime(event.created_at)} ·{' '}
                {event.actor === 'cron'
                  ? 'automatically'
                  : event.actor === 'guest'
                    ? 'by the guest'
                    : personName(event.actor, data?.people)}
                {event.action === 'updated' &&
                  describeEdit(event.detail ?? {}).map((line) => (
                    <span key={line} className="block pl-2 text-white/35">
                      {line}
                    </span>
                  ))}
                {event.note && <span className="block pl-2 text-white/35">{event.note}</span>}
              </li>
            ))}
          </ol>
        </section>
      )}

      {pending && (
        <ConfirmDialog
          title={pending.title}
          body={pending.body}
          confirmLabel={pending.confirmLabel}
          danger={pending.danger}
          busy={busy}
          onConfirm={() => void setStatus(pending.status)}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}

export default LostFoundDetail;
