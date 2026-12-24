// Arranging /admin/newsletters: the order of its sections, and which newsletters sit
// in each and in what order (lib/email/section-routes).

import { orderRoute } from '@/lib/email/section-routes';
import { NEWSLETTER_SHELF } from '@/lib/email/sections';
import type { APIRoute } from '@/lib/http/route';

export const prerender = false;

export const PUT: APIRoute = orderRoute(NEWSLETTER_SHELF);
