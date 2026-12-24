// The sections /admin/newsletters files its newsletters under (lib/email/section-routes).
// Ordering, and filing newsletters, is /api/admin/newsletter-order.

import { sectionRoutes } from '@/lib/email/section-routes';
import { NEWSLETTER_SHELF } from '@/lib/email/sections';
import type { APIRoute } from '@/lib/http/route';

export const prerender = false;

const routes = sectionRoutes(NEWSLETTER_SHELF);

export const POST: APIRoute = routes.POST;
export const PATCH: APIRoute = routes.PATCH;
export const DELETE: APIRoute = routes.DELETE;
