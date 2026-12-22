// The sections /admin/journeys files its journeys under (lib/email/section-routes).
// Ordering, and filing journeys, is /api/admin/journey-order.

import { sectionRoutes } from '@/lib/email/section-routes';
import { JOURNEY_SHELF } from '@/lib/email/sections';
import type { APIRoute } from '@/lib/http/route';

export const prerender = false;

const routes = sectionRoutes(JOURNEY_SHELF);

export const POST: APIRoute = routes.POST;
export const PATCH: APIRoute = routes.PATCH;
export const DELETE: APIRoute = routes.DELETE;
