// Arranging a person's artifact library (/admin/ask/artifacts): the order of
// their sections, and which artifacts sit in each and in what order
// (lib/email/section-routes). An artifact shared with them is filed for them
// alone; one they may not open is left out.

import { orderRoute } from '@/lib/email/section-routes';
import { ARTIFACT_SHELF } from '@/lib/email/sections';
import { type APIRoute, isUuidParam } from '@/lib/http/route';
import { ensureArtifactPlaces } from '@/lib/pyre-agent/artifact-places';

export const prerender = false;

export const PUT: APIRoute = orderRoute(ARTIFACT_SHELF, isUuidParam, ensureArtifactPlaces);
