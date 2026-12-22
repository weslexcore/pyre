// An email as someone got it, over their profile. Its links are taken off by the
// server: they would act for the person it was sent to.

import { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from '@/components/admin/ChatIcons';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { Modal, modalPanelClass } from '@/components/admin/Modal';
import { iconButtonClass } from '@/components/admin/ui';
import { etStampWithYear } from '@/lib/client/format';
import type { PersonEmailDto, SentEmailResponse } from '@/lib/email/newsletter/api-types';
import { useJsonOnce } from './useJsonOnce';

export function EmailViewer({ email, onClose }: { email: PersonEmailDto; onClose: () => void }) {
  const id = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const { data, error } = useJsonOnce<SentEmailResponse>(
    `/api/admin/subscribers/email?id=${email.id}`
  );
  // On the body: the drawer moves, and would carry it along.
  return createPortal(
    <Modal
      labelledBy={id}
      onClose={onClose}
      initialFocus={closeRef}
      panelClassName={`${modalPanelClass} flex max-h-[92dvh] max-w-3xl flex-col gap-3 p-4`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={id} className="break-words text-base font-semibold">
            {data?.subject ?? email.title}
          </h2>
          <p className="mt-0.5 text-xs text-white/45">
            Sent {etStampWithYear(email.sentAt)}
            {data?.rebuilt && ' · made again from the newsletter, as Resend no longer has it'}
          </p>
        </div>
        <button
          ref={closeRef}
          type="button"
          aria-label="Close email"
          title="Close"
          className={`${iconButtonClass} shrink-0`}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {!data && !error && <p className="text-sm text-white/50">Loading...</p>}
      {data?.html ? (
        <iframe
          title="Email"
          srcDoc={data.html}
          sandbox=""
          className="h-[72dvh] w-full rounded border border-white/10 bg-white"
        />
      ) : (
        data && (
          <pre className="overflow-y-auto whitespace-pre-wrap break-words text-sm">{data.text}</pre>
        )
      )}
    </Modal>,
    document.body
  );
}
