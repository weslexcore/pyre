// Reading more rows than one request returns. PostgREST answers at most 1000
// (max_rows in apps/supabase/config.toml) and says nothing about the rest, so
// a bigger .limit() is quietly ignored and anything counted from the rows stops
// at 1000. Where only the counts are wanted, count in Postgres instead.

/** Rows per request: the server's own cap, so a short page means the end. */
export const ROW_PAGE = 1000;

/** A query that is filtered and ordered, and still needs its window. */
export interface Pageable<E> {
  range(from: number, to: number): PromiseLike<{ data: unknown[] | null; error: E | null }>;
}

/**
 * Every row of a query, up to `max` (a multiple of ROW_PAGE). `query` builds it
 * afresh for each page, ordered by something unique (end on `id`) so that pages
 * neither repeat nor skip a row.
 */
export async function allRows<T, E = { message: string }>(
  query: () => Pageable<E>,
  max = Number.POSITIVE_INFINITY
): Promise<{ data: T[]; error: E | null }> {
  const rows: T[] = [];
  while (rows.length < max) {
    const { data, error } = await query().range(rows.length, rows.length + ROW_PAGE - 1);
    if (error) return { data: [], error };
    rows.push(...((data ?? []) as T[]));
    if ((data?.length ?? 0) < ROW_PAGE) break;
  }
  return { data: rows, error: null };
}
