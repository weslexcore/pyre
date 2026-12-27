// The sections a person groups their own Pyre Agent routines under
// (lib/email/section-routes, an owned shelf: nobody sees or changes anyone
// else's). Ordering, and filing routines, is /api/admin/agent-routine-order.

import { sectionRoutes } from '@/lib/email/section-routes';
import { ROUTINE_SHELF } from '@/lib/email/sections';
import type { APIRoute } from '@/lib/http/route';

export const prerender = false;

const routes = sectionRoutes(ROUTINE_SHELF);

export const POST: APIRoute = routes.POST;
export const PATCH: APIRoute = routes.PATCH;
export const DELETE: APIRoute = routes.DELETE;
