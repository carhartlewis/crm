import { NotFound, type PolicyTemplateDetail, type PolicyTemplateInfo } from "@comp/core/api";
import {
  POLICY_TEMPLATES,
  type PolicyTemplate,
  policyTemplate,
} from "@comp/compliance/policy-templates";
import { Effect } from "effect";

/**
 * The policy template set of `@comp/compliance/policy-templates` (spec 9.4), for the web picker
 * and the `draft-policy` skill. It is the same for every workspace and holds no workspace data.
 */

const infoOf = (template: PolicyTemplate): PolicyTemplateInfo => ({
  key: template.key,
  name: template.name,
  description: template.description,
  evidence: [...template.evidence],
  facts: [...template.facts],
});

/** Every template, in the set's order, without its body. */
export const listPolicyTemplates = (
  templates: readonly PolicyTemplate[] = POLICY_TEMPLATES,
): readonly PolicyTemplateInfo[] => templates.map(infoOf);

/** One template with its Markdown, or `NotFound`. */
export const getPolicyTemplate = (
  key: string,
  find: (key: string) => PolicyTemplate | null = policyTemplate,
): Effect.Effect<PolicyTemplateDetail, NotFound> => {
  const template = find(key);

  return template
    ? Effect.succeed({ ...infoOf(template), body: template.body })
    : Effect.fail(new NotFound({ message: "No policy template with that key." }));
};
