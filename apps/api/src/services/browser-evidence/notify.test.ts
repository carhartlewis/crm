import { expect, test } from "bun:test";
import { createMemoryKv } from "@comp/core/kv";
import { makeSigninNotifier, signinLink } from "./notify.ts";

const signin = { id: "bsn_1", workspaceId: "ws_1", ownerUserId: "u1", label: "Google Admin" };

function setup(options: { readonly token?: string | null; readonly fail?: boolean } = {}) {
  const posts: { token: string; user: string; text: string }[] = [];
  const logs: string[] = [];

  const notifier = makeSigninNotifier({
    slackUsers: async () => [{ teamId: "T1", slackUserId: "U1" }],
    botToken: async () => (options.token === undefined ? "xoxb-1" : options.token),
    post: async (token, user, text) => {
      if (options.fail) throw new Error("slack down");
      posts.push({ token, user, text });
    },
    kv: createMemoryKv(),
    appUrl: "https://app.example.com/",
    log: (message) => logs.push(message),
  });

  return { notify: notifier.lost, gaveUp: notifier.gaveUp, posts, logs };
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
