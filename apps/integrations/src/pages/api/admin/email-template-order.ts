// Arranging /admin/email-templates: the order of its sections, and which
// templates sit in each and in what order (lib/email/section-routes). A
// template is named by its registry key, or its id when someone made it.

import { orderRoute } from '@/lib/email/section-routes';
import { TEMPLATE_SHELF } from '@/lib/email/sections';
import { BUILT_IN_KEYS, ensurePlaces } from '@/lib/email/templates/list';
import { type APIRoute, isUuidParam } from '@/lib/http/route';

export const prerender = false;

const isTemplateId = (id: unknown): id is string =>
  isUuidParam(id) || (BUILT_IN_KEYS as unknown[]).includes(id);

export const PUT: APIRoute = orderRoute(TEMPLATE_SHELF, isTemplateId, ensurePlaces);
