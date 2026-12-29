// Minimal typing for the Vite/Astro `import.meta.env` this package reads.
// The consuming app supplies the real values at build time.
interface ImportMetaEnv {
  readonly KV_REST_API_URL?: string;
  readonly KV_REST_API_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
