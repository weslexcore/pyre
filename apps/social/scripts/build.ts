/* Static build of the preview shell and every post, served from the admin dashboard's Social page
   (apps/integrations, /admin/social). The dashboard serves the files itself, behind its sign-in and
   page grants, from the single bundle this writes: dist/hosted-bundle.json.

     yarn workspace @pyre/social build
     SOCIAL_BASE=/ yarn workspace @pyre/social build   # to try dist/site with any static server */

import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { build } from 'vite';
import { type PostsManifest, readPostsManifest } from './lib/posts-manifest.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const DIST = resolve(PROJECT_ROOT, 'dist');
const SITE = resolve(DIST, 'site');
const BUNDLE_PATH = resolve(DIST, 'hosted-bundle.json');

/** Where apps/integrations mounts the site (src/pages/admin/social/app/[...path].ts). */
const BASE = process.env.SOCIAL_BASE ?? '/admin/social/app/';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};

interface HostedBundle {
  base: string;
  builtAt: string;
  files: Record<string, { type: string; base64: string; immutable: boolean }>;
}

async function main(): Promise<void> {
  const posts = await readPostsManifest(PROJECT_ROOT);
  const input: Record<string, string> = {
    preview: resolve(PROJECT_ROOT, 'preview/index.html'),
  };
  for (const post of posts) {
    input[`posts/${post.name}`] = resolve(PROJECT_ROOT, 'posts', post.name, 'index.html');
  }

  await rm(DIST, { recursive: true, force: true });
  await build({
    root: PROJECT_ROOT,
    base: BASE,
    configFile: false,
    appType: 'mpa',
    logLevel: 'warn',
    plugins: [tailwindcss()],
    build: {
      outDir: SITE,
      emptyOutDir: true,
      // Every file is served by the dashboard from one bundle, so inline nothing extra.
      assetsInlineLimit: 0,
      rollupOptions: { input },
    },
  });

  const manifest: PostsManifest = { hosted: true, posts };
  await writeFile(resolve(SITE, '__posts.json'), JSON.stringify(manifest));

  const files: HostedBundle['files'] = {};
  for (const abs of await walk(SITE)) {
    const path = relative(SITE, abs).replaceAll('\\', '/');
    const type = CONTENT_TYPES[extname(abs).toLowerCase()];
    if (!type) {
      console.warn(`[social build] skipping ${path}: no content type for ${extname(abs)}`);
      continue;
    }
    const body = await readFile(abs);
    // Vite puts hashed names under assets/, which never change content.
    files[path] = { type, base64: body.toString('base64'), immutable: path.startsWith('assets/') };
  }

  const bundle: HostedBundle = { base: BASE, builtAt: new Date().toISOString(), files };
  await writeFile(BUNDLE_PATH, JSON.stringify(bundle));
  const bytes = Object.values(files).reduce((n, f) => n + (f.base64.length * 3) / 4, 0);
  console.log(
    `[social build] ${posts.length} posts, ${Object.keys(files).length} files (${(bytes / 1024 / 1024).toFixed(1)} MB) → ${relative(PROJECT_ROOT, BUNDLE_PATH)}`
  );
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const abs = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(abs)));
    else out.push(abs);
  }
  return out;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
