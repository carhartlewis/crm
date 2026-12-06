import { POLICY_TEMPLATES, policyTemplate } from "@comp/compliance/policy-templates";
import { POLICY_FACTS, PolicyFacts } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Schema } from "effect";
import { type AgentTool, run, tool } from "../comp-tools/agent-tool.ts";
import { ToolRefused } from "../comp-tools/errors.ts";
import type { PoliciesService } from "./policies.ts";
import type { Actor } from "../records/record-writes.ts";

/**
 * The policy drafting tools on the gateway (spec 9.4, 11): the template set and
 * `comp__draft_policy_version`, which saves a draft with the tool facts its text uses. The
 * `draft-policy` and `draft-policy-edit` skills use them. A draft never publishes itself.
 */

const FACTS_HELP = `The tool facts the text names: ${POLICY_FACTS.join(", ")}, each a tool key such as okta, google-workspace, aws or github, or none. Publishing copies them to the policy, and Comp AI compares them with the tools the workspace uses. Left out, the draft keeps the policy's current facts.`;

/** `list_policy_templates` and `get_policy_template`: reads, with no workspace data. */
export function policyTemplateTools(): readonly AgentTool[] {
  return [
    tool(
      {
        name: "list_policy_templates",
        description:
          "The policy templates Comp AI ships (information security, access control, incident response and the other policies SOC 2 and ISO 27001 expect), with the tool facts each names.",
        readOnly: true,
        input: Schema.Struct({}),
      },
      () =>
        run(
          Effect.succeed({
            templates: POLICY_TEMPLATES.map((template) => ({
              key: template.key,
              name: template.name,
              description: template.description,
              facts: template.facts,
            })),
          }),
        ),
    ),
    tool(
      {
        name: "get_policy_template",
        description:
          "One policy template in Markdown. Replace {{company}} with the workspace's name and each {{<fact>}} with the tool the workspace uses for it.",
        readOnly: true,
        input: Schema.Struct({
          key: Schema.String.annotate({
            description: "A template key from list_policy_templates.",
          }),
        }),
      },
      (input) => {
        const template = policyTemplate(input.key);

        return run(
          template
            ? Effect.succeed(template)
            : Effect.fail(
                new ToolRefused({
                  message: `No template ${input.key}. Keys: ${POLICY_TEMPLATES.map((entry) => entry.key).join(", ")}.`,
                }),
              ),
        );
      },
    ),
  ];
}

/** `draft_policy_version`, with the facts of the text and, for a drift draft, its fact. */
export function draftPolicyVersionTool(
  deps: { readonly policies: PoliciesService },
  actor: Actor,
): AgentTool {
  return tool(
    {
      name: "draft_policy_version",
      description:
        "Save a new draft of a policy's text, in Markdown, with the tool facts it names. A draft is not published: its approver publishes or declines it.",
      readOnly: false,
      input: Schema.Struct({
        policy_id: Schema.String.annotate({ description: "A policy id, such as pol_…" }),
        body: Schema.String.annotate({ description: "The whole policy in Markdown." }),
        facts: Schema.optional(PolicyFacts).annotate({ description: FACTS_HELP }),
        drift_fact: Schema.optional(Schema.Literals(POLICY_FACTS)).annotate({
          description:
            "Only for a draft that brings the policy back in line with the tools in use: the fact it fixes. facts must then give its new value.",
        }),
      }),
    },
    ({ policy_id, ...input }) => {
      const id = createId(ID_PREFIXES.policy_version);

      return run(
        deps.policies
          .draftVersion(actor, policy_id, { ...input, id }, "agent")
          .pipe(Effect.as({ id })),
      );
    },
  );
}
