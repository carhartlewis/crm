import { codeStorage } from "@comp/core/code-storage";
import { Auth, type AuthService } from "./Auth.ts";
import { calendarTool } from "./google-calendar.ts";
import { MailSync, type makeMailSync } from "./mail-sync.ts";
import { MailMessages, type mailMessages } from "./mail-messages.ts";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { DEAL_STAGES, LOGGED_ACTIVITY_TYPES } from "@comp/core/records";
import type { LocalTool } from "@comp/integrations/gateway";
import type { WebReader } from "@comp/core/brand";
import type { JevClient } from "@comp/memory/jev";
import { gatewayJev } from "@comp/memory/jev-gateway";
import { Context, Effect, Exit, Layer, Option, Redacted, Schema } from "effect";
import { Brand } from "./Brand.ts";
import { Enrichment } from "./Enrichment.ts";
import {
  type EnrichmentToolCaller,
  type EnrichmentToolDeps,
  enrichmentTools,
  pgContactMatches,
} from "./enrichment-tools.ts";
import { AppConfig } from "../config.ts";
import { Companies, type CompaniesService } from "./Companies.ts";
import { postgresDirectory } from "./comp-directory.ts";
import { factSubject } from "./fact-subject.ts";
import { Fields, type FieldsService } from "./Fields.ts";
import { fieldTools } from "./field-tools.ts";
import { Intel, type IntelService } from "./Intel.ts";
import { MailSender, type makeMailSender } from "./mail-send.ts";
import { mailTools } from "./mail-tools.ts";
import type { Pool } from "pg";
import { intelTools } from "./intel-tools.ts";
import { type AgentResult, Memory, type MemoryService } from "./Memory.ts";
import { Postgres } from "./Postgres.ts";
import { Records, type RecordsService } from "./Records.ts";
import { createWorkflowDraft } from "./workflow-create.ts";
import { pgWorkflowAdminStore } from "./workflow-admin-store-pg.ts";
import { eveWorkflowEditorAgent } from "./workflow-editor-agent.ts";

/**
 * The CRM's own tools on the MCP gateway (ADR 0018): the agent reaches companies, members and
 * memory the same way as connected apps, as `comp__<tool>`. Each runs as the caller in the
 * workspace their token names. Reads carry `readOnlyHint`; the agent asks before any other.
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
  readonly syncMail?: ReturnType<typeof makeMailSync>;
  readonly readMail?: ReturnType<typeof mailMessages>;
  readonly sendMail?: ReturnType<typeof makeMailSender>;
  readonly mailDb?: Pick<Pool, "query">;
  readonly directory: CompDirectory;
  readonly companies: CompaniesService;
  readonly records: RecordsService;
  readonly memory: Pick<
    MemoryService["agent"],
    "brandGuidelines" | "knowledge" | "search" | "remember" | "forget" | "research"
  >;
  /** context.dev, when the API has a key; without it the web tools aren't listed. */
  readonly web: WebReader | null;
  /** Jev, to file a fact under the company it is about; without it facts the agent gives no
   * company for stay with the workspace unless they name one. */
  readonly jev: JevClient | null;
  /** What the agent learns about records (ADR 0024); without it those tools aren't listed. */
  readonly intel?: IntelService;
  /** Custom fields; without it `comp__list_fields` and `comp__set_field_value` aren't listed. */
  readonly fields?: FieldsService;
  /** People and company enrichment (ADR 0027); without a treg token those tools aren't listed. */
  readonly enrichment?: Omit<EnrichmentToolDeps, "web"> | null;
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
    onNone: () => refuse("The CRM could not do that. Try again later."),
    onSome: (error) => refuse(error.message),
  });
}

const CompanyId = Schema.String.annotate({
  description: "A company id from comp__list_companies, such as com_…",
});

const ContactId = Schema.String.annotate({
  description: "A contact id from comp__list_contacts, such as ctc_…",
});

const DealId = Schema.String.annotate({
  description: "A deal id from comp__list_deals, such as del_…",
});

const OwnerId = Schema.optional(Schema.NullOr(Schema.String)).annotate({
  description: "A member's user id from comp__list_members; null leaves it unassigned.",
});

/** How many related records a `get_…` read includes: a company's people and deals, and so on. */
const RELATED_LIMIT = 100;

const Limit = Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })));

/** `order` and `after`: the list tools page through every record in creation order. */
const Order = Schema.optional(Schema.Literals(["name", "oldest"])).annotate({
  description:
    "name (the default) or oldest: creation order, oldest first. Use oldest with after to read every record page by page.",
});

const After = Schema.optional(Schema.String).annotate({
  description:
    "Only with order oldest: the `next` value of the previous page, as it was given. The list goes on after that record, even when it was deleted since.",
});

/** The page to read, or why the input is wrong. */
function pageOf(input: {
  readonly order?: "name" | "oldest" | undefined;
  readonly after?: string | undefined;
}):
  | { readonly ok: true; readonly page: ListPage }
  | { readonly ok: false; readonly message: string } {
  if (input.order === "oldest")
    return { ok: true, page: { order: "oldest", after: input.after ?? null } };

  return input.after === undefined
    ? { ok: true, page: { order: "name" } }
    : { ok: false, message: "Pass order oldest with after." };
}

/**
 * A list tool's answer. In creation order it adds `next`: the cursor to pass as `after` for the
 * next page, or null when this page is the last one.
 */
function listAnswer<
  K extends string,
  R extends { readonly id: string; readonly cursor?: string | undefined },
>(key: K, rows: readonly R[], page: ListPage, limit: number) {
  const shown = rows.map(({ cursor: _cursor, ...row }) => row);

  if (page.order === "name") return answer({ [key]: shown });

  const last = rows.at(-1);
  const next = rows.length === limit && last ? (last.cursor ?? last.id) : null;

  return answer({ [key]: shown, next });
}

const Text = (description: string) =>
  Schema.optional(Schema.NullOr(Schema.String)).annotate({ description });

const STAGE_HELP = `One of: ${DEAL_STAGES.map((stage) => `${stage.id} (${stage.label})`).join(", ")}.`;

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
          "Look up any company on the web: full brand profile, logos, colors, social profiles and company details. Set includeStyleguide to retrieve the website design system, font files and component CSS. Pass its website domain (best), its name, or a work email at it. Use it to research a company before adding it to the CRM or meeting it.",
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
  const actor = { userId: caller.userId, activeWorkspaceId: caller.workspaceId };

  return [
    ...(deps.web ? webTools(deps.web) : []),
    ...(deps.enrichment ? enrichmentTools({ ...deps.enrichment, web: deps.web }, caller) : []),
    tool(
      {
        name: "list_companies",
        description:
          "List the companies in the CRM (not archived), by name. Pass `query` to match part of a name or domain. To read every company, pass order oldest and follow `next` with after.",
        readOnly: true,
        input: Schema.Struct({
          query: Schema.optional(Schema.String),
          limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
          order: Order,
          after: After,
        }),
      },
      async (input) => {
        const asked = pageOf(input);

        if (!asked.ok) return refuse(asked.message);

        const { page } = asked;

        const limit = input.limit ?? 50;

        return listAnswer(
          "companies",
          await deps.directory.companies(
            caller.workspaceId,
            input.query?.trim() ?? "",
            limit,
            page,
          ),
          page,
          limit,
        );
      },
    ),
    tool(
      {
        name: "get_company",
        description:
          "One company in the CRM: name, domain, industry, location, about and owner, with its people (`contacts`) and its deals. `archivedAt` is set when it is archived, and `enrichedAt` is when research last finished. Read this to answer who we know at a company or what we have with them; no list call is needed.",
        readOnly: true,
        input: Schema.Struct({ id: CompanyId }),
      },
      async (input) => {
        const company = await deps.directory.company(caller.workspaceId, input.id);

        if (!company) return refuse("No company with that id in this workspace.");

        const { contacts: contactCount, openDeals: openDealCount, ...rest } = company;

        const [contacts, deals] = await Promise.all([
          deps.directory.contacts(
            caller.workspaceId,
            "",
            { companyId: company.id, dealId: "" },
            RELATED_LIMIT,
          ),
          deps.directory.deals(
            caller.workspaceId,
            "",
            { companyId: company.id, contactId: "", stage: "" },
            RELATED_LIMIT,
          ),
        ]);

        return answer({ ...rest, contactCount, openDealCount, contacts, deals });
      },
    ),
    tool(
      {
        name: "create_company",
        description: "Add a company to the CRM. The caller becomes its owner.",
        readOnly: false,
        input: Schema.Struct({
          name: Schema.String,
          domain: Schema.optional(Schema.NullOr(Schema.String)).annotate({
            description: "The company's website domain, such as acme.com.",
          }),
        }),
      },
      (input) => {
        const id = createId(ID_PREFIXES.company);

        return run(
          deps.companies
            .create(actor, { id, name: input.name, domain: input.domain ?? null })
            .pipe(Effect.as({ id, created: true })),
        );
      },
    ),
    tool(
      {
        name: "update_company",
        description:
          "Change a company's details. Leave out what stays the same; null clears a field. `archived: true` hides it from lists.",
        readOnly: false,
        input: Schema.Struct({
          id: CompanyId,
          name: Schema.optional(Schema.String),
          domain: Text("Website domain, such as acme.com."),
          website: Text("Full website URL."),
          description: Text("What the company does, in a few sentences."),
          industry: Text("One of the industry options from comp__list_fields."),
          employee_count: Text("Headcount as a source states it, such as 15 or 51-200."),
          founded_year: Text("The year it was founded, such as 2019."),
          city: Text(
            "Headquarters city in the selected country. Use comp__list_fields with country and city_query.",
          ),
          country: Text("Headquarters country code from comp__list_fields."),
          phone: Text("Main phone number."),
          email: Text("General contact email."),
          linkedin_url: Text("LinkedIn page URL."),
          twitter_url: Text("X (Twitter) URL."),
          github_url: Text("GitHub URL."),
          owner_id: OwnerId,
          primary_contact_id: Text("A contact at this company to mark as primary."),
          archived: Schema.optional(Schema.Boolean),
        }),
      },
      ({ id, ...patch }) =>
        run(deps.companies.update(actor, id, patch).pipe(Effect.as({ id, updated: true }))),
    ),
    tool(
      {
        name: "list_contacts",
        description:
          "List people across the CRM (not archived). Pass `query` to match a name, email or title, `companyId` for one company's people, and `dealId` for the people on one deal. To read every contact, pass order oldest and follow `next` with after.",
        readOnly: true,
        input: Schema.Struct({
          query: Schema.optional(Schema.String),
          companyId: Schema.optional(CompanyId),
          dealId: Schema.optional(DealId),
          limit: Limit,
          order: Order,
          after: After,
        }),
      },
      async (input) => {
        const asked = pageOf(input);

        if (!asked.ok) return refuse(asked.message);

        const { page } = asked;

        const limit = input.limit ?? 50;

        return listAnswer(
          "contacts",
          await deps.directory.contacts(
            caller.workspaceId,
            input.query?.trim() ?? "",
            { companyId: input.companyId ?? "", dealId: input.dealId ?? "" },
            limit,
            page,
          ),
          page,
          limit,
        );
      },
    ),
    tool(
      {
        name: "get_contact",
        description:
          "One contact: name, title, email, phone, company, owner, the deals they are on (`deals`) and saved memory (profile, facts and source status). `archivedAt` is set when they are archived, and `enrichedAt` is when research last finished. Read this before answering who someone is or what we know about them. A memory error means unavailable, not empty.",
        readOnly: true,
        input: Schema.Struct({ id: ContactId }),
      },
      async (input) => {
        const contact = await deps.directory.contact(caller.workspaceId, input.id);

        if (!contact) return refuse("No contact with that id in this workspace.");

        const [deals, memory] = await Promise.all([
          deps.directory.deals(
            caller.workspaceId,
            "",
            { companyId: "", contactId: contact.id, stage: "" },
            RELATED_LIMIT,
          ),
          deps.memory.knowledge(caller, { contactId: contact.id }),
        ]);

        return answer({ ...contact, deals, memory });
      },
    ),
    tool(
      {
        name: "create_contact",
        description:
          "Add a person to the CRM at their company. Every contact needs one: find it with comp__list_companies, or add it with comp__create_company first (for a founder or angel, the company they run or work at). The caller becomes the owner, and the CRM then researches them in the background (email, phone, photo, background). Nobody is added twice: when the person is already in the CRM (the same LinkedIn profile, the same email, or the same name at the same company), the CRM keeps the existing contact, fills its empty fields from yours, and returns `created: false` with its `id` and why it matched; use that id. Set `found_by_search` when the person came from comp__find_people.",
        readOnly: false,
        input: Schema.Struct({
          first_name: Schema.String,
          last_name: Text("Last name."),
          title: Text("Job title, such as Head of Security."),
          email: Text("Work email."),
          phone: Text("Phone number."),
          linkedin_url: Text("Their LinkedIn profile URL."),
          company_id: CompanyId,
          found_by_search: Schema.optional(Schema.Boolean),
        }),
      },
      (input) => {
        const id = createId(ID_PREFIXES.contact);
        const { found_by_search: searched, ...fields } = input;

        return run(
          deps.records.contacts
            .create(
              actor,
              { ...fields, id, source: searched ? "search" : "manual" },
              { onDuplicate: "merge" },
            )
            .pipe(
              Effect.map(({ txid: _txid, ...result }) =>
                result.created
                  ? { id: result.id, created: true }
                  : {
                      ...result,
                      note: result.archived
                        ? "Already in the CRM, archived. A member archived them; don't restore them unless asked."
                        : "Already in the CRM; nothing new was added.",
                    },
              ),
            ),
        );
      },
    ),
    tool(
      {
        name: "update_contact",
        description:
          "Change a contact's details. Leave out what stays the same; null clears a field. `archived: true` hides them from lists.",
        readOnly: false,
        input: Schema.Struct({
          id: ContactId,
          first_name: Schema.optional(Schema.String),
          last_name: Text("Last name."),
          title: Text("Job title."),
          email: Text("Work email."),
          phone: Text("Phone number."),
          linkedin_url: Text("LinkedIn profile URL."),
          twitter_url: Text("X (Twitter) URL."),
          github_url: Text("GitHub URL."),
          seniority: Text("Seniority, such as Executive or Manager."),
          function: Text("Function, such as Engineering or Finance."),
          company_id: Schema.optional(CompanyId).annotate({
            description: "Move them to another company. A contact always keeps one.",
          }),
          owner_id: OwnerId,
          archived: Schema.optional(Schema.Boolean),
        }),
      },
      ({ id, ...patch }) =>
        run(deps.records.contacts.update(actor, id, patch).pipe(Effect.as({ id, updated: true }))),
    ),
    tool(
      {
        name: "list_deals",
        description:
          "List deals across the CRM (not archived) with their company, stage, amount and close date. Filter by `query` (deal or company name), `companyId`, `contactId` (deals that person is on), or `stage` (a stage id, `open` or `closed`). To read every deal, pass order oldest and follow `next` with after.",
        readOnly: true,
        input: Schema.Struct({
          query: Schema.optional(Schema.String),
          companyId: Schema.optional(CompanyId),
          contactId: Schema.optional(ContactId),
          stage: Schema.optional(Schema.String),
          limit: Limit,
          order: Order,
          after: After,
        }),
      },
      async (input) => {
        const asked = pageOf(input);

        if (!asked.ok) return refuse(asked.message);

        const { page } = asked;

        const limit = input.limit ?? 50;

        return listAnswer(
          "deals",
          await deps.directory.deals(
            caller.workspaceId,
            input.query?.trim() ?? "",
            {
              companyId: input.companyId ?? "",
              contactId: input.contactId ?? "",
              stage: input.stage ?? "",
            },
            limit,
            page,
          ),
          page,
          limit,
        );
      },
    ),
    tool(
      {
        name: "get_deal",
        description:
          "One deal: stage, amount, currency, close date, company, owner, description, the people on it (`contacts`) and saved memory (profile, facts and source status). Read this before answering what we know about a deal. A memory error means unavailable, not empty.",
        readOnly: true,
        input: Schema.Struct({ id: DealId }),
      },
      async (input) => {
        const deal = await deps.directory.deal(caller.workspaceId, input.id);

        if (!deal) return refuse("No deal with that id in this workspace.");

        const [contacts, memory] = await Promise.all([
          deps.directory.contacts(
            caller.workspaceId,
            "",
            { companyId: "", dealId: deal.id },
            RELATED_LIMIT,
          ),
          deps.memory.knowledge(caller, { dealId: deal.id }),
        ]);

        return answer({ ...deal, contacts, memory });
      },
    ),
    tool(
      {
        name: "create_deal",
        description: "Open a deal with a company. The caller becomes the owner.",
        readOnly: false,
        input: Schema.Struct({
          name: Schema.String,
          company_id: CompanyId,
          stage: Schema.optional(Schema.String).annotate({ description: STAGE_HELP }),
          amount: Text("Amount, such as 186000."),
          currency: Schema.optional(Schema.String).annotate({
            description: "ISO code; USD by default.",
          }),
          expected_close_date: Text("Expected close date, YYYY-MM-DD."),
        }),
      },
      (input) => {
        const id = createId(ID_PREFIXES.deal);

        return run(
          deps.records.deals.create(actor, { ...input, id }).pipe(Effect.as({ id, created: true })),
        );
      },
    ),
    tool(
      {
        name: "update_deal",
        description:
          "Change a deal: its stage, amount, close date, owner or description. Moving to closed_lost or unqualified_to_buy needs `closed_reason`.",
        readOnly: false,
        input: Schema.Struct({
          id: DealId,
          name: Schema.optional(Schema.String),
          stage: Schema.optional(Schema.String).annotate({ description: STAGE_HELP }),
          closed_reason: Text("Why the deal was lost or unqualified."),
          amount: Text("Amount, such as 186000."),
          currency: Text("ISO currency code."),
          expected_close_date: Text("Expected close date, YYYY-MM-DD."),
          description: Text("Where the deal stands, in a few sentences."),
          owner_id: OwnerId,
          archived: Schema.optional(Schema.Boolean),
        }),
      },
      ({ id, ...patch }) =>
        run(deps.records.deals.update(actor, id, patch).pipe(Effect.as({ id, updated: true }))),
    ),
    tool(
      {
        name: "add_deal_contact",
        description: "Put a contact on a deal, with their role such as Champion or Economic buyer.",
        readOnly: false,
        input: Schema.Struct({ deal_id: DealId, contact_id: ContactId, role: Text("Their role.") }),
      },
      (input) =>
        run(
          deps.records.deals
            .attachContact(actor, input.deal_id, input.contact_id, input.role)
            .pipe(Effect.as({ added: true })),
        ),
    ),
    tool(
      {
        name: "log_activity",
        description: `Log a ${LOGGED_ACTIVITY_TYPES.join(", ")} on a company, contact or deal. Tasks can have a due time.`,
        readOnly: false,
        input: Schema.Struct({
          type: Schema.String.annotate({ description: LOGGED_ACTIVITY_TYPES.join(", ") }),
          subject: Text("Short title."),
          body: Text("The note or summary, in the member's words."),
          due_at: Text("Tasks: ISO due time."),
          company_id: Schema.optional(Schema.NullOr(CompanyId)),
          contact_id: Schema.optional(Schema.NullOr(ContactId)),
          deal_id: Schema.optional(Schema.NullOr(DealId)),
        }),
      },
      (input) => {
        const id = createId(ID_PREFIXES.activity);

        return run(
          deps.records.activities
            .create(actor, { ...input, id })
            .pipe(Effect.as({ id, logged: true })),
        );
      },
    ),
    tool(
      {
        name: "list_members",
        description:
          "The people in this CRM workspace: user id, name, email and role. Use the id as an owner.",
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
          "Search what the CRM remembers: research, members' notes, past chats and sent emails. Pass contactId, dealId or companyId to search that record. Without an id this searches only workspace memory, not all records; a name in the query does not choose a record. No matches does not mean the record has no facts: get_contact and get_deal include saved knowledge without a relevance filter.",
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
    ...(deps.intel ? intelTools(deps.intel, caller, deps.memory) : []),
    ...(deps.calendarTokens && deps.mailDb
      ? [calendarTool(deps.mailDb, caller, deps.calendarTokens)]
      : []),
    ...(deps.mailDb
      ? mailTools(deps.mailDb, caller, deps.sendMail, deps.readMail, deps.syncMail)
      : []),
    ...(deps.fields ? fieldTools(deps.fields, caller, deps.companies.profileRules) : []),
    // A workflow's own steps and agent sessions never start other workflows.
    ...(deps.startWorkflow && caller.origin !== "workflow"
      ? workflowTools(deps.startWorkflow, caller)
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
      const enrichment = yield* Enrichment;

      const directory = postgresDirectory(pool);

      const editor = Option.map(config.agentProxySecret, (secret) =>
        eveWorkflowEditorAgent(config.workflowsAgentUrl, Redacted.value(secret)),
      );

      const deps: CompToolDeps = {
        mailDb: pool,
        calendarTokens: (yield* Auth).googleTokens,
        sendMail: yield* MailSender,
        readMail: yield* MailMessages,
        syncMail: yield* MailSync,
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
        companies: yield* Companies,
        records: yield* Records,
        memory: (yield* Memory).agent,
        web: yield* Brand,
        jev: Option.isSome(config.aiGatewayApiKey) ? gatewayJev() : null,
        intel: yield* Intel,
        fields: yield* Fields,
        enrichment: enrichment
          ? {
              enrichment,
              matches: pgContactMatches((sql, params) => pool.query(sql, [...params])),
            }
          : null,
      };

      return {
        forCaller: (caller) => compTools(deps, caller),
        contextFor: (caller) => agentContext(deps.directory, caller),
      };
    }),
  ).pipe(
    Layer.provide([
      Postgres.layer,
      MailSender.layer,
      MailMessages.layer,
      MailSync.layer,
      Auth.layer,
      Companies.layer,
      Records.layer,
      Memory.layer,
      Intel.layer,
      Fields.layer,
      Enrichment.layer,
      Brand.layer,
    ]),
  );
}
