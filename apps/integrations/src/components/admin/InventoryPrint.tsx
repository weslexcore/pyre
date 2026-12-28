// The printable count sheet for /admin/inventory/print: a ruled table with
// blank Count and Notes boxes to fill in by hand. The stock on record is left
// off on purpose, so a count is of the shelf and not of the number already
// there.
import type { PrintSection } from '@/lib/inventory/print';
import { PrintGroupRow, PrintHeader, PrintRow, PrintTable, printCell } from './PrintSheet';

const COLUMNS = [
  { label: 'Item', width: '21%' },
  { label: 'Category', width: '12%' },
  { label: 'Where stored', width: '15%' },
  { label: 'How to count', width: '27%' },
  { label: 'Count', width: '10%' },
  { label: 'Notes', width: '15%' },
];

export function InventoryPrint({
  sections,
  printedOn,
}: {
  sections: PrintSection[];
  printedOn: string;
}) {
  return (
    <>
      <PrintHeader title="Inventory count" printedOn={printedOn} byLabel="Counted by" />
      <PrintTable columns={COLUMNS}>
        {sections.map((section) => (
          <tbody key={section.title ?? ''}>
            {section.title !== null && (
              <PrintGroupRow span={COLUMNS.length}>
                {section.title}{' '}
                <span className="text-[8.5pt] font-normal">
                  ({section.items.length} {section.items.length === 1 ? 'item' : 'items'})
                </span>
              </PrintGroupRow>
            )}
            {section.items.map((item) => (
              <PrintRow key={item.id}>
                <td className={`${printCell} font-semibold`}>{item.name}</td>
                <td className={printCell}>{item.category}</td>
                <td className={printCell}>{item.location}</td>
                <td className={`${printCell} whitespace-pre-wrap`}>{item.count_instructions}</td>
                <td className={printCell} />
                <td className={printCell} />
              </PrintRow>
            ))}
          </tbody>
        ))}
      </PrintTable>
    </>
  );
}
