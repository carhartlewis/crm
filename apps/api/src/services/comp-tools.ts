import { codeStorage } from "@comp/core/code-storage";
import type { WebReader } from "@comp/core/brand";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { LocalTool } from "@comp/integrations/gateway";
import type { JevClient } from "@comp/memory/jev";
import { gatewayJev } from "@comp/memory/jev-gateway";
import { Context, Effect, Exit, Layer, Option, Redacted, Schema } from "effect";
import type { Pool } from "pg";
import { AppConfig } from "../config.ts";
import { Auth, type AuthService } from "./Auth.ts";
import { Brand } from "./Brand.ts";
import { BrowserSignins } from "./browser-signins.ts";
import { Compliance } from "./Compliance.ts";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import { makeComplianceReads } from "./compliance/reads.ts";
import { type ComplianceToolDeps, complianceTools } from "./compliance-tools.ts";
import { type VendorToolDeps, vendorFindingTools } from "./compliance-tools-vendor.ts";
import { Pentests } from "./pentests/Pentests.ts";
import type { PentestsApiService } from "./pentests/pentests-api.ts";
import { pentestTools } from "./pentests/tools.ts";
import { Scans } from "./scans/Scans.ts";
import { VendorFindings } from "./vendor-findings.ts";
import { Controls } from "./Controls.ts";
import { postgresDirectory } from "./comp-directory.ts";
import type { EnrichmentToolCaller } from "./enrichment-tools.ts";
import { Evidence } from "./Evidence.ts";
import { factSubject } from "./fact-subject.ts";
import { calendarTool } from "./google-calendar.ts";
import { type AgentResult, Memory, type MemoryService } from "./Memory.ts";
import { People } from "./People.ts";
import { Policies } from "./Policies.ts";
import { Postgres } from "./Postgres.ts";
import { Risks } from "./Risks.ts";
import { Tasks } from "./Tasks.ts";
import { Vendors } from "./Vendors.ts";
import {
  type BrowserEvidenceToolDeps,
  browserEvidenceTools,
  makeSchedule,
  pgSignins,
} from "./browser-evidence/tools.ts";
import { createWorkflowDraft } from "./workflow-create.ts";
import { pgWorkflowAdminStore } from "./workflow-admin-store-pg.ts";
import { eveWorkflowEditorAgent } from "./workflow-editor-agent.ts";

/**
 * Comp AI's own tools on the MCP gateway (ADR 0018): the agent reaches members, memory and the
 * compliance records the same way as connected apps, as `comp__<tool>`. Each runs as the caller
 * in the workspace their token names. Reads carry `readOnlyHint`; the agent asks before any
 * other. The CRM's tools (companies, contacts, deals, activity, mail, people search, intel and
 * fields) are no longer listed (spec 4.10).
 */

export interface DirectoryCompany {
  readonly id: string;
  /**
   * In creation order: where the list goes on after this record (its creation time and id), so a
   * page still follows when the record is deleted. Never part of the tool's answer.
   */
  readonly cursor?: string;
  readonly name: string;
  readonly domain: string | null;
  readonly industry: string | null;
  readonly employee_count: string | null;
  readonly city: string | null;
  readonly country: string | null;
  readonly location: string | null;
  readonly description: string | null;
  readonly ownerName: string | null;
  readonly contacts: number;
  readonly openDeals: number;
  readonly lastActivityAt: string | null;
  readonly createdAt: string;
  /** When the company was archived; lists leave archived records out, `get_company` does not. */
  readonly archivedAt: string | null;
  /** When research last finished with `complete` (the research presets skip a fresh record). */
  readonly enrichedAt: string | null;
}

export interface DirectoryContact {
  readonly id: string;
  /**
   * In creation order: where the list goes on after this record (its creation time and id), so a
   * page still follows when the record is deleted. Never part of the tool's answer.
   */
  readonly cursor?: string;
  readonly name: string;
  readonly title: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly companyId: string | null;
  readonly companyName: string | null;
  readonly ownerName: string | null;
  readonly lastActivityAt: string | null;
  readonly archivedAt: string | null;
  readonly enrichedAt: string | null;
}

export interface DirectoryDeal {
  readonly id: string;
  /**
   * In creation order: where the list goes on after this record (its creation time and id), so a
   * page still follows when the record is deleted. Never part of the tool's answer.
   */
  readonly cursor?: string;
  readonly name: string;
  readonly stage: string;
  readonly amount: string | null;
  readonly currency: string;
  readonly expectedCloseDate: string | null;
  readonly companyId: string;
  readonly companyName: string;
  readonly ownerName: string | null;
  readonly description: string | null;
  readonly closedReason: string | null;
  readonly lastActivityAt: string | null;
  readonly archivedAt: string | null;
}

export interface DirectoryMember {
  readonly id?: string;
  readonly name: string;
  readonly email: string;
  readonly role: string;
}

export interface DirectoryWorkspace {
  readonly name: string;
  readonly website: string;
}

/**
 * Who the agent works for in a turn: the member and their workspace. The agent puts it in its
 * instructions, so "we" and "our" mean the workspace from the first message, before research of a
 * new workspace has saved any memory.
 */
export interface AgentContext {
  readonly workspace: DirectoryWorkspace;
  readonly member: DirectoryMember;
}

/**
 * How a list is ordered. `name` is the default. `oldest` is creation order (oldest first, then by
 * id), and `after` (the previous page's `next`: the last record's creation time and id, or a
 * record id) pages through it: the list goes on after that record. Workflows that must see every record (spec 9.1) page this way.
 */
export type ListPage =
  | { readonly order: "name" }
  | { readonly order: "oldest"; readonly after: string | null };

/** Workspace-scoped reads for the tools. */
export interface CompDirectory {
  companies(
    workspaceId: string,
    query: string,
    limit: number,
    page?: ListPage,
  ): Promise<readonly DirectoryCompany[]>;
  company(workspaceId: string, id: string): Promise<DirectoryCompany | null>;
  /** An empty `companyId` or `dealId` doesn't filter. */
  contacts(
    workspaceId: string,
    query: string,
    filter: { readonly companyId: string; readonly dealId: string },
    limit: number,
    page?: ListPage,
  ): Promise<readonly DirectoryContact[]>;
  contact(workspaceId: string, id: string): Promise<DirectoryContact | null>;
  /** `stage`: a stage id, `open`, `closed`, or empty for all. An empty filter doesn't filter. */
  deals(
    workspaceId: string,
    query: string,
    filter: { readonly companyId: string; readonly contactId: string; readonly stage: string },
    limit: number,
    page?: ListPage,
  ): Promise<readonly DirectoryDeal[]>;
  deal(workspaceId: string, id: string): Promise<DirectoryDeal | null>;
  members(workspaceId: string): Promise<readonly DirectoryMember[]>;
  workspace(workspaceId: string): Promise<DirectoryWorkspace | null>;
}

/** The caller's member row and workspace; null when they are not a member of it. */
export async function agentContext(
  directory: Pick<CompDirectory, "members" | "workspace">,
  caller: { readonly userId: string; readonly workspaceId: string },
): Promise<AgentContext | null> {
  const [workspace, members] = await Promise.all([
    directory.workspace(caller.workspaceId),
    directory.members(caller.workspaceId),
  ]);

  const member = members.find((row) => row.id === caller.userId);

  return workspace && member ? { workspace, member } : null;
}

export interface CompToolDeps {
  readonly calendarTokens?: AuthService["googleTokens"];
  readonly mailDb?: Pick<Pool, "query">;
  readonly directory: CompDirectory;
  readonly memory: Pick<
    MemoryService["agent"],
    "brandGuidelines" | "knowledge" | "search" | "remember" | "forget" | "research"
  >;
  /** context.dev, when the API has a key; without it the web tools aren't listed. */
  readonly web: WebReader | null;
  /** Jev, to file a fact under the company it is about; without it facts the agent gives no
   * company for stay with the workspace unless they name one. */
  readonly jev: JevClient | null;
  /** The compliance records and the hub (spec 11); without it those tools aren't listed. */
  readonly compliance?: ComplianceToolDeps;
  /** Vendor findings and scans (spec 9.1.6, 11); without it those tools aren't listed. */
  readonly vendorFindings?: VendorToolDeps;
  /** Pentest runs and findings (spec 9.2, 11); without it those tools aren't listed. */
  readonly pentests?: PentestsApiService;
  /** Scheduled browser captures and saved sign-ins (ADR 0058); without it those tools aren't listed. */
  readonly browserEvidence?: BrowserEvidenceToolDeps;
  /**
   * Starts a workflow draft whose editor chat opens with the member's request (spec 6); without
   * it `comp__start_workflow` isn't listed. Answers the draft's id, or why it could not start.
   */
  readonly startWorkflow?: (
    caller: { readonly userId: string; readonly workspaceId: string },
    input: { readonly name: string; readonly request: string },
  ) => Promise<
    { readonly ok: true; readonly id: string } | { readonly ok: false; readonly message: string }
  >;
}

/** `comp__start_workflow`: the `comp` agent hands a "make a workflow that…" request on. */
function workflowTools(
  start: NonNullable<CompToolDeps["startWorkflow"]>,
  caller: EnrichmentToolCaller,
): readonly LocalTool[] {
  return [
    tool(
      {
        name: "start_workflow",
        description:
          "Start a new workflow when the member asks for something that should run on its own: when an event happens (a company, contact or deal is created, a deal changes stage), on a schedule, or many times over. It creates a draft with the member's request as the first message of the workflow agent's chat, which writes, tests and publishes the steps with them. Nothing runs until they publish. The chat displays a named workflow chip and opens the editor. Confirm the draft briefly by name. Omit the workflow ID, path and link from your reply.",
        readOnly: false,
        input: Schema.Struct({
          name: Schema.String.annotate({
            description: "A short name for the workflow, such as Research new deals' contacts.",
          }),
          request: Schema.String.annotate({
            description: "The member's request in their own words, with every detail they gave.",
          }),
        }),
      },
      async (input) => {
        const started = await start(caller, input);

        return started.ok
          ? answer({
              id: started.id,
              note: "The workflow agent continues in the editor. Confirm the draft by name only. It runs once published.",
            })
          : refuse(started.message);
      },
    ),
  ];
}

/** How long saving a fact waits for Jev to say which company it is about. */
const SUBJECT_WAIT_MS = 3000;

/** The tool's answer: JSON the model reads. A type alias: MCP results need an index signature. */
export type ToolResult = {
  isError?: boolean;
  content: [{ type: "text"; text: string }];
};

export const answer = <T>(value: T): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});

export const refuse = (message: string): ToolResult => ({
  isError: true,
  content: [{ type: "text", text: message }],
});

const fromAgent = <T, D>(result: AgentResult<T>, done: D) =>
  result.ok ? answer(result.value ?? done) : refuse(result.message);

/** The first failure's message, as the model should read it. */
export async function run<A>(effect: Effect.Effect<A, { readonly message: string }>) {
  const exit = await Effect.runPromiseExit(effect);

  if (Exit.isSuccess(exit)) return answer(exit.value);

  return Option.match(Exit.findErrorOption(exit), {
    onNone: () => refuse("Comp AI could not do that. Try again later."),
    onSome: (error) => refuse(error.message),
  });
}

const CompanyId = Schema.String.annotate({
  description: "A company id, such as com_…",
});

const ContactId = Schema.String.annotate({
  description: "A contact id, such as ctc_…",
});

const DealId = Schema.String.annotate({
  description: "A deal id, such as del_…",
});

type ToolArguments = Parameters<LocalTool["call"]>[0];

/** The top-level parameters of a tool's input JSON Schema, and which are required. */
const InputParams = Schema.Struct({
  properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  required: Schema.optional(Schema.Array(Schema.String)),
});

const decodeInputParams = Schema.decodeUnknownOption(InputParams);

const NO_PARAMS: typeof InputParams.Type = {};

/** One tool: its MCP definition, and a call that decodes its arguments first. */
export function tool<S extends Schema.Top & { readonly DecodingServices: never }>(
  definition: {
    readonly name: string;
    readonly description: string;
    readonly readOnly: boolean;
    readonly destructive?: boolean;
    /** The tool reaches people outside the CRM, such as a sent email; such a change is risky. */
    readonly openWorld?: boolean;
    readonly input: S;
  },
  call: (input: S["Type"]) => Promise<ToolResult>,
): LocalTool {
  const decode = Schema.decodeUnknownOption(definition.input);
  const document = Schema.toJsonSchemaDocument(definition.input);
  const params = Option.getOrElse(decodeInputParams(document.schema), () => NO_PARAMS);
  const names = Object.keys(params.properties ?? {});
  const required = new Set(params.required ?? []);

  const takes = `comp__${definition.name} takes ${
    names.map((name) => (required.has(name) ? name : `${name}?`)).join(", ") || "no input"
  }.`;

  /**
   * The model often calls a deferred tool without reading its schema, guessing names such as
   * `contactId` for `contact_id`; a struct drops unknown keys, so the call fails for a missing
   * one. Name the keys it got wrong and the ones the tool takes, so the next call is right.
   */
  const hint = (args: ToolArguments) => {
    const unknown = Object.keys(args).filter((key) => !names.includes(key));

    return unknown.length > 0 ? `Unknown parameters: ${unknown.join(", ")}. ${takes}` : takes;
  };

  const hints = {
    readOnlyHint: definition.readOnly,
    destructiveHint: definition.destructive ?? false,
  };

  const annotations =
    definition.openWorld === undefined ? hints : { ...hints, openWorldHint: definition.openWorld };

  return {
    tool: {
      name: `comp__${definition.name}`,
      description: definition.description,
      // SAFETY: a Struct schema's JSON Schema document is an object schema.
      inputSchema: { ...document.schema, type: "object" } as LocalTool["tool"]["inputSchema"],
      annotations,
    },
    call: async (args) => {
      const input = decode(args);

      if (Option.isNone(input)) {
        return refuse(`Invalid input for comp__${definition.name}. ${hint(args)}`);
      }

      const result = await call(input.value);
      const [content] = result.content;
      const misnamed = hint(args);

      // A refusal after unknown keys most likely comes from them (a missing `domain`).
      return result.isError && misnamed !== takes ? refuse(`${content.text} ${misnamed}`) : result;
    },
  };
}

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

/** The caller's tools. `caller` comes from a verified token (OAuth MCP or agent token). */
/** context.dev, for any company or page on the web (ADR 0018). */
function webTools(web: WebReader): readonly LocalTool[] {
  return [
    tool(
      {
        name: "lookup_company",
        description:
          "Look up any company on the web: full brand profile, logos, colors, social profiles and company details. Set includeStyleguide to retrieve the website design system, font files and component CSS. Pass its website domain (best), its name, or a work email at it. Use it to research a company, such as a vendor, before you add it to Comp AI.",
        readOnly: true,
        input: Schema.Struct({
          includeStyleguide: Schema.optional(Schema.Boolean),
          domain: Schema.optional(Schema.String).annotate({ description: "Such as acme.com." }),
          name: Schema.optional(Schema.String).annotate({ description: "3 to 30 characters." }),
          email: Schema.optional(Schema.String).annotate({ description: "A work email." }),
        }),
      },
      async (input) => {
        const query = input.domain
          ? { domain: input.domain }
          : input.name
            ? { name: input.name }
            : input.email
              ? { email: input.email }
              : null;

        if (!query) return refuse("Pass a domain, a name or a work email.");

        const profile = await web.lookup(query, input.includeStyleguide);

        return profile ? answer(profile) : refuse("No company profile was found for that.");
      },
    ),
    tool(
      {
        name: "read_web_page",
        description:
          "Read one web page as clean Markdown (it is rendered first, so pages that need JavaScript work too): a company's pricing, about, careers or blog page, a news article, a document. Long pages are cut.",
        readOnly: true,
        input: Schema.Struct({
          url: Schema.String.annotate({ description: "The full http(s) URL." }),
        }),
      },
      async (input) => {
        const markdown = await web.readPage(input.url);

        return markdown
          ? answer({ url: input.url, markdown })
          : refuse("The page couldn't be read. Check the URL, or try another page.");
      },
    ),
  ];
}

export function compTools(deps: CompToolDeps, caller: EnrichmentToolCaller): readonly LocalTool[] {
  return [
    ...(deps.web ? webTools(deps.web) : []),
    tool(
      {
        name: "list_members",
        description:
          "The members of this workspace: user id, name, email and role. Use the id as an owner or assignee.",
        readOnly: true,
        input: Schema.Struct({}),
      },
      async () => answer({ members: await deps.directory.members(caller.workspaceId) }),
    ),
    tool(
      {
        name: "get_brand_guidelines",
        description:
          "Read the complete saved brand and website design source for branded content. Omit companyId for the workspace’s own brand. For a client brand pass its companyId. Use the exact recorded assets, colors and typography.",
        readOnly: true,
        input: Schema.Struct({ companyId: MemoryTarget.companyId }),
      },
      async (input) => fromAgent(await deps.memory.brandGuidelines(caller, input), {}),
    ),
    tool(
      {
        name: "search_memory",
        description:
          "Search what Comp AI remembers: research, members' notes, past chats and sent emails. Pass contactId, dealId or companyId to search that record. Without an id this searches only workspace memory, not all records; a name in the query does not choose a record. No matches does not mean the record has no facts: get_contact and get_deal include saved knowledge without a relevance filter.",
        readOnly: true,
        input: Schema.Struct({ query: Schema.String, ...MemoryTarget }),
      },
      async (input) => fromAgent(await deps.memory.search(caller, input), {}),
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
      async (input) => {
        // A fact about a person or a deal belongs on that record.
        if (input.contactId || input.dealId) {
          const record = input.contactId
            ? await deps.directory.contact(caller.workspaceId, input.contactId)
            : await deps.directory.deal(caller.workspaceId, input.dealId ?? "");

          return fromAgent(await deps.memory.remember(caller, { ...input, kind: "agent_fact" }), {
            saved: true,
            savedTo: record?.name ?? "the record",
            note: "Facts appear in memory a few seconds after saving.",
          });
        }

        // A fact about a company belongs on that company: when the agent gives none, the fact
        // goes to the one it names, or the one Jev judges it is about.
        const companyId =
          input.companyId ??
          (await factSubject(
            input.text,
            await deps.directory.companies(caller.workspaceId, "", 500),
            deps.jev,
            AbortSignal.timeout(SUBJECT_WAIT_MS),
          )) ??
          undefined;

        const company = companyId
          ? await deps.directory.company(caller.workspaceId, companyId)
          : null;

        return fromAgent(
          await deps.memory.remember(caller, { ...input, companyId, kind: "agent_fact" }),
          {
            saved: true,
            savedTo: company ? company.name : "the workspace",
            note: "Facts appear in memory a few seconds after saving.",
          },
        );
      },
    ),
    tool(
      {
        name: "forget",
        description: "Forget one remembered fact by its id, when the member says it is wrong.",
        readOnly: false,
        destructive: true,
        input: Schema.Struct({ factId: Schema.String, ...MemoryTarget }),
      },
      async (input) => fromAgent(await deps.memory.forget(caller, input), { forgotten: true }),
    ),
    ...(deps.calendarTokens && deps.mailDb
      ? [calendarTool(deps.mailDb, caller, deps.calendarTokens)]
      : []),
    ...(deps.compliance ? complianceTools(deps.compliance, caller) : []),
    ...(deps.vendorFindings ? vendorFindingTools(deps.vendorFindings, caller) : []),
    ...(deps.pentests ? pentestTools(deps.pentests, caller) : []),
    // A workflow's own steps and agent sessions never start or schedule other workflows.
    ...(deps.startWorkflow && caller.origin !== "workflow"
      ? workflowTools(deps.startWorkflow, caller)
      : []),
    ...(deps.browserEvidence && caller.origin !== "workflow"
      ? browserEvidenceTools(deps.browserEvidence, caller)
      : []),
  ];
}

/** The CRM tools for a gateway caller; tests provide `CompTools.of(...)` with fakes. */
export class CompTools extends Context.Service<
  CompTools,
  {
    readonly forCaller: (caller: EnrichmentToolCaller) => readonly LocalTool[];
    /** Who the agent works for (`GET /api/agent/context`); null when the caller isn't a member. */
    readonly contextFor: (caller: {
      readonly userId: string;
      readonly workspaceId: string;
    }) => Promise<AgentContext | null>;
  }
>()("@comp/api/services/CompTools") {
  static readonly layer = Layer.effect(
    CompTools,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const pool = yield* Postgres;
      const signins = yield* BrowserSignins;

      const directory = postgresDirectory(pool);

      const editor = Option.map(config.agentProxySecret, (secret) =>
        eveWorkflowEditorAgent(config.workflowsAgentUrl, Redacted.value(secret)),
      );

      const deps: CompToolDeps = {
        mailDb: pool,
        calendarTokens: (yield* Auth).googleTokens,
        directory,
        startWorkflow: Option.isSome(editor)
          ? async (caller, input) => {
              const member = (await directory.members(caller.workspaceId)).find(
                (row) => row.id === caller.userId,
              );

              if (!member) return { ok: false, message: "You are not a member of this workspace." };

              const id = createId(ID_PREFIXES.workflow);

              const exit = await Effect.runPromiseExit(
                createWorkflowDraft(
                  {
                    store: pgWorkflowAdminStore(
                      pool,
                      codeStorage(process.env["PIERRE_ORG"], process.env["PIERRE_PRIVATE_KEY"]),
                    ),
                    agent: editor.value,
                    newId: (kind) => createId(ID_PREFIXES[kind]),
                  },
                  { ...caller, name: member.name, email: member.email },
                  { id, name: input.name.slice(0, 120), message: input.request },
                ),
              );

              return Exit.isSuccess(exit)
                ? { ok: true, id }
                : Option.match(Exit.findErrorOption(exit), {
                    onNone: () => ({ ok: false, message: "The workflow could not be started." }),
                    onSome: (error) => ({ ok: false, message: error.message }),
                  });
            }
          : undefined,
        browserEvidence: {
          signins: (workspaceId) => pgSignins(pool, workspaceId),
          schedule: async (caller, input) => {
            // Loaded on use: `Workflows` imports the engine, which imports these tools.
            const [{ makeWorkflows }, { WorkflowRunRefused }] = await Promise.all([
              import("./Workflows.ts"),
              import("./WorkflowEngine.ts"),
            ]);

            const workflows = makeWorkflows({
              store: pgWorkflowAdminStore(
                pool,
                codeStorage(process.env["PIERRE_ORG"], process.env["PIERRE_PRIVATE_KEY"]),
              ),
              // Creating, editing and publishing a draft never starts, cancels or resumes a run.
              engine: {
                startRun: () =>
                  Effect.fail(
                    new WorkflowRunRefused({
                      reason: "unavailable",
                      message: "Not available here.",
                    }),
                  ),
                cancelRun: () => Effect.succeed({ canceled: false, txid: null }),
              },
              agent: null,
              newId: (kind) => createId(ID_PREFIXES[kind]),
              now: () => new Date(),
              sleep: () => Effect.void,
              checks: { resumed: async () => {} },
            });

            return makeSchedule(pool, workflows, (who, site, signinUrl) =>
              signins.forSchedule({ ...who, site, signinUrl }),
            )(caller, input);
          },
        },
        memory: (yield* Memory).agent,
        web: yield* Brand,
        jev: Option.isSome(config.aiGatewayApiKey) ? gatewayJev() : null,
        compliance: {
          reads: makeComplianceReads(yield* ComplianceKit),
          compliance: yield* Compliance,
          controls: yield* Controls,
          evidence: yield* Evidence,
          tasks: yield* Tasks,
          people: yield* People,
          policies: yield* Policies,
          vendors: yield* Vendors,
          risks: yield* Risks,
        },
        vendorFindings: { findings: yield* VendorFindings, scans: yield* Scans },
        pentests: yield* Pentests,
      };

      return {
        forCaller: (caller) => compTools(deps, caller),
        contextFor: (caller) => agentContext(deps.directory, caller),
      };
    }),
  ).pipe(
    Layer.provide([
      Postgres.layer,
      Auth.layer,
      Memory.layer,
      Brand.layer,
      ComplianceKit.layer,
      Compliance.layer,
      Controls.layer,
      Evidence.layer,
      Tasks.layer,
      People.layer,
      Policies.layer,
      Vendors.layer,
      Risks.layer,
      VendorFindings.layer,
      Scans.live,
      Pentests.live,
      BrowserSignins.layer,
    ]),
  );
}
