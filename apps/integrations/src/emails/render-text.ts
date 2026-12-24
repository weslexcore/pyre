import { render } from '@react-email/components';
import type { ReactElement } from 'react';
import { NEXT_CELL_CLASS, TABLE_ROW_CLASS } from './components/markdownTable';

// A designed email's plain text part. The renderer's own rules run a table's
// cells together ("SessionDayPrice"), since most tables in an email are only
// layout; a Markdown table is read row by row, its cells set apart.

export function renderText(element: ReactElement): Promise<string> {
  return render(element, {
    plainText: true,
    htmlToTextOptions: {
      selectors: [
        {
          selector: `tr.${TABLE_ROW_CLASS}`,
          format: 'block',
          options: { leadingLineBreaks: 1, trailingLineBreaks: 1 },
        },
        {
          selector: `.${NEXT_CELL_CLASS}`,
          format: 'inlineSurround',
          options: { prefix: ' | ' },
        },
      ],
    },
  });
}
