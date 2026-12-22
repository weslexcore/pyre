#!/usr/bin/env node
// Serve an Astro app's production build (`astro build` with the Vercel
// adapter) on localhost, for the E2E suites. The adapter has no
// `astro preview`, so this plays the part of Vercel's router: it follows the
// routes in .vercel/output/config.json, serves .vercel/output/static, and
// hands everything else to the same server bundle Vercel runs.
//
//   node serve-build.mjs --port 4339      (from the app's directory)
//
// It also notes every request that saved something, for check-saves.mjs.
//
// One difference from production: cookies lose their `Secure` attribute,
// because WebKit refuses to store a Secure cookie from http://localhost.

import { appendFileSync, createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
if (!Number.isInteger(port) || port <= 0) {
  console.error('usage: serve-build.mjs --port <port>');
  process.exit(2);
}

const output = resolve('.vercel/output');
const staticDir = join(output, 'static');
const savesLog = join(output, 'e2e-saves.log');
writeFileSync(savesLog, '');
const functionDir = join(output, 'functions/_render.func');
const { handler } = JSON.parse(readFileSync(join(functionDir, '.vc-config.json'), 'utf8'));
const routes = JSON.parse(readFileSync(join(output, 'config.json'), 'utf8')).routes.map(
  (route) => ({
    ...route,
    pattern: route.src ? new RegExp(route.src) : null,
  })
);
const app = (await import(pathToFileURL(join(functionDir, handler)).href)).default;

const TYPES = {
  '.avif': 'image/avif',
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webm': 'video/webm',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

/** The built file for a path (`/intro` is intro/index.html), or null. */
function staticFile(pathname) {
  const file = normalize(join(staticDir, decodeURIComponent(pathname)));
  if (file !== staticDir && !file.startsWith(staticDir + sep)) return null;
  for (const candidate of [file, join(file, 'index.html'), `${file}.html`]) {
    const stats = statSync(candidate, { throwIfNoEntry: false });
    if (stats?.isFile()) return { path: candidate, size: stats.size };
  }
  return null;
}

async function sendFile(req, res, file, status = 200) {
  res.setHeader('content-type', TYPES[extname(file.path)] ?? 'application/octet-stream');
  // Safari plays a video only from a server that answers byte ranges.
  res.setHeader('accept-ranges', 'bytes');
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), file.size - 1) : file.size - 1;
  if (range && start < file.size && start <= end) {
    res.setHeader('content-range', `bytes ${start}-${end}/${file.size}`);
    status = 206;
  }
  res.writeHead(status, {
    'content-length': file.size === 0 ? 0 : end - start + 1,
  });
  if (req.method === 'HEAD' || file.size === 0) return res.end();
  await pipeline(createReadStream(file.path, { start, end }), res);
}

async function render(req, res, url) {
  const aborted = new AbortController();
  res.on('close', () => aborted.abort());
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    for (const item of [value].flat()) if (item !== undefined) headers.append(name, item);
  }
  // What Vercel's edge adds: the visitor's address.
  if (!headers.has('x-forwarded-for')) headers.set('x-forwarded-for', '127.0.0.1');
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const response = await app.fetch(
    new Request(url, {
      method: req.method,
      headers,
      signal: aborted.signal,
      ...(hasBody && { body: Readable.toWeb(req), duplex: 'half' }),
    })
  );
  for (const [name, value] of response.headers) {
    if (name !== 'set-cookie') res.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) {
    res.setHeader(
      'set-cookie',
      cookies.map((cookie) => cookie.replace(/;\s*secure(?=;|$)/i, ''))
    );
  }
  if (hasBody && response.status < 400) appendFileSync(savesLog, `${req.method} ${url.pathname}\n`);
  res.writeHead(response.status);
  if (!response.body || req.method === 'HEAD') return res.end();
  // Send the headers of a stream at once, before its first chunk.
  res.flushHeaders();
  await pipeline(Readable.fromWeb(response.body), res);
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  for (const route of routes) {
    if (route.handle === 'filesystem') {
      const file = staticFile(url.pathname);
      if (file) return sendFile(req, res, file);
      continue;
    }
    const match = route.pattern?.exec(url.pathname);
    if (!match) continue;
    for (const [name, value] of Object.entries(route.headers ?? {})) {
      const filled = value.replace(/\$(\d)/g, (_, group) => match[group] ?? '');
      res.setHeader(name, name.toLowerCase() === 'location' ? filled + url.search : filled);
    }
    if (route.continue) continue;
    if (route.dest === '_render') return render(req, res, url);
    const file = route.dest ? staticFile(route.dest) : null;
    if (file) return sendFile(req, res, file, route.status);
    res.writeHead(route.status ?? 404);
    return res.end();
  }
  res.writeHead(404);
  res.end();
}

createServer((req, res) => {
  handle(req, res).catch((error) => {
    // The browser left (a navigation, a closed page) before the answer ended.
    if (res.destroyed || error?.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
    console.error(`[serve-build] ${req.method} ${req.url}`, error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
}).listen(port, 'localhost', () => {
  console.log(`[serve-build] http://localhost:${port}`);
});
