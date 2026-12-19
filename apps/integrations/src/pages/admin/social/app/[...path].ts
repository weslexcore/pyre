// Serves the built social authoring tool (apps/social) to the Social page's
// frame: the preview shell, every post page, and their fonts, images, and
// scripts. The middleware has already sent signed-out visitors to the login
// page and put the caller's access in locals; this checks the Social page
// grant on every file, so a link to a post page is no way around it.
// Read-only (GET/HEAD), so no same-origin check is needed.

import type { APIRoute } from 'astro';
import { canViewPage, SOCIAL_HREF } from '@/components/admin/adminTools';
import { bundleKey, cacheControlFor, loadSocialBundle } from '@/lib/social/hosted';

export const GET: APIRoute = async ({ params, locals }) => {
  const access = locals.adminAccess;
  if (!locals.adminUser || !access || !canViewPage(access, SOCIAL_HREF)) {
    return text('Forbidden', 403);
  }

  const bundle = await loadSocialBundle();
  if (!bundle) {
    return text('The social app is not built. Run: yarn workspace @pyre/social build', 404);
  }

  const key = bundleKey(params.path);
  const file = key ? bundle.files[key] : undefined;
  if (!file) return text('Not found', 404);

  return new Response(Buffer.from(file.base64, 'base64'), {
    headers: {
      'Content-Type': file.type,
      'Cache-Control': cacheControlFor(file),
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
