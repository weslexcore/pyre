import { describe, expect, it } from 'vitest';
import { NOTE_CHUNK, ROW_PAGE, rowsForNotes } from './rows';

interface Row {
  id: number;
  note_id: string;
}

/** A table that, like PostgREST, never answers more than ROW_PAGE rows. */
function table(rows: Row[]) {
  const calls: { ids: string[]; from: number; to: number }[] = [];
  const query = (ids: string[]) => ({
    range: async (from: number, to: number) => {
      calls.push({ ids, from, to });
      const matched = rows.filter((r) => ids.includes(r.note_id));
      return { data: matched.slice(from, Math.min(to + 1, from + ROW_PAGE)), error: null };
    },
  });
  return { calls, query };
}

describe('rowsForNotes', () => {
  it('reads nothing for no notes', async () => {
    const t = table([]);
    expect(await rowsForNotes<Row>([], t.query)).toEqual({ data: [], error: null });
    expect(t.calls).toHaveLength(0);
  });

  it('returns the rows past the first page, newest included', async () => {
    const rows = Array.from({ length: ROW_PAGE + 107 }, (_, id) => ({ id, note_id: 'a' }));
    const t = table(rows);
    const { data, error } = await rowsForNotes<Row>(['a'], t.query);
    expect(error).toBeNull();
    expect(data).toHaveLength(ROW_PAGE + 107);
    expect(data.at(-1)?.id).toBe(ROW_PAGE + 106);
    expect(t.calls.map((c) => c.from)).toEqual([0, ROW_PAGE]);
  });

  it('asks again after a page that is exactly full', async () => {
    const t = table(Array.from({ length: ROW_PAGE }, (_, id) => ({ id, note_id: 'a' })));
    const { data } = await rowsForNotes<Row>(['a'], t.query);
    expect(data).toHaveLength(ROW_PAGE);
    expect(t.calls).toHaveLength(2);
  });

  it("reads the notes in chunks and keeps each note's order", async () => {
    const ids = Array.from({ length: NOTE_CHUNK + 5 }, (_, i) => `n${i}`);
    const rows = ids.flatMap((note_id, i) => [
      { id: i * 2, note_id },
      { id: i * 2 + 1, note_id },
    ]);
    const t = table(rows);
    const { data } = await rowsForNotes<Row>(ids, t.query);
    expect(t.calls.map((c) => c.ids.length)).toEqual([NOTE_CHUNK, 5]);
    expect(data).toHaveLength(rows.length);
    const last = data.filter((r) => r.note_id === `n${NOTE_CHUNK + 4}`).map((r) => r.id);
    expect(last).toEqual([(NOTE_CHUNK + 4) * 2, (NOTE_CHUNK + 4) * 2 + 1]);
  });

  it('reports a failed read and returns no partial rows', async () => {
    const boom = { message: 'boom' };
    const { data, error } = await rowsForNotes<Row>(['a'], () => ({
      range: async () => ({ data: null, error: boom }),
    }));
    expect(data).toEqual([]);
    expect(error).toBe(boom);
  });
});
