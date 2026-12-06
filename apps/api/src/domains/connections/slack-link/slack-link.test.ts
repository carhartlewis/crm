import { describe, expect, test } from "bun:test";
import { Effect, Layer, Option } from "effect";
import { Connections, type ConnectionsService } from "../connections.ts";
import { memoryConnections } from "../testing.ts";
import { type SlackCallbackAnswer, SlackLink, type SlackLinkMember } from "./slack-link.ts";
import { type SlackGrant, SlackOAuth, type SlackOAuthService } from "./slack-oauth.ts";

const alice: SlackLinkMember = { userId: "u_alice", workspaceId: "ws_a" };

const desktop = { port: 51_234, state: "desktop-state-0123456789" };

/** A Slack sign-in over a map: codes Slack grants, and what the flow keeps in Redis. */
function setup(options: { configured?: boolean; linkRefusal?: string } = {}) {
  const kept = new Map<string, { readonly value: string; readonly seconds: number }>();
  const grants = new Map<string, SlackGrant>([["code_ok", { teamId: "T1", slackUserId: "U1" }]]);
  const linked: unknown[] = [];

  const oauth: SlackOAuthService = {
    configured: options.configured ?? true,
    authorizeUrl: (state) => new URL(`https://slack.test/authorize?state=${state}`),
    put: (key, value, seconds) =>
      Effect.sync(() => {
        kept.set(key, { value, seconds });
      }),
    take: (key) =>
      Effect.sync(() => {
        const entry = kept.get(key);

        kept.delete(key);

        return entry?.value ?? null;
      }),
    exchange: (code) => Effect.succeed(Option.fromNullishOr(grants.get(code))),
  };

  const slack: ConnectionsService["slack"] = {
    ...memoryConnections().service.slack,
    link: (member, teamId, slackUserId) =>
      Effect.sync(() => {
        linked.push({ member, teamId, slackUserId });

        return options.linkRefusal
          ? { ok: false as const, message: options.linkRefusal }
          : { ok: true as const };
      }),
  };

  const layer = SlackLink.layer.pipe(
    Layer.provide([
      Layer.succeed(SlackOAuth, oauth),
      Layer.succeed(Connections, { ...memoryConnections().service, slack }),
    ]),
  );

  const run = <A, E>(effect: (link: SlackLink["Service"]) => Effect.Effect<A, E>) =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          return yield* effect(yield* SlackLink);
        }),
        layer,
      ),
    );

  return { kept, linked, run };
}

/** The state Slack's sign-in URL carries. */
const stateOf = (url: string) => new URL(url).searchParams.get("state") ?? "";

/** Reads the member, and counts the reads. */
function memberReader(member: SlackLinkMember | null) {
  const reads = { count: 0 };

  return {
    reads,
    member: Effect.sync(() => {
      reads.count += 1;

      return member;
    }),
  };
}

describe("Link Slack's start", () => {
  test("keeps the pending member for ten minutes, under the sign-in's state", async () => {
    const env = setup();
    const { url } = await env.run((link) => link.connect(alice, null));
    const state = stateOf(url);

    expect(state).toMatch(/^[a-f0-9]{64}$/);
    expect(env.kept.get("slack:oauth:" + state)).toEqual({
      value: JSON.stringify(["u_alice", "ws_a"]),
      seconds: 600,
    });

    const fromApp = await env.run((link) => link.connect(alice, desktop));

    expect(env.kept.get("slack:oauth:" + stateOf(fromApp.url))?.value).toBe(
      JSON.stringify({ userId: "u_alice", workspaceId: "ws_a", ...desktop }),
    );
  });

  test("refuses without the Slack app, and a malformed desktop return", async () => {
    const off = await setup({ configured: false }).run((link) =>
      Effect.flip(link.connect(alice, "malformed")),
    );

    expect(off).toMatchObject({
      _tag: "SlackNotConfigured",
      message: "Slack is not configured for Comp AI yet.",
    });

    const malformed = await setup().run((link) => Effect.flip(link.connect(alice, "malformed")));

    expect(malformed).toMatchObject({
      _tag: "InvalidDesktopCallback",
      message: "Invalid desktop callback",
    });
  });
});

describe("Slack's redirect", () => {
  test("links the signed-in member who started the sign-in", async () => {
    const env = setup();
    const { url } = await env.run((link) => link.connect(alice, null));
    const reader = memberReader(alice);

    expect(await env.run((link) => link.callback(stateOf(url), "code_ok", reader.member))).toEqual({
      to: "settings",
      outcome: { ok: true },
    });
    expect(env.linked).toEqual([{ member: alice, teamId: "T1", slackUserId: "U1" }]);
  });

  test("fails a bad state, another member, no code, or a used sign-in", async () => {
    const env = setup();

    const failed: SlackCallbackAnswer = {
      to: "settings",
      outcome: { ok: false, message: "failed" },
    };

    const reader = memberReader(alice);

    expect(await env.run((link) => link.callback("bad", "code_ok", reader.member))).toEqual(failed);

    const started = async () => stateOf((await env.run((link) => link.connect(alice, null))).url);
    const bob = memberReader({ userId: "u_bob", workspaceId: "ws_a" });
    const alicesState = await started();

    // Bob's session finishes the sign-in Alice started.
    expect(await env.run((link) => link.callback(alicesState, "code_ok", bob.member))).toEqual(
      failed,
    );

    const state = await started();

    expect(await env.run((link) => link.callback(state, null, reader.member))).toEqual(failed);
    // The sign-in was taken once; its state is spent.
    expect(await env.run((link) => link.callback(state, "code_ok", reader.member))).toEqual(failed);
    expect(env.linked).toEqual([]);
  });

  test("hands a desktop sign-in back to the app, which alone redeems it", async () => {
    const env = setup();
    const { url } = await env.run((link) => link.connect(alice, desktop));
    const reader = memberReader(null);
    const answer = await env.run((link) => link.callback(stateOf(url), "code_ok", reader.member));

    expect(answer).toMatchObject({ to: "desktop", desktop });
    // The browser that finished the sign-in is not the app's session: no member is read.
    expect(reader.reads.count).toBe(0);

    const handoff = answer.to === "desktop" && "code" in answer.result ? answer.result.code : "";

    expect(env.kept.get(`slack:redeem:${handoff}:u_alice:ws_a`)).toEqual({
      value: "code_ok",
      seconds: 120,
    });

    await env.run((link) => link.redeem(alice, handoff));

    expect(env.linked).toEqual([{ member: alice, teamId: "T1", slackUserId: "U1" }]);
  });

  test("a denied desktop sign-in goes back to the app with an error and no handoff", async () => {
    const env = setup();
    const { url } = await env.run((link) => link.connect(alice, desktop));

    const answer = await env.run((link) =>
      link.callback(stateOf(url), null, memberReader(null).member),
    );

    expect(answer).toEqual({ to: "desktop", desktop, result: { error: "denied" } });
    expect([...env.kept.keys()]).toEqual([]);
  });
});

describe("redeeming a desktop handoff", () => {
  const expired = "Slack authorization expired or failed. Link Slack again.";

  test("an unknown handoff, or a code Slack refuses, has expired", async () => {
    const env = setup();

    expect(await env.run((link) => Effect.flip(link.redeem(alice, "a".repeat(64))))).toMatchObject({
      _tag: "SlackLinkFailed",
      message: expired,
    });

    env.kept.set(`slack:redeem:${"b".repeat(64)}:u_alice:ws_a`, {
      value: "code_bad",
      seconds: 120,
    });

    expect(await env.run((link) => Effect.flip(link.redeem(alice, "b".repeat(64))))).toMatchObject({
      _tag: "SlackLinkFailed",
      message: expired,
    });
  });

  test("says why the link was refused", async () => {
    const env = setup({ linkRefusal: "Choose a workspace you belong to first." });

    env.kept.set(`slack:redeem:${"c".repeat(64)}:u_alice:ws_a`, { value: "code_ok", seconds: 120 });

    expect(await env.run((link) => Effect.flip(link.redeem(alice, "c".repeat(64))))).toMatchObject({
      _tag: "SlackLinkFailed",
      message: "Choose a workspace you belong to first.",
    });
  });
});
