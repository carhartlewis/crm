import { CompApi } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { getPolicyTemplate, listPolicyTemplates } from "./policy-templates.ts";

/** The policy template endpoints (spec 9.4, 11): any signed-in member reads the set. */
export const PolicyTemplatesHandlers = HttpApiBuilder.group(
  CompApi,
  "policyTemplates",
  (handlers) =>
    handlers
      .handle("list", () => Effect.succeed(listPolicyTemplates()))
      .handle("get", ({ params }) => getPolicyTemplate(params.key)),
);
