import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadPostConfig, type PostConfig, type TransitionConfig } from './config.ts';

export interface PostManifestEntry {
  name: string;
  pages: number;
  exports: {
    size: string;
    format: string;
    duration?: number;
    filename?: string;
    transparent?: boolean;
    pages?: number[];
  }[];
  settleMs?: number;
  pageDurations?: number[];
  transition?: TransitionConfig;
  transitions?: (TransitionConfig | null)[];
}

export interface PostsManifest {
  posts: PostManifestEntry[];
  /**
   * True in the build served from the admin dashboard (scripts/build.ts). There is no
   * render server there, so the preview shell exports in the browser and leaves MP4 and
   * saved durations/transitions to the local dev app.
   */
  hosted?: boolean;
}

/**
 * Every post under posts/, with its merged config (TS defaults + post.local.json sidecar).
 * The dev server serves this as /__posts.json; the hosted build writes it as a file.
 */
export async function readPostsManifest(projectRoot: string): Promise<PostManifestEntry[]> {
  const dir = resolve(projectRoot, 'posts');
  const entries = await readdir(dir, { withFileTypes: true });
  const posts: PostManifestEntry[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    try {
      const config = await loadPostConfig(entry.name, projectRoot);
      posts.push(serializePost(config));
    } catch {
      posts.push({ name: entry.name, pages: 1, exports: [] });
    }
  }
  return posts;
}

function serializePost(config: PostConfig): PostManifestEntry {
  return {
    name: config.name,
    pages: config.pages ?? 1,
    exports: config.exports.map((e) => ({
      size: e.size,
      format: e.format,
      duration: e.duration,
      filename: e.filename,
      transparent: e.transparent,
      pages: e.pages,
    })),
    settleMs: config.settleMs,
    pageDurations: config.pageDurations,
    transition: config.transition,
    transitions: config.transitions,
  };
}
