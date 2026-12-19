/** Export file names, shared by the Playwright renderer and the browser export in the hosted shell. */

interface NamedEntry {
  size: string;
  format: string;
  filename?: string;
}

/** Export file base name: post title + size (e.g. "menu-drinks-sheet-letter"),
 *  or the entry's explicit filename override when provided. */
export function exportBaseName(postName: string, entry: NamedEntry): string {
  return entry.filename ?? `${postName}-${entry.size}`;
}

/** File name for one rendered page. Single-page posts get a clean name; page 2+ are suffixed. */
export function exportFileName(postName: string, entry: NamedEntry, page: number): string {
  const suffix = page > 1 ? `-${page}` : '';
  return `${exportBaseName(postName, entry)}${suffix}.${entry.format}`;
}
