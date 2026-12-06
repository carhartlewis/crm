import { expect, test } from "bun:test";
import { createMemoryGmail } from "@comp/mail/testing";
import { Effect } from "effect";
import { syncHistory } from "./mail-history.ts";

const raw = (from: string) =>
  `From: ${from}@example.org\r\nTo: owner@example.com\r\nSubject: hello\r\n\r\nprivate body`;

test("reads bodies only for matched mail and resumes after the last stored history page", async () => {
  const gmail = createMemoryGmail({ address: "owner@example.com", now: Date.now });
  const cursor = gmail.historyId();

  const known = gmail.deliver({ raw: raw("contact") });

  gmail.deliver({ raw: raw("stranger") });
  const stored: string[] = [];
  const full: string[] = [];

  const result = await Effect.runPromise(
    syncHistory(
      {
        ...gmail,
        getMessage(id, options) {
          if (options.format === "full") full.push(id);

          return gmail.getMessage(id, options);
        },
      },
      cursor,
      (message) =>
        Effect.succeed(
          message.from?.email === "contact@example.org" ? { mode: "full", match: null } : null,
        ),
      (message) =>
        Effect.sync(() => {
          stored.push(message.text ?? "");
        }),
    ),
  );

  expect(full).toEqual([known.id]);
  expect(stored).toEqual(["private body"]);
  expect(result).toEqual({ historyId: gmail.historyId(), logged: 1 });

  const next = await Effect.runPromise(
    syncHistory(
      gmail,
      result.historyId,
      () => Effect.succeed({ mode: "full", match: null }),
      () => Effect.die(new Error("already stored")),
    ),
  );

  expect(next.logged).toBe(0);
});

test("an expired cursor backfills recent messages and respects metadata-only storage", async () => {
  const gmail = createMemoryGmail({ address: "owner@example.com", now: Date.now });
  const cursor = gmail.historyId();
  gmail.deliver({ raw: "From: contact@example.org\r\nSubject: Contact\r\n\r\nprivate body" });
  gmail.expireHistoryThrough(gmail.historyId());

  const result = await Effect.runPromise(
    syncHistory(
      gmail,
      cursor,
      () => Effect.succeed({ mode: "metadata", match: null }),
      (message) =>
        Effect.sync(() => {
          expect(message.text).toBeNull();
          expect(message.html).toBeNull();
        }),
    ),
  );

  expect(result).toEqual({ historyId: gmail.historyId(), logged: 1 });
});
