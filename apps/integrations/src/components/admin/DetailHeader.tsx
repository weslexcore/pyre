// The header row of an admin detail page: the title block (back link, the
// page's own heading or name input, a summary line) and its actions. On
// phones the actions stack below the title so it keeps the full width; a
// wrapping row squeezed the journey name to a sliver (#386). From sm up they
// share one row, actions on the right. Callers keep their own card or
// <header> around it, and their own heading tag and typography.
import type { ReactNode } from 'react';
import { BackLink } from './BackLink';

export function DetailHeader({
  back,
  title,
  meta,
  actions,
}: {
  /** The list this page came from; label without the arrow: "All journeys". */
  back?: { href: string; label: string };
  /** The page's own heading element, or an input where the title is editable. */
  title: ReactNode;
  /** The summary line under the title. */
  meta?: ReactNode;
  /** Buttons or switches: right of the title from sm up, below it on phones. */
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 sm:flex-1">
        {back && (
          <div className="mb-2">
            <BackLink href={back.href}>{back.label}</BackLink>
          </div>
        )}
        {title}
        {meta}
      </div>
      {/* A plain wrapper, so a lone link or button doesn't stretch full width when stacked. */}
      {actions && <div>{actions}</div>}
    </div>
  );
}
