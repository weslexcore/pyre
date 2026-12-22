// Reading every row that hangs off a set of notes (a thread's entries, media,
// reactions). PostgREST answers at most 1000 rows per request (max_rows in
// apps/supabase/config.toml) and says nothing about the rest, so one
// `.in('note_id', ids)` across the whole log silently loses its newest rows
// once the log has grown past that: a reply saved a moment ago is missing
// from the next read. The ids are read in chunks, which also keeps each
// request's URL short, and each chunk is paged until it runs out.

/** Notes per request. */
export const NOTE_CHUNK = 100;
/** Rows per page: the server's own cap, so a short page means the end. */
export const ROW_PAGE = 1000;

/** A query that is filtered and ordered, and still needs its window. */
interface Pageable<E> {
  range(from: number, to: number): PromiseLike<{ data: unknown[] | null; error: E | null }>;
}

/**
 * Every row `query` matches for `noteIds`. `query` gets one chunk of ids and
 * returns the filtered query, ordered by something unique (end on `id`) so
 * pages neither repeat nor skip a row. A note's rows all come from one
 * chunk, so they keep the query's order; rows of different notes do not.
 */
export async function rowsForNotes<T, E = { message: string }>(
  noteIds: readonly string[],
  query: (ids: string[]) => Pageable<E>
): Promise<{ data: T[]; error: E | null }> {
  const chunks: string[][] = [];
  for (let at = 0; at < noteIds.length; at += NOTE_CHUNK) {
    chunks.push(noteIds.slice(at, at + NOTE_CHUNK));
  }
  const results = await Promise.all(
    chunks.map(async (ids) => {
      const rows: T[] = [];
      for (let from = 0; ; from += ROW_PAGE) {
        const { data, error } = await query(ids).range(from, from + ROW_PAGE - 1);
        if (error) return { rows, error };
        const page = (data ?? []) as T[];
        rows.push(...page);
        if (page.length < ROW_PAGE) return { rows, error: null };
      }
    })
  );
  const failed = results.find((r) => r.error);
  if (failed?.error) return { data: [], error: failed.error };
  return { data: results.flatMap((r) => r.rows), error: null };
}
