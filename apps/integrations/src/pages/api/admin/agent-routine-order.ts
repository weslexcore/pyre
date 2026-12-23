// Arranging a person's own Pyre Agent routines (/admin/ask/routines): the order
// of their sections, and which routines sit in each and in what order
// (lib/email/section-routes).

import { orderRoute } from '@/lib/email/section-routes';
import { ROUTINE_SHELF } from '@/lib/email/sections';
import type { APIRoute } from '@/lib/http/route';

export const prerender = false;

export const PUT: APIRoute = orderRoute(ROUTINE_SHELF);
