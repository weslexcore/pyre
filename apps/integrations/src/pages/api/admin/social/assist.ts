// The design assistant (lib/social/assist): writes a new design from a brief,
// or revises the one open in the editor. Returns a proposal; nothing is saved
// here. Examples are the two most recently changed designs of the same kind.

import type { APIRoute } from 'astro';
import { beginMutation, json } from '@/lib/http/route';
import {
  type DesignChatMessage,
  designAssistAvailable,
  MAX_BRIEF,
  MAX_CHAT_MESSAGES,
  runDesignAssist,
} from '@/lib/social/assist';
import { designFilesSchema, designSizeSchema } from '@/lib/social/schema';
import { isStoreError, listDesigns, readDesign, SOCIAL_HREF } from '@/lib/social/server';
import { DEFAULT_SIZES, isDesignKind } from '@/lib/social/sizes';

export const prerender = false;

const EXAMPLE_COUNT = 2;

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, SOCIAL_HREF);
  if (ready instanceof Response) return ready;
  if (!designAssistAvailable()) {
    return json({ error: 'The design assistant is not available here' }, 503);
  }
  const body = ready.body;
  const mode = body.mode === 'revise' ? 'revise' : 'create';
  const brief = typeof body.brief === 'string' ? body.brief.trim().slice(0, MAX_BRIEF) : '';
  if (!brief) return json({ error: 'Say what to make or change' }, 400);
  const kind = isDesignKind(body.kind) ? body.kind : 'post';
  const sizesParsed = designSizeSchema.array().min(1).max(12).safeParse(body.sizes);
  const sizes = sizesParsed.success
    ? sizesParsed.data
    : DEFAULT_SIZES[kind].map((size) => ({ size, format: 'png' as const }));
  const filesParsed = designFilesSchema.safeParse(body.files);
  if (mode === 'revise' && !filesParsed.success) {
    return json({ error: 'The design to revise is missing' }, 400);
  }
  const chat: DesignChatMessage[] = Array.isArray(body.chat)
    ? (body.chat as unknown[])
        .filter(
          (m): m is DesignChatMessage =>
            !!m &&
            typeof m === 'object' &&
            ((m as DesignChatMessage).role === 'user' ||
              (m as DesignChatMessage).role === 'assistant') &&
            typeof (m as DesignChatMessage).text === 'string'
        )
        .slice(-MAX_CHAT_MESSAGES)
        .map((m) => ({ role: m.role, text: m.text.slice(0, MAX_BRIEF) }))
    : [];

  // House-style examples: recent saved designs of this kind (not the open one).
  const examples: { title: string; files: { html: string; css: string } }[] = [];
  const listed = await listDesigns(ready.gate.access, { kind });
  if (!isStoreError(listed)) {
    for (const summary of listed) {
      if (examples.length >= EXAMPLE_COUNT) break;
      if (typeof body.slug === 'string' && summary.slug === body.slug) continue;
      const design = await readDesign(ready.gate.access, summary.id);
      if (design && !isStoreError(design)) {
        examples.push({ title: design.title, files: design.files });
      }
    }
  }

  try {
    const proposal = await runDesignAssist({
      mode,
      brief,
      kind,
      sizes,
      title: typeof body.title === 'string' ? body.title.slice(0, 200) : undefined,
      files: filesParsed.success ? filesParsed.data : undefined,
      chat,
      examples,
    });
    return json({ proposal });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[SocialAssist] failed:', message);
    const timedOut = /abort|timeout/i.test(message);
    return json(
      {
        error: timedOut
          ? 'The assistant took too long. Try a shorter request, or one change at a time.'
          : 'The assistant could not finish this one. Try again.',
      },
      timedOut ? 504 : 502
    );
  }
};
