import index from "../index.html";
import { devCert, serveHttp2Front } from "./dev-tls.ts";

const API_ORIGIN = new URL(Bun.env["COMP_API_URL"] ?? "http://localhost:3001");

const API_START_TIMEOUT_MS = 15_000;

/**
 * Same-origin API in dev: forward `/api/*` untouched (cookies, redirects, compression).
 * Turbo starts web and API together and the API comes up a few seconds later (it waits for
 * infra and migrations), so a refused connection is retried briefly instead of failing.
 * The client address is forwarded so better-auth can rate-limit per client.
 */
async function proxyApi(request: Request, server: Bun.Server<undefined>) {
  // Electric long polls and chat streams can stay quiet beyond Bun’s ten-second default.
  server.timeout(request, 0);

  const url = new URL(request.url);
  const target = new URL(url.pathname + url.search, API_ORIGIN);
  const headers = new Headers(request.headers);
  const body = request.body ? await request.arrayBuffer() : undefined;
  const isSyncRequest = request.method === "GET" && url.pathname.startsWith("/api/shapes/");
  let deadline: number | undefined;

  headers.set("x-forwarded-for", server.requestIP(request)?.address ?? "127.0.0.1");

  for (;;) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- retries are sequential by design.
      return await fetch(target, {
        method: request.method,
        headers,
        body,
        signal: request.signal,
        redirect: "manual",
        decompress: false,
      });
    } catch (error) {
      if (request.signal.aborted) return new Response(null, { status: 499 });

      if (!(error instanceof Error) || !("code" in error)) throw error;

      if (error.code !== "ECONNREFUSED" && !(isSyncRequest && error.code === "ECONNRESET"))
        throw error;

      // A watched API can restart well into a long poll. Start the grace period at disconnect.
      deadline ??= Date.now() + API_START_TIMEOUT_MS;

      if (Date.now() >= deadline) return new Response("API unavailable", { status: 503 });

      // oxlint-disable-next-line no-await-in-loop -- backoff between retries.
      await Bun.sleep(250);
    }
  }
}

const PORT = Number(Bun.env["PORT"] ?? 3000);
const cert = devCert();

// Bun full-stack dev server: bundles index.html on demand using the plugins in bunfig.toml.
// Every other path serves the SPA; TanStack Router takes over. With a local certificate it
// listens on a private port behind the HTTP/2 front (dev-tls.ts).
const server = Bun.serve({
  ...(cert ? { hostname: "127.0.0.1", port: 0 } : { port: PORT }),
  routes: { "/api/*": proxyApi, "/*": index },
  // HMR needs patches/@tanstack%2Frouter-core (a circular import Bun's HMR registry
  // evaluates before its bindings exist). Drop the patch once fixed upstream.
  development: { hmr: true, console: true },
});

const front = cert
  ? serveHttp2Front({ port: PORT, cert, inner: server.url, api: API_ORIGIN })
  : null;

if (!front) {
  console.warn("web: no .certs/localhost.pem; HTTP/1.1 holds 6 connections (run setup:env)");
}

console.log(`web: ${front?.url ?? server.url} (api → ${API_ORIGIN.origin})`);
