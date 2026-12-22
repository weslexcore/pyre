// Before the run: forget unexpected upstream requests a previous run left on a
// reused mock server (playwright.config.ts reuses servers locally), and clear
// the boards that runs cut short left in the database, which is kept between
// runs. Every test clears its own; enough of the rest and the app can't list
// them all in one request.

import { supabaseAdmin } from '@pyre/e2e-utils';
import { mockServerClient } from '@pyre/e2e-utils/server';
import { SUPABASE } from './env';
import { MOCK_URL } from './ports';

const mock = mockServerClient(MOCK_URL);

/** Older than this, a board is not one a run going on beside this one is using. */
const LEFTOVER_MS = 60 * 60 * 1000;

export default async function globalSetup() {
  await mock.clearUnexpected();

  const db = supabaseAdmin(SUPABASE);
  const { data } = await db
    .from('boards')
    .select('id')
    .like('slug', 'e2e-%')
    .lt('created_at', new Date(Date.now() - LEFTOVER_MS).toISOString())
    .throwOnError();
  for (const { id } of (data ?? []) as { id: string }[]) {
    await db.from('board_cards').delete().eq('board_id', id).throwOnError();
    await db.from('boards').delete().eq('id', id).throwOnError();
  }
}
