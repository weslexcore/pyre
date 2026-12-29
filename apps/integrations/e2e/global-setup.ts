// Before the run: forget unexpected upstream requests a previous run left on a
// reused mock server (playwright.config.ts reuses servers locally), and clear
// the boards that runs cut short left in the database, which is kept between
// runs. Every test clears its own; enough of the rest and the app can't list
// them all in one request. The newsletter's big list goes too: it can't when
// its test ends, with other sends going to everyone subscribed, and every
// issue the next runs send would go to it.

import { supabaseAdmin } from '@pyre/e2e-utils';
import { mockServerClient } from '@pyre/e2e-utils/server';
import { SUPABASE } from './env';
import { MOCK_URL } from './ports';

const mock = mockServerClient(MOCK_URL);

/** Older than this, a leftover is not something a run going on beside this one is using. */
const LEFTOVER_MS = 60 * 60 * 1000;

export default async function globalSetup() {
  await mock.clearUnexpected();

  const db = supabaseAdmin(SUPABASE);
  const before = new Date(Date.now() - LEFTOVER_MS).toISOString();
  const { data } = await db
    .from('boards')
    .select('id')
    .like('slug', 'e2e-%')
    .lt('created_at', before)
    .throwOnError();
  for (const { id } of (data ?? []) as { id: string }[]) {
    await db.from('board_cards').delete().eq('board_id', id).throwOnError();
    await db.from('boards').delete().eq('id', id).throwOnError();
  }
  await db
    .from('newsletter_subscribers')
    .delete()
    .like('email', 'bulk-%@e2e.test')
    .lt('created_at', before)
    .throwOnError();
}
