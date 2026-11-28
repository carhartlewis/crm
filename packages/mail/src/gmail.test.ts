import { describe, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import {
  compareHistoryId,
  createGmailClient,
  GmailError,
  gmailErrorFrom,
  isRetryable,
} from "./gmail.ts";
import type { FetchLike } from "./google-oauth.ts";

const SendBody = Schema.Struct({ raw: Schema.String, threadId: Schema.optional(Schema.String) });

interface Seen {
  readonly url: URL;
  readonly method: string;
  readonly headers: Headers;
  readonly body: unknown;
}

function gmail(answer: (seen: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = [];

  const fetch: FetchLike = async (input, init) => {
    const request: Seen = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };

    seen.push(request);

    return answer(request);
  };

  return { seen, client: createGmailClient({ accessToken: "ya29.token", fetch }) };
}

function googleError(
  status: number,
  reason: string | null,
  details: ReadonlyArray<{ readonly reason: string }> = [],
) {
  const errors = reason ? [{ reason, message: "x" }] : [];

  return Response.json(
    { error: { code: status, message: "Something went wrong.", errors, details } },
    { status },
  );
}

async function failureOf(response: Response, history = false) {
  const { client } = gmail(() => response);

  const call: Effect.Effect<unknown, GmailError> = history
    ? client.listHistory({ startHistoryId: "1" })
    : client.getMessage("m1", { format: "full" });

  return Effect.runPromise(Effect.flip(call));
}

describe("createGmailClient", () => {
  test("getProfile sends the bearer token to the user's profile", async () => {
    const { client, seen } = gmail(() =>
      Response.json({
        emailAddress: "ada@example.com",
        messagesTotal: 10,
        threadsTotal: 4,
        historyId: "12345",
      }),
    );

    const profile = await Effect.runPromise(client.getProfile());

    expect(profile).toEqual({
      emailAddress: "ada@example.com",
      messagesTotal: 10,
      threadsTotal: 4,
      historyId: "12345",
    });
    expect(seen[0]?.url.toString()).toBe("https://gmail.googleapis.com/gmail/v1/users/me/profile");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer ya29.token");
    expect(seen[0]?.method).toBe("GET");
  });

  test("send posts the message as base64url with the thread id", async () => {
    const { client, seen } = gmail(() =>
      Response.json({ id: "m1", threadId: "t1", labelIds: ["SENT"] }),
    );

    const raw = "From: a@example.com\r\nTo: b@example.com\r\nSubject: Hé?>\r\n\r\nHi";

    const sent = await Effect.runPromise(client.send({ raw, threadId: "t1" }));

    expect(sent).toEqual({ id: "m1", threadId: "t1", labelIds: ["SENT"] });
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.url.pathname).toBe("/gmail/v1/users/me/messages/send");
    expect(seen[0]?.headers.get("content-type")).toBe("application/json");

    const body = Schema.decodeUnknownSync(SendBody)(seen[0]?.body);

    expect(body.threadId).toBe("t1");
    expect(body.raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(body.raw, "base64url").toString("utf8")).toBe(raw);
  });

  test("send leaves out the thread id for a new conversation", async () => {
    const { client, seen } = gmail(() => Response.json({ id: "m1", threadId: "m1" }));

    await Effect.runPromise(client.send({ raw: new TextEncoder().encode("x") }));

    expect(seen[0]?.body).toEqual({ raw: "eA" });
  });

  test("getMessage asks for the format and repeats metadataHeaders", async () => {
    const { client, seen } = gmail(() =>
      Response.json({
        id: "m1",
        threadId: "t1",
        internalDate: "1795856400000",
        payload: { mimeType: "text/plain", headers: [{ name: "Subject", value: "Hi" }] },
      }),
    );

    const message = await Effect.runPromise(
      client.getMessage("m/1", { format: "metadata", metadataHeaders: ["From", "Message-ID"] }),
    );

    expect(message.payload?.headers).toEqual([{ name: "Subject", value: "Hi" }]);
    expect(seen[0]?.url.pathname).toBe("/gmail/v1/users/me/messages/m%2F1");
    expect(seen[0]?.url.searchParams.get("format")).toBe("metadata");
    expect(seen[0]?.url.searchParams.getAll("metadataHeaders")).toEqual(["From", "Message-ID"]);
  });

  test("getMessage decodes a nested full payload", async () => {
    const { client } = gmail(() =>
      Response.json({
        id: "m1",
        threadId: "t1",
        payload: {
          mimeType: "multipart/mixed",
          parts: [
            {
              partId: "0",
              mimeType: "multipart/alternative",
              parts: [{ partId: "0.0", mimeType: "text/plain", body: { size: 2, data: "SGk" } }],
            },
          ],
        },
      }),
    );

    const message = await Effect.runPromise(client.getMessage("m1", { format: "full" }));

    expect(message.payload?.parts?.[0]?.parts?.[0]?.body?.data).toBe("SGk");
  });

  test("listMessages and listHistory pass their query", async () => {
    const { client, seen } = gmail(({ url }) =>
      url.pathname.endsWith("/history")
        ? Response.json({
            history: [{ id: "101", messagesAdded: [{ message: { id: "m1", threadId: "t1" } }] }],
            historyId: "105",
          })
        : Response.json({ messages: [{ id: "m1", threadId: "t1" }], nextPageToken: "p2" }),
    );

    const list = await Effect.runPromise(
      client.listMessages({ q: "newer_than:7d", maxResults: 50, labelIds: ["INBOX", "SENT"] }),
    );

    const history = await Effect.runPromise(
      client.listHistory({ startHistoryId: "100", historyTypes: ["messageAdded"], pageToken: "x" }),
    );

    expect(list.nextPageToken).toBe("p2");
    expect(seen[0]?.url.searchParams.get("q")).toBe("newer_than:7d");
    expect(seen[0]?.url.searchParams.get("maxResults")).toBe("50");
    expect(seen[0]?.url.searchParams.getAll("labelIds")).toEqual(["INBOX", "SENT"]);
    expect(history.historyId).toBe("105");
    expect(history.history?.[0]?.messagesAdded?.[0]?.message.id).toBe("m1");
    expect(seen[1]?.url.searchParams.get("startHistoryId")).toBe("100");
    expect(seen[1]?.url.searchParams.getAll("historyTypes")).toEqual(["messageAdded"]);
    expect(seen[1]?.url.searchParams.get("pageToken")).toBe("x");
  });

  test("getAttachment and listSendAs", async () => {
    const { client, seen } = gmail(({ url }) =>
      url.pathname.endsWith("/sendAs")
        ? Response.json({
            sendAs: [
              {
                sendAsEmail: "ada@example.com",
                displayName: "Ada",
                isPrimary: true,
                signature: "<b>A</b>",
              },
            ],
          })
        : Response.json({ size: 3, data: "AQID" }),
    );

    const attachment = await Effect.runPromise(client.getAttachment("m1", "a1"));
    const sendAs = await Effect.runPromise(client.listSendAs());

    expect(attachment).toEqual({ size: 3, data: "AQID" });
    expect(seen[0]?.url.pathname).toBe("/gmail/v1/users/me/messages/m1/attachments/a1");
    expect(sendAs[0]?.signature).toBe("<b>A</b>");
    expect(seen[1]?.url.pathname).toBe("/gmail/v1/users/me/settings/sendAs");
  });

  test("listSendAs without entries is an empty list", async () => {
    const { client } = gmail(() => Response.json({}));

    expect(await Effect.runPromise(client.listSendAs())).toEqual([]);
  });

  test("a body without the documented shape is malformed", async () => {
    const { client } = gmail(() => Response.json({ emailAddress: 5 }));
    const error = await Effect.runPromise(Effect.flip(client.getProfile()));

    expect(error).toBeInstanceOf(GmailError);
    expect(error.reason).toBe("malformed");
  });

  test("a network failure is upstream with status 0", async () => {
    const { client } = gmail(() => Promise.reject(new TypeError("fetch failed")));
    const error = await Effect.runPromise(Effect.flip(client.getProfile()));

    expect(error).toMatchObject({ reason: "upstream", status: 0 });
    expect(isRetryable(error)).toBe(true);
  });
});

describe("errors", () => {
  const reasonOf = failureOf;

  test("401 is unauthorized", async () => {
    expect((await reasonOf(googleError(401, "authError"))).reason).toBe("unauthorized");
  });

  test("404 from history.list means the start id is too old", async () => {
    expect((await reasonOf(googleError(404, "notFound"), true)).reason).toBe("history_expired");
    expect((await reasonOf(googleError(404, "notFound"))).reason).toBe("not_found");
  });

  test("429 and 403 rate limits are rate_limited, with Retry-After", async () => {
    const limited = await reasonOf(
      new Response(JSON.stringify({ error: { code: 429, message: "Too many" } }), {
        status: 429,
        headers: { "retry-after": "30" },
      }),
    );

    expect(limited).toMatchObject({ reason: "rate_limited", retryAfter: 30, message: "Too many" });
    expect(isRetryable(limited)).toBe(true);
    expect((await reasonOf(googleError(403, "userRateLimitExceeded"))).reason).toBe("rate_limited");
    expect((await reasonOf(googleError(403, "rateLimitExceeded"))).reason).toBe("rate_limited");
  });

  test("a missing scope is insufficient_scope; other 403s are forbidden", async () => {
    expect((await reasonOf(googleError(403, "insufficientPermissions"))).reason).toBe(
      "insufficient_scope",
    );
    expect(
      (await reasonOf(googleError(403, null, [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }])))
        .reason,
    ).toBe("insufficient_scope");

    const forbidden = await reasonOf(googleError(403, "domainPolicy"));

    expect(forbidden.reason).toBe("forbidden");
    expect(isRetryable(forbidden)).toBe(false);
  });

  test("400 is invalid and 5xx is upstream, also without a JSON body", () => {
    expect(gmailErrorFrom(400, "{}").reason).toBe("invalid");
    expect(gmailErrorFrom(502, "<html>bad gateway</html>")).toMatchObject({
      reason: "upstream",
      message: "Gmail answered 502.",
    });
    expect(gmailErrorFrom(503, "", { retryAfter: "abc" }).retryAfter).toBeUndefined();
  });
});

describe("error mapping edge cases", () => {
  test("other 4xx answers are invalid and not retryable", () => {
    for (const status of [409, 412, 413]) {
      const error = gmailErrorFrom(status, "");

      expect(error.reason).toBe("invalid");
      expect(isRetryable(error)).toBe(false);
    }
  });

  test("daily and quota limits are rate_limited", () => {
    expect(gmailErrorFrom(403, googleErrorText("dailyLimitExceeded")).reason).toBe("rate_limited");
    expect(gmailErrorFrom(403, googleErrorText("quotaExceeded")).reason).toBe("rate_limited");
  });

  test("Retry-After counts only whole seconds", () => {
    expect(gmailErrorFrom(429, "", { retryAfter: "" }).retryAfter).toBeUndefined();
    expect(gmailErrorFrom(429, "", { retryAfter: "-5" }).retryAfter).toBeUndefined();
    expect(
      gmailErrorFrom(429, "", { retryAfter: "Wed, 21 Oct 2026 07:28:00 GMT" }).retryAfter,
    ).toBeUndefined();
    expect(gmailErrorFrom(429, "", { retryAfter: " 12 " }).retryAfter).toBe(12);
  });

  test("a history id that is not a decimal is malformed", async () => {
    const { client } = gmail(() => Response.json({ emailAddress: "a@x.com", historyId: "abc" }));
    const error = await Effect.runPromise(Effect.flip(client.getProfile()));

    expect(error.reason).toBe("malformed");
  });
});

function googleErrorText(reason: string) {
  return JSON.stringify({ error: { code: 403, message: "x", errors: [{ reason }] } });
}

describe("compareHistoryId", () => {
  test("compares ids beyond the safe integer range", () => {
    expect(compareHistoryId("9007199254740993", "9007199254740992")).toBe(1);
    expect(compareHistoryId("99", "100")).toBe(-1);
    expect(compareHistoryId("100", "100")).toBe(0);
  });
});
