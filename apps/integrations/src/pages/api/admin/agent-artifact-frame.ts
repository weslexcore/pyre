// The shell an artifact is drawn inside (lib/pyre-agent/artifact-frame). A
// static page with no data in it: the dashboard page hands it the artifact
// by message. What matters is the header: its policy is inherited by the
// artifact's frame and is what keeps that frame off the network.
//
//   GET → text/html

import type { APIRoute } from 'astro';
import { requirePage } from '@/lib/auth/admin';
import { ARTIFACT_CSP, ARTIFACT_SHELL_HTML } from '@/lib/pyre-agent/artifact-frame';
import { PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requirePage(cookies, PYRE_AGENT_HREF);
  if (gate instanceof Response) return gate;
  return new Response(ARTIFACT_SHELL_HTML, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': ARTIFACT_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'private, max-age=300',
    },
  });
};
