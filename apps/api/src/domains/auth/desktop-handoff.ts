import {
  CODE_TTL_SECONDS,
  HANDOFF_COOKIE,
  HandoffStart,
  START_TTL_SECONDS,
  codeKey,
  randomSecret,
  safeEqual,
  startKey,
} from "@comp/core/auth/desktop-handoff";
import { Clock, Effect } from "effect";
import {
  type DesktopCallback,
  type DesktopStart,
  desktopCallbackUrl,
  loopbackUrl,
} from "../../http/desktop.ts";
import { digest, type HandoffKv } from "./desktop-handoff-adapter.ts";
import type { AuthError } from "./errors.ts";

export interface HandoffSession {
  userId: string;
  createdAt: Date;
}

/** Everything the handoff needs, injected so the flow is tested without Google or a database. */
export interface HandoffDeps {
  readonly kv: HandoffKv;
  readonly apiOrigin: URL;
  /** better-auth `signInSocial` for Google: returns the provider URL and its state cookies. */
  readonly startGoogle: (
    callbackURL: string,
  ) => Effect.Effect<{ url: string; cookies: string[] }, AuthError>;
  readonly session: (headers: Headers) => Effect.Effect<HandoffSession | null, AuthError>;
  /** Signs the browser out; returns the cookie-clearing headers. */
  readonly signOut: (headers: Headers) => Effect.Effect<string[], AuthError>;
}

const START_LIMIT = { max: 10, windowSeconds: 60 };

const invalidLink = () =>
  new Response("This sign-in link is invalid or expired. Start again from the Comp AI app.", {
    status: 400,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });

function readCookie(headers: Headers, name: string) {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");

    if (key === name) return value.join("=");
  }

  return undefined;
}

function redirect(location: URL | string, cookies: string[]) {
  const headers = new Headers({ location: String(location), "cache-control": "no-store" });

  for (const cookie of cookies) headers.append("set-cookie", cookie);

  return new Response(null, { status: 302, headers });
}

/** The stored start of an attempt, or `null` when it is missing or malformed. */
function readStart(raw: string | null) {
  const parsed = raw === null ? null : HandoffStart.safeParse(JSON.parse(raw));

  return parsed?.success ? parsed.data : null;
}

export function makeDesktopHandoff(deps: HandoffDeps) {
  const secure = deps.apiOrigin.protocol === "https:";

  const nonceCookie = (value: string, maxAge: number) =>
    `${HANDOFF_COOKIE}=${value}; Path=/api/desktop; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;

  const start = Effect.fn("DesktopHandoff.start")(function* (
    request: DesktopStart,
    clientIp: string | undefined,
  ) {
    const attempts = yield* deps.kv.increment(
      `desktop-handoff:rate:${clientIp ?? "unknown"}`,
      START_LIMIT.windowSeconds,
    );

    if (attempts > START_LIMIT.max) {
      return new Response("Too many sign-in attempts", { status: 429 });
    }

    if ((yield* deps.kv.get(startKey(request.state))) !== null) return invalidLink();

    const nonce = randomSecret();

    const record: HandoffStart = {
      port: request.port,
      challenge: request.challenge,
      nonceHash: yield* digest(nonce),
      startedAt: yield* Clock.currentTimeMillis,
    };

    yield* deps.kv.set(startKey(request.state), JSON.stringify(record), START_TTL_SECONDS);

    const google = yield* deps.startGoogle(desktopCallbackUrl(deps.apiOrigin, request).href);

    return redirect(google.url, [...google.cookies, nonceCookie(nonce, START_TTL_SECONDS)]);
  });

  const finish = Effect.fn("DesktopHandoff.finish")(function* (
    headers: Headers,
    callback: DesktopCallback,
    oauthError: string | null,
  ) {
    // Single use: consumed before any check, so a replayed callback always fails.
    const record = readStart(yield* deps.kv.take(startKey(callback.state)));
    const nonce = readCookie(headers, HANDOFF_COOKIE);

    // Same browser that started this attempt (nonce cookie), and the same app listener.
    if (!record || record.port !== callback.port || !nonce) return invalidLink();

    if (!safeEqual(yield* digest(nonce), record.nonceHash)) return invalidLink();

    const clearNonce = nonceCookie("", 0);

    if (oauthError) {
      return redirect(loopbackUrl(callback, { error: "google_failed" }), [clearNonce]);
    }

    const session = yield* deps.session(headers);

    // Only a sign-in completed during this attempt is handed over, never an older session.
    if (!session || session.createdAt.getTime() < record.startedAt) {
      return redirect(loopbackUrl(callback, { error: "not_signed_in" }), [clearNonce]);
    }

    const code = randomSecret();

    yield* deps.kv.set(
      codeKey(yield* digest(code)),
      JSON.stringify({ userId: session.userId, challenge: record.challenge }),
      CODE_TTL_SECONDS,
    );

    // The browser only signed in to serve the app; don't leave it with a Comp AI session.
    const signedOut = yield* deps.signOut(headers);

    return redirect(loopbackUrl(callback, { code }), [clearNonce, ...signedOut]);
  });

  return { start, finish };
}

export type DesktopHandoff = ReturnType<typeof makeDesktopHandoff>;
