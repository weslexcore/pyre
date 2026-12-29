// The sections a person groups the artifacts in their library under
// (lib/email/section-routes, an owned shelf: nobody sees or changes anyone
// else's). Ordering, and filing artifacts, is /api/admin/agent-artifact-order.

import { sectionRoutes } from '@/lib/email/section-routes';
import { ARTIFACT_SHELF } from '@/lib/email/sections';
import type { APIRoute } from '@/lib/http/route';

export const prerender = false;

const routes = sectionRoutes(ARTIFACT_SHELF);

export const POST: APIRoute = routes.POST;
export const PATCH: APIRoute = routes.PATCH;
export const DELETE: APIRoute = routes.DELETE;
