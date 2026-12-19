import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Mirror the "@/*" path alias from tsconfig.json.
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    // Playwright's specs (yarn test:e2e), not vitest's.
    exclude: [...configDefaults.exclude, 'e2e/**'],
    // The shared brand stylesheets lib/social imports as text (?raw); vitest
    // would otherwise hand them over empty.
    css: { include: [/\/social\/shared\/[^/]+\.css/] },
  },
});
