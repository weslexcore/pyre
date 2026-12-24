import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import type { Components } from 'react-markdown';
import type { TextAlign } from '@/lib/email/journeys/schema';
import { COLORS } from './colors';

// A Markdown table in an email: a rule under the header and a hairline between
// rows, no boxes. Its outer edges line up with the text around it. Everything
// is inline on the cells, since mail clients drop stylesheets and Outlook
// doesn't pass text styles down into a table.

/** Marks a row, and each cell after its first, for the email's plain text part (render-text). */
export const TABLE_ROW_CLASS = 'md-row';
export const NEXT_CELL_CLASS = 'md-next';

const HEADER_RULE = '1px solid #6b675c';
const ROW_RULE = '1px solid #3d3a31';

const cell = {
  color: COLORS.creme,
  fontSize: '15px',
  lineHeight: '22px',
  padding: '8px 12px',
  textAlign: 'left' as TextAlign,
  verticalAlign: 'top',
};

type Cell = ReactElement<{ style?: object; className?: string }>;

/** A row's cells: the outer two reach the edges, and each after the first is marked. */
function cells(children: ReactNode): ReactNode {
  // Markdown leaves line breaks between them.
  const all = Children.toArray(children).filter((c): c is Cell => isValidElement(c));
  return all.map((element, i) =>
    cloneElement(element, {
      className: i > 0 ? NEXT_CELL_CLASS : undefined,
      style: {
        ...element.props.style,
        ...(i === 0 && { paddingLeft: 0 }),
        ...(i === all.length - 1 && { paddingRight: 0 }),
      },
    })
  );
}

/**
 * The table parts of a Markdown renderer. A column lined up in the Markdown
 * (`| ---: |`) keeps that; the rest follow `align`, the block's own.
 */
export function markdownTable(align: TextAlign = 'left'): Components {
  const base = { ...cell, textAlign: align };
  return {
    table: ({ children }) => (
      <table
        cellPadding={0}
        cellSpacing={0}
        style={{ borderCollapse: 'collapse', margin: '0 0 20px', width: '100%' }}
      >
        {children}
      </table>
    ),
    tr: ({ children }) => <tr className={TABLE_ROW_CLASS}>{cells(children)}</tr>,
    th: ({ children, className, style }) => (
      <th
        className={className}
        style={{ ...base, borderBottom: HEADER_RULE, fontWeight: 600, ...style }}
      >
        {children}
      </th>
    ),
    td: ({ children, className, style }) => (
      <td className={className} style={{ ...base, borderBottom: ROW_RULE, ...style }}>
        {children}
      </td>
    ),
  };
}
