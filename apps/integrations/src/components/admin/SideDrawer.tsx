// Something from a list, opened over it: a right-hand panel on a desk and a
// bottom sheet on a phone, moving as a task's drawer does (boards/CardDrawer,
// which has its own because closing one saves it first). Escape, the backdrop,
// Close and a pull down on a phone all close it.

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from './ChatIcons';
import { slideDrawerAway } from './drawerMotion';
import { iconButtonClass } from './ui';
import { useSheetSwipe } from './useSheetSwipe';

export function SideDrawer({
  title,
  meta,
  actions,
  canClose = () => true,
  onClose,
  children,
}: {
  title: string;
  /** Under the title: its status. */
  meta?: ReactNode;
  /** Icon buttons before Close. */
  actions?: ReactNode;
  /** Whether Escape should close it right now (not while a confirm is up over it). */
  canClose?: () => boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [closing, setClosing] = useState(false);

  const close = async () => {
    if (closing) return;
    setClosing(true);
    await slideDrawerAway(panelRef.current);
    onClose();
  };
  const latest = useRef({ close, canClose });
  latest.current = { close, canClose };

  useEffect(() => {
    const opener = document.activeElement;
    // Focusing a moving panel must not scroll it into view mid-animation.
    closeRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && latest.current.canClose()) void latest.current.close();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, []);

  useSheetSwipe(panelRef, {
    enabled: !closing,
    requestClose: async () => {
      setClosing(true);
      return true;
    },
    onClosed: onClose,
  });

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-end overflow-clip sm:items-stretch">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close"
        disabled={closing}
        onClick={() => void close()}
        className="absolute inset-0 h-full w-full cursor-default bg-black/70"
      />
      <div
        ref={panelRef}
        inert={closing}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="card-drawer-panel relative max-h-[92vh] w-full overflow-x-hidden overflow-y-auto overscroll-contain rounded-t-lg border border-white/15 bg-[var(--pyre-black)] p-4 shadow-xl sm:max-h-none sm:max-w-2xl sm:rounded-none sm:rounded-l-lg"
      >
        <div
          aria-hidden="true"
          className="touch-only mx-auto mb-3 h-1 w-9 rounded-full bg-white/25 sm:hidden"
        />
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className="font-primary-semibold break-words text-lg text-[var(--pyre-creme)]"
            >
              {title}
            </h2>
            {meta && <div className="mt-1.5 flex flex-wrap items-center gap-2">{meta}</div>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {actions}
            <button
              ref={closeRef}
              type="button"
              aria-label="Close"
              title="Close"
              className={iconButtonClass}
              onClick={() => void close()}
            >
              <CloseIcon />
            </button>
          </div>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}
