import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type Plugin } from 'vite';
import { readPostsManifest } from './lib/posts-manifest.ts';
import { renderPlugin } from './lib/render-plugin.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');

/**
 * Vite plugin that exposes /__posts.json — the dev shell uses it to enumerate
 * posts and build the multi-viewport preview iframes for the selected post.
 * Pulls the merged config (TS defaults + post.local.json sidecar) so the UI
 * sees current per-page durations and the configured transition.
 */
function postsManifestPlugin(): Plugin {
  return {
    name: 'pyre-social-posts-manifest',
    configureServer(server) {
      server.middlewares.use('/__posts.json', async (_req, res) => {
        try {
          const posts = await readPostsManifest(PROJECT_ROOT);
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ posts }));
        } catch (err) {
          res.statusCode = 500;
          res.end(String(err));
        }
      });
    },
  };
}

async function main(): Promise<void> {
  const server = await createServer({
    root: PROJECT_ROOT,
    server: { port: 5173, strictPort: true, open: '/preview/' },
    appType: 'mpa',
    plugins: [postsManifestPlugin(), renderPlugin()],
  });
  await server.listen();
  server.printUrls();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
