// Where an AI app finds the sign-in endpoints for /mcp (RFC 8414).

import type { APIRoute } from 'astro';
import { serverMetadata } from '@/lib/connected-apps/oauth';
import { json } from '@/lib/http/json';

export const prerender = false;

export const GET: APIRoute = ({ url }) => json(serverMetadata(url.origin));
