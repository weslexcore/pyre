// The events an email's event block can feature: what is still to come on
// Momence's public schedule, special events first. For anyone who can write a
// newsletter, a journey or a template to start one from.
//
//   GET -> { events: EmailEventOption[] }

import { requireAnyPage } from '@/lib/auth/admin';
import { listEmailEvents } from '@/lib/email/events/source';
import { type APIRoute, json } from '@/lib/http/route';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requireAnyPage(cookies, [
    '/admin/newsletters',
    '/admin/journeys',
    '/admin/email-templates',
  ]);
  if (gate instanceof Response) return gate;
  const events = await listEmailEvents();
  if (!events) return json({ error: 'Momence could not be reached for the events' }, 502);
  return json({ events });
};
