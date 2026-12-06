import { expect, test } from "bun:test";
import { createMemoryKv } from "@comp/core/kv";
import { ConfigProvider, Effect, Layer, Logger } from "effect";
import { StoreError, storeCall } from "../../../platform/failures.ts";
import { BrowserSignins } from "../../browser-signins/browser-signins.ts";
import { SigninNotifier, signinLink } from "./signin-notifier.ts";
import { SigninNotifierStore } from "./signin-notifier-store.ts";

const signin = { id: "bsn_1", workspaceId: "ws_1", ownerUserId: "u1", label: "Google Admin" };

function setup(
  options: {
    readonly token?: string | null;
    readonly fail?: boolean;
    /** The touch of the sign-in's row fails. */
    readonly touchFails?: boolean;
  } = {},
) {
  const posts: { token: string; user: string; text: string }[] = [];
  const logs: string[] = [];
  const touched: string[] = [];
  const kv = createMemoryKv();

  const layer = SigninNotifier.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(SigninNotifierStore, {
          slackUsers: () => Effect.succeed([{ teamId: "T1", slackUserId: "U1" }]),
          botToken: () => Effect.succeed(options.token === undefined ? "xoxb-1" : options.token),
          post: (token, user, text) =>
            options.fail
              ? Effect.fail(new StoreError({ operation: "post", cause: new Error("slack down") }))
              : Effect.sync(() => {
                  posts.push({ token, user, text });
                }),
          count: (key, windowSeconds) => storeCall("count", () => kv.increment(key, windowSeconds)),
        }),
        Layer.mock(BrowserSignins, {
          remind: (workspaceId: string, signinId: string) =>
            options.touchFails
              ? Effect.die(new Error("database down"))
              : Effect.sync(() => {
                  touched.push(`${workspaceId}/${signinId}`);
                }),
        }),
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({ BETTER_AUTH_URL: "https://app.example.com/" }),
        ),
      ),
    ),
    Layer.provideMerge(Logger.layer([Logger.make(({ message }) => logs.push(String(message)))])),
  );

  const call = (use: (notifier: SigninNotifier["Service"]) => Effect.Effect<void>) =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          yield* use(yield* SigninNotifier);
        }),
        layer,
      ),
    );

  type Owner = Parameters<SigninNotifier["Service"]["notifyLost"]>[0];

  const notify = (input: Owner) => call((notifier) => notifier.notifyLost(input));
  const remind = (input: Owner) => call((notifier) => notifier.remindLost(input));

  const gaveUp = (input: Owner, runId: string) =>
    call((notifier) => notifier.notifyGaveUp(input, runId));

  return { notify, remind, gaveUp, posts, logs, touched };
}

test("messages the owner once per loss window, with the sign-in link", async () => {
  const { notify, posts } = setup();

  await notify(signin);
  await notify(signin);

  expect(posts).toHaveLength(1);
  expect(posts[0]?.user).toBe("U1");
  expect(posts[0]?.text).toContain("Login required");
  expect(posts[0]?.text).toContain(signinLink("https://app.example.com"));
});

test("sends nothing without an owner or a Slack connection, and never throws", async () => {
  const none = setup({ token: null });
  await none.notify(signin);
  await none.notify({ ...signin, id: "bsn_2", ownerUserId: null });
  expect(none.posts).toHaveLength(0);

  const failing = setup({ fail: true });
  await failing.notify(signin);
  expect(failing.logs).toHaveLength(1);
});

test("a run that gives up sends one last message, apart from the loss window", async () => {
  const { notify, gaveUp, posts } = setup();

  await notify(signin);
  await gaveUp(signin, "wfr_1");
  await gaveUp(signin, "wfr_1");

  expect(posts).toHaveLength(2);
  expect(posts[1]?.text).toContain("gave up");
  expect(posts[1]?.text).toContain("Run now");
});

test("a reminder touches the sign-in each time, and messages once per loss window", async () => {
  const { remind, gaveUp, posts, touched } = setup();

  await remind(signin);
  await remind(signin);
  await gaveUp(signin, "wfr_1");

  // Each look touches the row, so the app shows its notice again.
  expect(touched).toEqual(["ws_1/bsn_1", "ws_1/bsn_1", "ws_1/bsn_1"]);
  expect(posts.map((post) => post.text.split(":")[0])).toEqual([
    "Login required",
    "Evidence capture stopped",
  ]);

  const failing = setup({ touchFails: true });

  await failing.remind(signin);

  // A failed touch is logged; the Slack nudge still goes.
  expect(failing.logs).toHaveLength(1);
  expect(failing.posts).toHaveLength(1);
});
