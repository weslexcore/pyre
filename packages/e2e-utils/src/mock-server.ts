// A tiny HTTP server that plays an app's upstream APIs during E2E runs.
//
// Browser-side calls are stubbed with page.route, but calls the app's *server*
// makes (SSR pages, API routes proxying a third party) never pass through the
// browser. Pointing the app's upstream base URLs at this server instead lets
// that server code run for real against fixture data.
//
// Besides the app's routes it serves a small control API:
//   GET  /__health/<version>  readiness probe for Playwright's webServer: 200
//                             only from a server started from the code as it
//                             is now (mock-version.ts)
//   GET  /__requests          requests received since the last reset, narrowed
//                             by ?method=, ?path= (or ?pattern=, a RegExp)
//                             and ?includes= (text in the body, as sent)
//   POST /__override          { method?, path, status?, json?, bodyIncludes?,
//                             times? } — answer that route with a canned
//                             response instead; answers { id }
//   DELETE /__override?id=    drop one override
//   GET  /__unexpected        requests no route or override answered
//   DELETE /__unexpected      clear that list
//   POST /__reset             drop overrides and the request log
// Tests drive it with `mockServerClient(url)`.
//
// An override can be scoped so parallel tests never see each other's: give it
// `bodyIncludes` (a string only this test's request body contains, such as its
// unique email or entity id) and/or `times` (answer that many requests, then
// stop). Without either it answers every matching request until removed.

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mockVersion } from './mock-version';

export interface MockRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingMessage['headers'];
  /** Parsed JSON when the body is JSON, the raw string otherwise, else undefined. */
  body: unknown;
}

export interface MockResponse {
  status?: number;
  json?: unknown;
  text?: string;
  /** A binary body (a file download). */
  bytes?: Uint8Array;
  /**
   * A body written chunk by chunk as it is produced, for upstreams that hold
   * a response open and stream (an NDJSON event stream). The signal aborts
   * when the client disconnects; the iterable should then finish.
   */
  stream?: (signal: AbortSignal) => AsyncIterable<string>;
  headers?: Record<string, string>;
}

export type MockHandler = (request: MockRequest) => MockResponse | Promise<MockResponse>;

export interface MockRoute {
  /** Defaults to GET. */
  method?: string;
  /** Exact path, or a RegExp tested against the path. */
  path: string | RegExp;
  handler: MockHandler;
}

export interface MockServerOptions {
  port: number;
  /** The file that starts the server: tells a later run whether it is out of date. */
  entry: string;
  routes: MockRoute[];
  /** Log each request to stdout (visible with DEBUG=pw:webserver). */
  log?: boolean;
}

export interface MockOverride {
  method?: string;
  path: string;
  status?: number;
  json?: unknown;
  /** Only requests whose path, query or body contains this string. */
  bodyIncludes?: string;
  /** Answer this many matching requests, then stand down. */
  times?: number;
}

interface StoredOverride extends MockOverride {
  id: string;
  remaining: number;
}

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  /** The request's Idempotency-Key header, when it has one. */
  idempotencyKey?: string;
}

/** Which received requests to ask for. The log is long by the end of a run: ask for few. */
export interface RequestFilter {
  method?: string;
  path?: string | RegExp;
  /** Only requests whose body, as it was sent, contains this. */
  includes?: string;
}

/** A received request as it is kept: its body unparsed, which is much smaller. */
interface LoggedRequest extends Omit<RecordedRequest, 'body'> {
  raw: string;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function parseBody(raw: string): unknown {
  if (raw === '') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function overrideKey(method: string | undefined, path: string): string {
  return `${(method ?? 'GET').toUpperCase()} ${path}`;
}

export function createMockServer(options: MockServerOptions) {
  // Newest first, so a scoped override wins over an older blanket one.
  let overrides: StoredOverride[] = [];
  let overrideSeq = 0;
  const requests: LoggedRequest[] = [];
  const unexpected: RecordedRequest[] = [];
  const health = `/__health/${mockVersion(options.entry)}`;

  const findOverride = (method: string, path: string, haystack: string) =>
    overrides.find(
      (o) =>
        o.remaining > 0 &&
        overrideKey(o.method, o.path) === overrideKey(method, path) &&
        (o.bodyIncludes === undefined || haystack.includes(o.bodyIncludes))
    );

  const recorded = ({ raw, ...request }: LoggedRequest): RecordedRequest => ({
    ...request,
    body: parseBody(raw),
  });

  const received = (query: URLSearchParams): RecordedRequest[] => {
    const method = query.get('method');
    const path = query.get('path');
    const pattern = query.get('pattern');
    const matches = pattern === null ? null : new RegExp(pattern, query.get('flags') ?? '');
    const includes = query.get('includes');
    return requests
      .filter(
        (request) =>
          (method === null || request.method === method) &&
          (path === null || request.path === path) &&
          (matches === null || request.path.search(matches) !== -1) &&
          (includes === null || request.raw.includes(includes))
      )
      .map(recorded);
  };

  const findRoute = (method: string, path: string) =>
    options.routes.find(
      (route) =>
        (route.method ?? 'GET').toUpperCase() === method &&
        (typeof route.path === 'string' ? route.path === path : route.path.test(path))
    );

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${options.port}`);
    const method = (req.method ?? 'GET').toUpperCase();
    const raw = await readBody(req);
    const body = parseBody(raw);

    const send = async ({ status = 200, json, text, bytes, stream, headers = {} }: MockResponse) => {
      if (stream) {
        const abort = new AbortController();
        res.on('close', () => abort.abort());
        res.writeHead(status, { 'Content-Type': 'text/plain', ...headers });
        try {
          for await (const chunk of stream(abort.signal)) {
            if (abort.signal.aborted) break;
            res.write(chunk);
          }
        } finally {
          res.end();
        }
        return;
      }
      if (json !== undefined) {
        res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        res.end(JSON.stringify(json));
      } else {
        res.writeHead(status, { 'Content-Type': 'text/plain', ...headers });
        res.end(bytes ?? text ?? '');
      }
    };

    // -- Control API ---------------------------------------------------------
    if (url.pathname.startsWith('/__health')) {
      return send({ status: url.pathname === health ? 200 : 404, json: { version: health } });
    }
    if (url.pathname === '/__requests') return send({ json: received(url.searchParams) });
    if (url.pathname === '/__unexpected') {
      if (method === 'DELETE') unexpected.length = 0;
      return send({ json: unexpected });
    }
    if (url.pathname === '/__reset' && method === 'POST') {
      overrides = [];
      requests.length = 0;
      return send({ json: { ok: true } });
    }
    if (url.pathname === '/__override' && method === 'DELETE') {
      const id = url.searchParams.get('id');
      overrides = overrides.filter((o) => o.id !== id);
      return send({ json: { ok: true } });
    }
    if (url.pathname === '/__override' && method === 'POST') {
      const override = body as MockOverride;
      if (!override?.path) return send({ status: 400, json: { error: 'path is required' } });
      const scoped = override.bodyIncludes !== undefined || override.times !== undefined;
      // An unscoped override replaces the last one for its route, as before.
      if (!scoped) {
        const key = overrideKey(override.method, override.path);
        overrides = overrides.filter(
          (o) =>
            overrideKey(o.method, o.path) !== key ||
            o.bodyIncludes !== undefined ||
            o.times !== undefined
        );
      }
      const id = `o${++overrideSeq}`;
      overrides.unshift({ ...override, id, remaining: override.times ?? Number.POSITIVE_INFINITY });
      return send({ json: { ok: true, id } });
    }

    // -- App routes ----------------------------------------------------------
    requests.push({
      method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      raw,
      ...(typeof req.headers['idempotency-key'] === 'string' && {
        idempotencyKey: req.headers['idempotency-key'],
      }),
    });
    if (options.log) console.log(`[mock] ${method} ${url.pathname}`);

    const haystack = `${url.pathname}${url.search} ${
      typeof body === 'string' ? body : JSON.stringify(body ?? '')
    }`;
    const override = findOverride(method, url.pathname, haystack);
    if (override) {
      override.remaining -= 1;
      return send({ status: override.status ?? 200, json: override.json ?? {} });
    }

    const route = findRoute(method, url.pathname);
    if (!route) {
      unexpected.push(recorded(requests[requests.length - 1] as LoggedRequest));
      console.error(`[mock] unexpected ${method} ${url.pathname}`);
      return send({ status: 404, json: { error: `No mock for ${method} ${url.pathname}` } });
    }

    try {
      await send(
        await route.handler({
          method,
          path: url.pathname,
          query: url.searchParams,
          headers: req.headers,
          body,
        })
      );
    } catch (error) {
      console.error('[mock] handler failed', error);
      // A stream that failed part-way has sent its headers already.
      if (res.headersSent) res.end();
      else void send({ status: 500, json: { error: String(error) } });
    }
  });

  return {
    url: `http://localhost:${options.port}`,
    start: () =>
      new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(options.port, () => resolve());
      }),
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * Start a mock server as a standalone process (the way Playwright's webServer
 * runs it) and shut it down cleanly when Playwright stops it.
 */
export async function runMockServer(options: MockServerOptions): Promise<void> {
  const mock = createMockServer(options);
  try {
    await mock.start();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    console.error(
      `Port ${options.port} is taken, most likely by a mock server left from an earlier run, started from older code. Stop it and run again:\n  kill $(lsof -ti tcp:${options.port} -sTCP:LISTEN)`
    );
    process.exit(1);
  }
  console.log(`[mock] listening on ${mock.url}`);
  const shutdown = () => {
    void mock.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

/** Drive a running mock server's control API from a test. */
export function mockServerClient(baseUrl: string) {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Mock server ${method} ${path} returned ${res.status}`);
    return res.json() as Promise<unknown>;
  };

  return {
    /** Answer a route with a canned response. Resolves to the override's id. */
    override: async (override: MockOverride): Promise<string> =>
      ((await call('POST', '/__override', override)) as { id: string }).id,
    removeOverride: async (id: string): Promise<void> => {
      await call('DELETE', `/__override?id=${encodeURIComponent(id)}`);
    },
    reset: async (): Promise<void> => {
      await call('POST', '/__reset');
    },
    /** Requests no route or override answered (each got a 404). */
    unexpected: async (): Promise<RecordedRequest[]> =>
      (await call('GET', '/__unexpected')) as RecordedRequest[],
    clearUnexpected: async (): Promise<void> => {
      await call('DELETE', '/__unexpected');
    },
    /** Requests the app has sent, oldest first. */
    requests: async (filter: RequestFilter): Promise<RecordedRequest[]> => {
      const query = new URLSearchParams();
      if (filter.method) query.set('method', filter.method);
      if (typeof filter.path === 'string') query.set('path', filter.path);
      else if (filter.path) {
        query.set('pattern', filter.path.source);
        query.set('flags', filter.path.flags);
      }
      if (filter.includes) query.set('includes', filter.includes);
      return (await call('GET', `/__requests?${query}`)) as RecordedRequest[];
    },
  };
}
