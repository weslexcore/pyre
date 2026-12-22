// The sections /admin/email-templates files its templates under (lib/email/section-routes).
// Ordering, and filing templates, is /api/admin/email-template-order.

import { sectionRoutes } from '@/lib/email/section-routes';
import { TEMPLATE_SHELF } from '@/lib/email/sections';
import type { APIRoute } from '@/lib/http/route';

export const prerender = false;

const routes = sectionRoutes(TEMPLATE_SHELF);

export const POST: APIRoute = routes.POST;
export const PATCH: APIRoute = routes.PATCH;
export const DELETE: APIRoute = routes.DELETE;
