import { Effect, Schema } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { NamedCompany } from "../intel/fact-subject-adapter.ts";
import type { AgentResult, MemoryService } from "../memory/memory.ts";
import type { EnrichmentToolCaller } from "../enrichment/enrichment-tools.ts";
import { type AgentTool, answer, refuse, tool } from "./agent-tool.ts";
import type { CompDirectoryService } from "./comp-directory.ts";

/** The members and memory tools: who works here, and what Comp AI remembers (ADR 0018). */

/** The memory calls the tools make. */
export type ToolMemory = Pick<
  MemoryService["agent"],
  "brandGuidelines" | "search" | "remember" | "forget" | "research"
>;

/** Which company a fact is about: a company id, or null for the workspace. */
export type FactSubject = (
  text: string,
  companies: readonly NamedCompany[],
) => Effect.Effect<string | null, StoreError>;

export interface MemoryToolDeps {
  readonly directory: CompDirectoryService;
  readonly memory: ToolMemory;
  /** Which company a fact the agent gives no company for is about. */
  readonly subject: FactSubject;
}

const fromAgent = <T, D>(result: AgentResult<T>, done: D) =>
  result.ok ? answer(result.value ?? done) : refuse(result.message);

const CompanyId = Schema.String.annotate({
  description: "A company id, such as com_…",
});

const ContactId = Schema.String.annotate({
  description: "A contact id, such as ctc_…",
});

const DealId = Schema.String.annotate({
  description: "A deal id, such as del_…",
});

const MemoryTarget = {
  companyId: Schema.optional(CompanyId).annotate({
    description:
      "The company the memory is about. Pass at most one of companyId, contactId and dealId; leave all out for the workspace's own company.",
  }),
  contactId: Schema.optional(ContactId).annotate({
    description: "The person the memory is about.",
  }),
  dealId: Schema.optional(DealId).annotate({ description: "The deal the memory is about." }),
};

const SAVED_NOTE = "Facts appear in memory a few seconds after saving.";

export function memoryTools(deps: MemoryToolDeps, caller: EnrichmentToolCaller): AgentTool[] {
  const { directory, memory } = deps;

  return [
    tool(
      {
        name: "list_members",
        description:
          "The members of this workspace: user id, name, email and role. Use the id as an owner or assignee.",
        readOnly: true,
        input: Schema.Struct({}),
      },
      () =>
        directory.members(caller.workspaceId).pipe(Effect.map((members) => answer({ members }))),
    ),
    tool(
      {
        name: "get_brand_guidelines",
        description:
          "Read the complete saved brand and website design source for branded content. Omit companyId for the workspace’s own brand. For a client brand pass its companyId. Use the exact recorded assets, colors and typography.",
        readOnly: true,
        input: Schema.Struct({ companyId: MemoryTarget.companyId }),
      },
      (input) =>
        memory.brandGuidelines(caller, input).pipe(Effect.map((result) => fromAgent(result, {}))),
    ),
    tool(
      {
        name: "search_memory",
        description:
          "Search what Comp AI remembers: research, members' notes, past chats and sent emails. Pass contactId, dealId or companyId to search that record. Without an id this searches only workspace memory, not all records; a name in the query does not choose a record. No matches does not mean the record has no facts: get_contact and get_deal include saved knowledge without a relevance filter.",
        readOnly: true,
        input: Schema.Struct({ query: Schema.String, ...MemoryTarget }),
      },
      (input) => memory.search(caller, input).pipe(Effect.map((result) => fromAgent(result, {}))),
    ),
    tool(
      {
        name: "remember",
        description:
          "Save one lasting fact the member told you or asked you to remember, in their words. Pass `replaces` with a fact id when it corrects that fact. Never save secrets or private personal data.",
        readOnly: false,
        input: Schema.Struct({
          text: Schema.String,
          ...MemoryTarget,
          replaces: Schema.optional(Schema.String).annotate({
            description: "The id of a fact this one makes out of date.",
          }),
        }),
      },
      Effect.fnUntraced(function* (input) {
        // A fact about a person or a deal belongs on that record.
        if (input.contactId || input.dealId) {
          const record = input.contactId
            ? yield* directory.contact(caller.workspaceId, input.contactId)
            : yield* directory.deal(caller.workspaceId, input.dealId ?? "");

          const saved = yield* memory.remember(caller, { ...input, kind: "agent_fact" });

          return fromAgent(saved, {
            saved: true,
            savedTo: record?.name ?? "the record",
            note: SAVED_NOTE,
          });
        }

        // A fact about a company belongs on that company: when the agent gives none, the fact
        // goes to the one it names, or the one Jev judges it is about.
        const companyId =
          input.companyId ??
          (yield* deps.subject(
            input.text,
            yield* directory.companies(caller.workspaceId, "", 500),
          )) ??
          undefined;

        const company = companyId ? yield* directory.company(caller.workspaceId, companyId) : null;

        const saved = yield* memory.remember(caller, { ...input, companyId, kind: "agent_fact" });

        return fromAgent(saved, {
          saved: true,
          savedTo: company ? company.name : "the workspace",
          note: SAVED_NOTE,
        });
      }),
    ),
    tool(
      {
        name: "forget",
        description: "Forget one remembered fact by its id, when the member says it is wrong.",
        readOnly: false,
        destructive: true,
        input: Schema.Struct({ factId: Schema.String, ...MemoryTarget }),
      },
      (input) =>
        memory
          .forget(caller, input)
          .pipe(Effect.map((result) => fromAgent(result, { forgotten: true }))),
    ),
  ];
}
