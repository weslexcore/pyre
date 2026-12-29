import { describe, expect, it } from 'vitest';
import { allRows } from './all-rows';

/** A table of `size` rows that answers at most 1000 at a time, as PostgREST does. */
const table = (size: number) => {
  const asked: number[] = [];
  const query = () => ({
    range: async (from: number, to: number) => {
      asked.push(from);
      const count = Math.max(0, Math.min(size, to + 1, from + 1000) - from);
      return { data: Array.from({ length: count }, (_, i) => from + i), error: null };
    },
  });
  return { asked, query };
};

describe('allRows', () => {
  it.each([0, 999, 1000, 2500])('reads all of %i rows, once each', async (size) => {
    const { data } = await allRows<number>(table(size).query);
    expect(data).toEqual(Array.from({ length: size }, (_, i) => i));
  });

  it('stops at the most it was asked for', async () => {
    const { asked, query } = table(5000);
    expect((await allRows(query, 2000)).data).toHaveLength(2000);
    expect(asked).toEqual([0, 1000]);
  });

  it('returns an error rather than some of the rows', async () => {
    const error = { message: 'boom' };
    const query = () => ({
      range: async (from: number) =>
        from === 0 ? { data: Array(1000).fill(0), error: null } : { data: null, error },
    });
    expect(await allRows(query)).toEqual({ data: [], error });
  });
});
