// The printable count sheet for /admin/inventory/print: a ruled table with
// blank Count and Notes boxes to fill in by hand. Rendered on the server only
// (no client directive). The column headings are a <thead>, which browsers
// repeat on every printed page. The stock on record is left off on purpose,
// so a count is of the shelf and not of the number already there.
import type { PrintSection } from '@/lib/inventory/print';

const COLUMNS = [
  { label: 'Item', width: '21%' },
  { label: 'Category', width: '12%' },
  { label: 'Where stored', width: '15%' },
  { label: 'How to count', width: '27%' },
  { label: 'Count', width: '10%' },
  { label: 'Notes', width: '15%' },
];

const cell = 'border border-black/50 px-2 py-1.5 align-top break-words';

export function InventoryPrint({
  sections,
  printedOn,
}: {
  sections: PrintSection[];
  printedOn: string;
}) {
  return (
    <>
      <header className="mb-3 flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div>
          <h1 className="text-[18pt] leading-tight font-semibold">Inventory count</h1>
          <p className="text-[8pt] text-black/60">Printed {printedOn}</p>
        </div>
        <div className="flex gap-6 text-[10pt]">
          <p>
            Counted by <span className="inline-block w-[2in] border-b border-black" />
          </p>
          <p>
            Date <span className="inline-block w-[1.2in] border-b border-black" />
          </p>
        </div>
      </header>
      <table className="w-full table-fixed border-collapse text-[9.5pt] leading-snug">
        <colgroup>
          {COLUMNS.map((c) => (
            <col key={c.label} style={{ width: c.width }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th key={c.label} scope="col" className={`${cell} text-left font-semibold`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        {sections.map((section) => (
          <tbody key={section.title ?? ''}>
            {section.title !== null && (
              <tr className="break-inside-avoid break-after-avoid">
                <th
                  scope="rowgroup"
                  colSpan={COLUMNS.length}
                  className={`${cell} bg-neutral-200 text-left text-[11pt] font-semibold [print-color-adjust:exact]`}
                >
                  {section.title}{' '}
                  <span className="text-[8.5pt] font-normal">
                    ({section.items.length} {section.items.length === 1 ? 'item' : 'items'})
                  </span>
                </th>
              </tr>
            )}
            {section.items.map((item) => (
              <tr key={item.id} className="h-[0.36in] break-inside-avoid">
                <td className={`${cell} font-semibold`}>{item.name}</td>
                <td className={cell}>{item.category}</td>
                <td className={cell}>{item.location}</td>
                <td className={`${cell} whitespace-pre-wrap`}>{item.count_instructions}</td>
                <td className={cell} />
                <td className={cell} />
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </>
  );
}
