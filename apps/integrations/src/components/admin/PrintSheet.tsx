// The parts of a sheet printed to be filled in by hand (the inventory count,
// the orders' delivery checklist): a title with blanks for who and when, and
// a ruled table whose headings the browser repeats on every page. Rendered on
// the server only, inside PrintLayout.
import type { ReactNode } from 'react';

export const printCell = 'border border-black/50 px-2 py-1.5 align-top break-words';

export function PrintHeader({
  title,
  printedOn,
  byLabel,
}: {
  title: string;
  printedOn: string;
  /** What the person filling it in did: "Counted by". */
  byLabel: string;
}) {
  return (
    <header className="mb-3 flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
      <div>
        <h1 className="text-[18pt] leading-tight font-semibold">{title}</h1>
        <p className="text-[8pt] text-black/60">Printed {printedOn}</p>
      </div>
      <div className="flex gap-6 text-[10pt]">
        <p>
          {byLabel} <span className="inline-block w-[2in] border-b border-black" />
        </p>
        <p>
          Date <span className="inline-block w-[1.2in] border-b border-black" />
        </p>
      </div>
    </header>
  );
}

export interface PrintColumn {
  label: string;
  width: string;
}

/** The table; its children are a <tbody> per group. */
export function PrintTable({
  columns,
  children,
}: {
  columns: readonly PrintColumn[];
  children: ReactNode;
}) {
  return (
    <table className="w-full table-fixed border-collapse text-[9.5pt] leading-snug">
      <colgroup>
        {columns.map((c) => (
          <col key={c.label} style={{ width: c.width }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.label} scope="col" className={`${printCell} text-left font-semibold`}>
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      {children}
    </table>
  );
}

/** A shaded row naming the group under it, kept on the page with its first row. */
export function PrintGroupRow({ span, children }: { span: number; children: ReactNode }) {
  return (
    <tr className="break-inside-avoid break-after-avoid">
      <th
        scope="rowgroup"
        colSpan={span}
        className={`${printCell} bg-neutral-200 text-left text-[11pt] font-semibold [print-color-adjust:exact]`}
      >
        {children}
      </th>
    </tr>
  );
}

/** One row to fill in, tall enough to write on. */
export function PrintRow({ children }: { children: ReactNode }) {
  return <tr className="h-[0.36in] break-inside-avoid">{children}</tr>;
}
