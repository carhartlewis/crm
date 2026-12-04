import { describe, expect, test } from "bun:test";
import type { Db } from "@comp/core/db";
import type { HubEvent } from "@comp/core/events";
import { Effect } from "effect";
import { DRAFT_OUTPUT_SCHEMA, DRAFT_SKILL, draftMessage, makePolicyDraft } from "./policy-draft.ts";

const event: HubEvent = {
  id: "evt_1",
  type: "policy.drift_detected",
  workspaceId: "ws_1",
  subjectId: "pol_1",
  actorUserId: null,
  occurredAt: new Date("2026-12-03T10:00:00Z"),
  payload: { fact: "identity_provider" },
  depth: 1,
};

describe("policy-draft (9.4)", () => {
  test("with the agent off it fails with agent_off before it reads anything", async () => {
    // SAFETY: a database that must not be reached; any read would throw.
    const db = new Proxy(
      {},
      {
        get: () => {
          throw new Error("read the database");
        },
      },
    ) as Db;

    const listener = makePolicyDraft({ db, sessions: null });

    const failure = await Effect.runPromise(
      Effect.flip(
        listener.prepare?.([event], { workspaceId: "ws_1", now: new Date() }) ??
          Effect.die("no prepare"),
      ),
    );

    expect(failure).toMatchObject({ code: "agent_off" });
  });

  test("it listens to drift detections only, emits nothing and writes no rows", () => {
    // SAFETY: the listener reads the database only in `prepare`, which this test does not run.
    const listener = makePolicyDraft({ db: {} as Db, sessions: null });

    expect(listener.id).toBe("policy-draft");
    expect(listener.events).toEqual(["policy.drift_detected"]);
    expect(listener.emits).toEqual([]);
  });

  test("the message names the skill, the fact, the tools and asks for no questions", () => {
    const message = draftMessage({
      policy_id: "pol_1",
      policy_name: "Access Control Policy",
      fact: "identity_provider",
      fact_label: "identity provider",
      policy_value: "okta",
      tools_in_use: ["google-workspace"],
      tool_names: { okta: "Okta", "google-workspace": "Google Workspace" },
      policy_facts: { identity_provider: "okta" },
    });

    expect(message.startsWith(`Follow your ${DRAFT_SKILL} skill.`)).toBe(true);
    expect(message).toContain(
      "says its identity provider is Okta, but the workspace now uses Google Workspace",
    );
    expect(message).toContain("drift_fact identity_provider");
    expect(message).toContain("Never publish it");
    expect(message).toContain("don't ask questions");
    expect(DRAFT_OUTPUT_SCHEMA["required"]).toEqual(["version_id"]);
  });
});
