// A photo from the public web in something Pyre Agent wrote:
//
//   GET ?u=<https address>&s=<signature> → the image
//
// Only addresses the agent's web tools signed are fetched (lib/media/
// web-image). Anyone with dashboard access may load one: it is a public
// picture, and the comment or chat holding it has its own rules.

import type { APIRoute } from 'astro';
import { requireStaff } from '@/lib/auth/admin';
import { json } from '@/lib/http/route';
import { fetchWebImage, signedWebImageUrl } from '@/lib/media/web-image';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requireStaff(cookies);
  if (gate instanceof Response) return gate;

  const address = signedWebImageUrl(url.searchParams);
  if (!address) return json({ error: 'That is not an image Pyre Agent found' }, 403);

  try {
    const image = await fetchWebImage(address);
    return new Response(image.bytes, {
      headers: {
        'Content-Type': image.type,
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
        // Opened on its own it is a picture and nothing else.
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    console.warn('[web-image]', error instanceof Error ? error.message : error);
    return json({ error: 'That image could not be loaded' }, 502);
  }
};
