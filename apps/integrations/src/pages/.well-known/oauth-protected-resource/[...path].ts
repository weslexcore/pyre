// What /mcp is and who signs people in for it (RFC 9728). Apps ask at the
// path-suffixed address the 401 names, or at the bare one.

import type { APIRoute } from 'astro';
import { MCP_PATH, resourceMetadata } from '@/lib/connected-apps/oauth';
import { json } from '@/lib/http/json';

export const prerender = false;

export const GET: APIRoute = ({ params, url }) =>
  !params.path || `/${params.path}` === MCP_PATH
    ? json(resourceMetadata(url.origin))
    : json({ error: 'Not found' }, 404);
