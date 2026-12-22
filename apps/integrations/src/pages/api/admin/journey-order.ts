// Arranging /admin/journeys: the order of its sections, and which journeys sit
// in each and in what order (lib/email/section-routes).

import { JOURNEY_ID_RE } from '@/lib/email/journeys/schema';
import { orderRoute } from '@/lib/email/section-routes';
import { JOURNEY_SHELF } from '@/lib/email/sections';
import type { APIRoute } from '@/lib/http/route';

export const prerender = false;

const isJourneyId = (id: unknown): id is string => typeof id === 'string' && JOURNEY_ID_RE.test(id);

export const PUT: APIRoute = orderRoute(JOURNEY_SHELF, isJourneyId);
