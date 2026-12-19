// The fonts, logos, textures, dividers and imported images a social design
// draws with (lib/social/assets), for signed-in people who hold the Social &
// Print page. The middleware has already sent signed-out visitors to the
// login page and put the caller's access in locals. Read-only.

import type { APIRoute } from 'astro';
import { canViewPage } from '@/components/admin/adminTools';
import { loadAsset } from '@/lib/social/assets';
import { SOCIAL_HREF } from '@/lib/social/href';

export const prerender = false;

export const GET: APIRoute = async ({ params, locals }) => {
  const access = locals.adminAccess;
  if (!locals.adminUser || !access || !canViewPage(access, SOCIAL_HREF)) {
    return text('Forbidden', 403);
  }
  const asset = await loadAsset(params.path ?? '');
  if (!asset) return text('Not found', 404);
  return new Response(asset.body, {
    headers: {
      'Content-Type': asset.contentType,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};

function text(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
