// GET reads everyone's phone number from Momence, so the Subscribers table can
// show, sort and filter by them (lib/momence/phones). The table asks for this
// when its answer says phonesReady is false: it can take a few seconds, and the
// table doesn't wait for it. ?fresh=1 reads Momence again whatever is cached.

import { type APIRoute, beginRead, json } from '@/lib/http/route';
import { cachedPhones, loadPhones } from '@/lib/momence/phones';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, '/admin/subscribers');
  if (ready instanceof Response) return ready;
  try {
    const fresh = url.searchParams.get('fresh') === '1';
    if (fresh || !(await cachedPhones())) await loadPhones();
    return json({ ok: true });
  } catch (error) {
    console.error('[Subscribers] could not read phone numbers from Momence', error);
    return json({ error: "Phone numbers couldn't be read from Momence" }, 502);
  }
};
