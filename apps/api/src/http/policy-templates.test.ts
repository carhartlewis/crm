import { describe, expect, test } from "bun:test";
import { POLICY_TEMPLATES } from "@comp/compliance/policy-templates";
import { Effect } from "effect";
import { getPolicyTemplate, listPolicyTemplates } from "./policy-templates.ts";

/** The policy template endpoints (spec 9.4): the list without bodies, and one with its body. */

describe("policy templates", () => {
  test("the list has every template in the set's order, without bodies", () => {
    const list = listPolicyTemplates();

    expect(list.map((template) => template.key)).toEqual(
      POLICY_TEMPLATES.map((template) => template.key),
    );
    expect(list.every((template) => !("body" in template))).toBe(true);
    expect(list.find((template) => template.key === "access-control")?.facts).toContain(
      "identity_provider",
    );
  });

  test("one template comes with its Markdown and placeholders", async () => {
    const detail = await Effect.runPromise(getPolicyTemplate("access-control"));

    expect(detail.name).toBe(POLICY_TEMPLATES.find((t) => t.key === "access-control")?.name ?? "");
    expect(detail.body).toContain("{{company}}");
  });

  test("an unknown key is not found", async () => {
    const failure = await Effect.runPromise(Effect.flip(getPolicyTemplate("no-such-policy")));

    expect(failure).toMatchObject({ _tag: "NotFound" });
  });
});
