// The design assistant on /admin/social: writes a new design from a short
// brief ("create"), or changes the open one as asked ("revise"). It returns
// the complete code; nothing is saved until the person presses Save, so the
// history records them as the author. One structured call through AI
// Gateway, with the brand guide and up to two saved designs of the same kind
// as examples; it can read nothing else. Gateway credentials come from
// lib/jev.ts, so it is off wherever Jev is. Server-only.

import { createGateway, generateText, type LanguageModel, Output } from 'ai';
import { z } from 'zod';
import { jevOptions } from '@/lib/jev';
import { brandGuide } from './brand';
import { sanitizeFiles } from './sanitize';
import { MAX_CSS, MAX_HTML } from './schema';
import { DESIGN_KINDS, type DesignKind, type DesignSize, SIZES } from './sizes';

/** Writes good HTML and CSS within the 60s function budget (astro.config.mjs). */
export const DESIGN_ASSIST_MODEL = 'anthropic/claude-sonnet-5.5';

const ASSIST_TIMEOUT_MS = 55_000;
const MAX_OUTPUT_TOKENS = 12_000;
const EXAMPLE_MAX_CHARS = 9_000;
export const MAX_BRIEF = 4_000;
export const MAX_CHAT_MESSAGES = 12;

export type DesignAssistMode = 'create' | 'revise';

export interface DesignChatMessage {
  role: 'assistant' | 'user';
  text: string;
}

export interface DesignAssistRequest {
  mode: DesignAssistMode;
  /** What the person asked for, in their words. */
  brief: string;
  kind: DesignKind;
  sizes: DesignSize[];
  title?: string;
  /** Revise: the code as it stands in the editor (unsaved edits included). */
  files?: { html: string; css: string };
  /** Earlier turns of this conversation in the editor. */
  chat?: DesignChatMessage[];
  /** Saved designs of the same kind, as examples of the house style. */
  examples?: { title: string; files: { html: string; css: string } }[];
}

export interface DesignProposal {
  title: string;
  kind: DesignKind;
  files: { html: string; css: string };
  pages: number;
  summary: string;
  changeNote: string;
  removed: string[];
  model: string;
}

const proposalSchema = z.object({
  title: z.string().describe('A short name for the design, e.g. "Winter hours sign".'),
  kind: z
    .enum(DESIGN_KINDS)
    .describe('What it is: post, story, menu, card, sign, flyer, or template.'),
  html: z
    .string()
    .describe(
      'The complete body markup: one or more <section class="page" data-page="N"> elements. No <html>, <head>, <style> or <script>.'
    ),
  css: z.string().describe('The complete stylesheet for this design, not just what changed.'),
  summary: z
    .string()
    .describe(
      'Your chat reply to the person, one to three plain sentences: what you made or changed, and anything they should check (a date, a price).'
    ),
  changeNote: z
    .string()
    .describe('A short version-history note, e.g. "Moved the hours into two columns".'),
});

function assistModel(): LanguageModel | null {
  const options = jevOptions();
  if (!options) return null;
  return options.apiKey
    ? createGateway({ apiKey: options.apiKey }).languageModel(DESIGN_ASSIST_MODEL)
    : DESIGN_ASSIST_MODEL;
}

export function designAssistAvailable(): boolean {
  return jevOptions() !== null;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n/* …cut for length */` : text;
}

export function buildPrompt(request: DesignAssistRequest): { system: string; prompt: string } {
  const sizes = request.sizes
    .map((entry) => {
      const size = SIZES[entry.size];
      const pages = entry.pages ? ` (pages ${entry.pages.join(', ')})` : '';
      return `${entry.size} ${size.w}×${size.h}px${pages}`;
    })
    .join('; ');
  const examples = (request.examples ?? [])
    .map(
      (example) =>
        `### Example: ${example.title}\n\`\`\`html\n${clip(example.files.html, EXAMPLE_MAX_CHARS)}\n\`\`\`\n\`\`\`css\n${clip(example.files.css, EXAMPLE_MAX_CHARS)}\n\`\`\``
    )
    .join('\n\n');
  const system = `You design Pyre's social posts, menus, signs and cards as HTML and CSS.

${brandGuide()}
${examples ? `\n## Saved designs of this kind, for the house style\n${examples}\n` : ''}
## Your answer
Return the whole design every time: complete markup and a complete stylesheet that work alone.
Keep the person's words exactly when they give them (hours, prices, names); never invent prices,
dates, phone numbers or offers they did not give: write a short placeholder in [brackets] instead
and mention it in your summary. Keep the code tidy and readable: people will edit it by hand.`;

  const chat = (request.chat ?? [])
    .slice(-MAX_CHAT_MESSAGES)
    .map((message) => `${message.role === 'user' ? 'Person' : 'You'}: ${message.text}`)
    .join('\n');
  const prompt =
    request.mode === 'create'
      ? `Make a new ${request.kind}${request.title ? ` called "${request.title}"` : ''}.
Artboards: ${sizes}. The design must read well at every one of them.
${chat ? `\nThe conversation so far:\n${chat}\n` : ''}
What they asked for:
${request.brief}`
      : `Change this ${request.kind}${request.title ? ` ("${request.title}")` : ''} as asked.
Artboards: ${sizes}. Keep everything they did not ask to change.
${chat ? `\nThe conversation so far:\n${chat}\n` : ''}
The design now:
\`\`\`html
${request.files?.html ?? ''}
\`\`\`
\`\`\`css
${request.files?.css ?? ''}
\`\`\`

What they asked for:
${request.brief}`;
  return { system, prompt };
}

export async function runDesignAssist(
  request: DesignAssistRequest,
  options: { model?: LanguageModel } = {}
): Promise<DesignProposal> {
  const model = options.model ?? assistModel();
  if (!model) throw new Error('The design assistant is not available here');
  const { system, prompt } = buildPrompt(request);
  const { output } = await generateText({
    model,
    system,
    prompt,
    output: Output.object({ schema: proposalSchema }),
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    abortSignal: AbortSignal.timeout(ASSIST_TIMEOUT_MS),
  });
  const clean = sanitizeFiles({
    html: output.html.slice(0, MAX_HTML),
    css: output.css.slice(0, MAX_CSS),
  });
  return {
    title: output.title.trim().slice(0, 200) || request.title || 'Untitled design',
    kind: output.kind,
    files: clean.files,
    pages: clean.pages,
    summary: output.summary.trim(),
    changeNote: output.changeNote.trim().slice(0, 500),
    removed: clean.removed,
    model: DESIGN_ASSIST_MODEL,
  };
}
