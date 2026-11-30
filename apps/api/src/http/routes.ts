import { MailMessages } from "../services/mail-messages.ts";
import { MailSender } from "../services/mail-send.ts";
import { MailDrafts } from "../services/mail-drafts.ts";
import {
  ACTIVITIES_SYNC_PATH,
  AgentUnavailable,
  UpstreamUnavailable,
  CHAT_SPACE_MEMBERS_SYNC_PATH,
  CHAT_SPACES_SYNC_PATH,
  CHATS_SYNC_PATH,
  COMPANIES_SYNC_PATH,
  CONNECTIONS_SYNC_PATH,
  CONTACTS_SYNC_PATH,
  CrmApi,
  CUSTOM_CONNECTORS_SYNC_PATH,
  CurrentSession,
  CurrentUser,
  DEAL_CONTACTS_SYNC_PATH,
  DEALS_SYNC_PATH,
  FIELD_DEFINITIONS_SYNC_PATH,
  FIELD_OPTIONS_SYNC_PATH,
  FIELD_VALUES_SYNC_PATH,
  Forbidden,
  Invalid,
  NoActiveWorkspace,
  NotFound,
  SKILLS_SYNC_PATH,
  MEMORY_FACTS_SYNC_PATH,
  MEMORY_SOURCES_SYNC_PATH,
  SIDEBAR_SYNC_PATH,
  WORKSPACE_DIRECTORY_SYNC_PATH,
  DIRECTORY_MEMBERS_SYNC_PATH,
  DIRECTORY_USERS_SYNC_PATH,
  MAILBOX_STATUS_SYNC_PATH,
  DRAFT_STATUS_SYNC_PATH,
  COMPANY_VISITS_SYNC_PATH,
  CONTACT_VISITS_SYNC_PATH,
  WORKSPACE_SETTINGS_SYNC_PATH,
  EXCHANGE_RATES_SYNC_PATH,
  SAVED_VIEWS_SYNC_PATH,
  CONTACT_BRIEFS_SYNC_PATH,
  CONTACT_FACTS_SYNC_PATH,
  Unauthorized,
  USAGE_COSTS_SYNC_PATH,
  USAGE_EXPORT_PATH,
  USAGE_SYNC_PATH,
  FillTooLarge,
  WORKFLOWS_SYNC_PATH,
  WORKFLOW_RUNS_SYNC_PATH,
  WORKFLOW_STEP_ITEMS_SYNC_PATH,
  WORKFLOW_RUN_ITEMS_SYNC_PATH,
  WORKFLOW_RUN_STEPS_SYNC_PATH,
  WORKFLOW_VERSIONS_SYNC_PATH,
  WORKFLOW_STEP_RUNS_SYNC_PATH,
  WORKFLOW_TRIGGERS_SYNC_PATH,
} from "@crm/core/api";
import { createGateway } from "@crm/integrations/gateway";
import { clientMetadata } from "@crm/integrations/oauth";
import { Effect, Layer, Option, Result, Schema } from "effect";
import {
  HttpEffect,
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { Auth, type McpPrincipal } from "../services/Auth.ts";
import { type ChatActor, Chats, isRelayPath, isRelaySocketPath } from "../services/Chats.ts";
import { pipeRelaySocket } from "./relay-socket.ts";
import { Companies } from "../services/Companies.ts";
import { CrmTools } from "../services/crm-tools.ts";
import { type Actor, Connections } from "../services/Connections.ts";
import { Electric } from "../services/Electric.ts";
import { Fields } from "../services/Fields.ts";
import { ChatFiles, Images } from "../services/Images.ts";
import { Records } from "../services/Records.ts";
import { Intel } from "../services/Intel.ts";
import { type AgentResult, Memory } from "../services/Memory.ts";
import { Skills } from "../services/Skills.ts";
import { Money } from "../services/Money.ts";
import { SavedViews } from "../services/SavedViews.ts";
import { Usage } from "../services/Usage.ts";
import { WorkflowEngine } from "../services/WorkflowEngine.ts";
import { Workflows } from "../services/Workflows.ts";
import { WorkflowAgentRoutes } from "./workflow-agent-routes.ts";
import { WorkflowRoutes, WorkflowsHandlers } from "./workflow-routes.ts";
import { AuthenticationLive } from "./Authentication.ts";
import { TrackingHandlers, TrackingRoutes } from "./tracking-routes.ts";
import { clientIp, withClientIp } from "./client-ip.ts";
import { callbackFromUrl, startFromUrl } from "./desktop.ts";
import {
  activitiesSync,
  chatSpaceMembersSync,
  chatSpacesSync,
  chatsSync,
  companiesSync,
  connectionsSync,
  contactsSync,
  customConnectorsSync,
  dealContactsSync,
  dealsSync,
  fieldDefinitionsSync,
  fieldOptionsSync,
  fieldValuesSync,
  skillsSync,
  memoryFactsSync,
  memorySourcesSync,
  sidebarSync,
  workspaceSettingsSync,
  recordVisitsSync,
  exchangeRatesSync,
  savedViewsSync,
  contactBriefsSync,
  usageCostsSync,
  usageSync,
  contactFactsSync,
  runIdOf,
  workflowRunItemsSync,
  workflowRunStepsSync,
  workflowRunsSync,
  workflowStepItemsSync,
  workflowStepRunsSync,
  workflowsSync,
  workflowTriggersSync,
  workflowVersionsSync,
  type SyncSpec,
} from "./sync-proxy.ts";

const SystemHandlers = HttpApiBuilder.group(CrmApi, "system", (handlers) =>
  handlers.handle("health", () => Effect.void),
);

const AccountHandlers = HttpApiBuilder.group(CrmApi, "account", (handlers) =>
  Effect.gen(function* () {
    const images = yield* Images;

    return handlers
      .handle("me", () =>
        Effect.gen(function* () {
          return yield* CurrentUser;
        }),
      )
      .handle("avatar", ({ payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const bytes = Uint8Array.fromBase64(payload.image);
          const url = yield* Effect.promise(() => images.uploadAvatar(user.id, bytes));

          if (!url) {
            return yield* Effect.fail(
              new Invalid({ message: "Choose a PNG, JPEG or WebP image under 1 MB" }),
            );
          }

          return { url };
        }),
      );
  }),
);

/** The acting user and the session's workspace; services verify membership. */
const actor = Effect.gen(function* () {
  const user = yield* CurrentUser;
  const session = yield* CurrentSession;

  return { userId: user.id, activeWorkspaceId: session.activeWorkspaceId } satisfies Actor;
});

const mailCaller = Effect.gen(function* () {
  const { userId, activeWorkspaceId } = yield* actor;

  if (!activeWorkspaceId)
    return yield* Effect.fail(new NoActiveWorkspace({ message: "Select a workspace." }));

  return { userId, workspaceId: activeWorkspaceId };
});

function mailRequest<A>(call: () => Promise<A>) {
  return Effect.tryPromise({
    try: call,
    catch: (cause) =>
      cause instanceof Invalid || cause instanceof NotFound
        ? cause
        : new UpstreamUnavailable({
            message: "Google Mail is unavailable. Check the draft status before retrying.",
          }),
  });
}

const MailHandlers = HttpApiBuilder.group(
  CrmApi,
  "mail",
  Effect.fn(function* (handlers) {
    const auth = yield* Auth;
    const readMessage = yield* MailMessages;
    const drafts = yield* MailDrafts;
    const send = yield* MailSender;

    return handlers
      .handle("setConnection", ({ payload }) =>
        Effect.gen(function* () {
          const { userId } = yield* mailCaller;
          yield* Effect.tryPromise({
            try: () => auth.setMailConnection(userId, payload.connect),
            catch: () =>
              new UpstreamUnavailable({ message: "Could not update your Google Mail connection." }),
          });

          return { ok: true };
        }),
      )
      .handle("getMessage", ({ params }) =>
        Effect.flatMap(mailCaller, (caller) => mailRequest(() => readMessage(caller, params.id))),
      )
      .handle("replyDraft", ({ params }) =>
        Effect.flatMap(mailCaller, (caller) => mailRequest(() => drafts.reply(caller, params.id))),
      )
      .handle("saveDraft", ({ params, payload }) =>
        Effect.flatMap(mailCaller, (caller) =>
          mailRequest(() => drafts.save(caller, params.id, payload)),
        ),
      )
      .handle("getDraft", ({ params }) =>
        Effect.flatMap(mailCaller, (caller) => mailRequest(() => drafts.get(caller, params.id))),
      )
      .handle("send", ({ params, query }) =>
        Effect.gen(function* () {
          const caller = yield* mailCaller;
          const result = yield* mailRequest(() => send(caller, params.id, false, query.revision));

          if (!result.ok) return yield* Effect.fail(new Invalid({ message: result.message }));

          return {
            id: result.id,
            gmailMessageId: result.gmailMessageId,
            txid: result.txid,
            logged: result.logged,
          };
        }),
      );
  }),
);

const CompaniesHandlers = HttpApiBuilder.group(
  CrmApi,
  "companies",
  Effect.fn(function* (handlers) {
    const companies = yield* Companies;

    return handlers
      .handle("create", ({ payload }) =>
        Effect.flatMap(actor, (who) => companies.create(who, payload)),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => companies.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => companies.remove(who, params.id)),
      )
      .handle("enrich", ({ params }) =>
        Effect.flatMap(actor, (who) => companies.enrich(who, params.id)),
      );
  }),
);

const ContactsHandlers = HttpApiBuilder.group(
  CrmApi,
  "contacts",
  Effect.fn(function* (handlers) {
    const { contacts } = yield* Records;

    return handlers
      .handle("create", ({ payload }) =>
        Effect.flatMap(actor, (who) =>
          contacts.create(who, payload).pipe(Effect.map(({ txid }) => ({ txid }))),
        ),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => contacts.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => contacts.remove(who, params.id)),
      );
  }),
);

const DealsHandlers = HttpApiBuilder.group(
  CrmApi,
  "deals",
  Effect.fn(function* (handlers) {
    const { deals } = yield* Records;

    return handlers
      .handle("create", ({ payload }) => Effect.flatMap(actor, (who) => deals.create(who, payload)))
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => deals.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => deals.remove(who, params.id)),
      )
      .handle("attachContact", ({ params, payload }) =>
        Effect.flatMap(actor, (who) =>
          deals.attachContact(who, params.id, params.contactId, payload.role),
        ),
      )
      .handle("detachContact", ({ params }) =>
        Effect.flatMap(actor, (who) => deals.detachContact(who, params.id, params.contactId)),
      );
  }),
);

const ActivitiesHandlers = HttpApiBuilder.group(
  CrmApi,
  "activities",
  Effect.fn(function* (handlers) {
    const { activities } = yield* Records;

    return handlers
      .handle("create", ({ payload }) =>
        Effect.flatMap(actor, (who) => activities.create(who, payload)),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => activities.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => activities.remove(who, params.id)),
      );
  }),
);

const FieldsHandlers = HttpApiBuilder.group(
  CrmApi,
  "fields",
  Effect.fn(function* (handlers) {
    const fields = yield* Fields;
    const workflows = yield* WorkflowEngine;
    const workflowsService = yield* Workflows;

    return (
      handlers
        .handle("create", ({ payload }) =>
          Effect.flatMap(actor, (who) => fields.create(who, payload)),
        )
        .handle("update", ({ params, payload }) =>
          Effect.flatMap(actor, (who) => fields.update(who, params.id, payload)),
        )
        .handle("reorder", ({ payload }) =>
          Effect.flatMap(actor, (who) => fields.reorder(who, payload.entity, payload.ids)),
        )
        .handle("createOption", ({ params, payload }) =>
          Effect.flatMap(actor, (who) => fields.createOption(who, params.id, payload)),
        )
        .handle("updateOption", ({ params, payload }) =>
          Effect.flatMap(actor, (who) =>
            fields.updateOption(who, params.id, params.optionId, payload),
          ),
        )
        .handle("reorderOptions", ({ params, payload }) =>
          Effect.flatMap(actor, (who) => fields.reorderOptions(who, params.id, payload.ids)),
        )
        .handle("putValue", ({ payload }) =>
          Effect.flatMap(actor, (who) => fields.putValue(who, payload)),
        )
        .handle("fillEstimate", ({ params, query }) =>
          Effect.gen(function* () {
            const who = yield* actor;
            const refill = query.refill === "1" || query.refill === "true";
            const target = yield* fields.fillTarget(who, params.id, refill);
            const max = yield* workflowsService.fillLimit(who.activeWorkspaceId ?? "");

            return { count: target.count, max, entity: target.entity, label: target.label };
          }),
        )
        // "Fill the rest" is a manual run of the `fill-field` system workflow (spec 9.1): one
        // live run per field, and a double press (the same `pressId`) starts one run.
        .handle("fill", ({ params, payload }) =>
          Effect.gen(function* () {
            const who = yield* actor;
            const refill = payload.refill === true;
            const target = yield* fields.fillTarget(who, params.id, refill);
            const max = yield* workflowsService.fillLimit(who.activeWorkspaceId ?? "");

            if (target.count > max)
              return yield* new FillTooLarge({
                message: `${target.label} has ${target.count} empty records, more than one fill allows (${max}). An owner or admin can raise the limit in the Fill a field workflow.`,
                count: target.count,
                max,
              });

            return yield* workflows
              .startPresetRun({
                workspaceId: who.activeWorkspaceId ?? "",
                presetKey: "fill-field",
                kind: "manual",
                input: { field_id: target.id, refill },
                requestKey: `fill:${target.id}:${payload.pressId}`,
                dedupeKey: `field:${target.id}`,
                startedBy: who.userId,
              })
              .pipe(
                Effect.catchTag(
                  "WorkflowRunRefused",
                  (refused): Effect.Effect<never, AgentUnavailable | Invalid> =>
                    refused.reason === "unavailable"
                      ? Effect.fail(new AgentUnavailable({ message: refused.message }))
                      : Effect.fail(new Invalid({ message: refused.message })),
                ),
              );
          }),
        )
    );
  }),
);

/** The acting user as the agent sees them, and the session's workspace (ADR 0018). */
const chatActor = Effect.gen(function* () {
  const user = yield* CurrentUser;
  const session = yield* CurrentSession;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    activeWorkspaceId: session.activeWorkspaceId,
  } satisfies ChatActor;
});

const ChatsHandlers = HttpApiBuilder.group(CrmApi, "chats", (handlers) =>
  Effect.gen(function* () {
    const chats = yield* Chats;
    const files = yield* ChatFiles;

    // Only someone who can see the chat attaches files to it.
    const inChat = (id: string) => Effect.flatMap(chatActor, (who) => chats.visible(who, id));

    const refused = new Invalid({
      message: "Attach a document, sheet, image or text file under 30 MB",
    });

    return handlers
      .handle("prewarm", () => Effect.flatMap(chatActor, chats.prewarm))
      .handle("create", ({ payload }) =>
        Effect.flatMap(chatActor, (who) => chats.create(who, payload)),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(chatActor, (who) => chats.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(chatActor, (who) => chats.remove(who, params.id)),
      )
      .handle("history", ({ params }) =>
        Effect.flatMap(chatActor, (who) => chats.history(who, params.id)),
      )
      .handle("followUp", ({ params, payload }) =>
        Effect.flatMap(chatActor, (who) => chats.followUp(who, params.id, payload)),
      )
      .handle("startFile", ({ params, payload }) =>
        Effect.gen(function* () {
          yield* inChat(params.id);

          const upload = yield* Effect.promise(() =>
            files.start(params.id, payload.filename, payload.size),
          );

          return upload ?? (yield* Effect.fail(refused));
        }),
      )
      .handle("storeFile", ({ params, payload }) =>
        Effect.gen(function* () {
          yield* inChat(params.id);

          const bytes = Uint8Array.fromBase64(payload.data);

          const stored = yield* Effect.promise(() =>
            files.store(params.id, payload.filename, bytes),
          );

          return stored ?? (yield* Effect.fail(refused));
        }),
      )
      .handle("confirmFile", ({ params, payload }) =>
        Effect.gen(function* () {
          yield* inChat(params.id);

          const stored = yield* Effect.promise(() =>
            files.confirm(params.id, payload.filename, payload.url),
          );

          return stored ?? (yield* Effect.fail(refused));
        }),
      );
  }),
);

const ChatSpacesHandlers = HttpApiBuilder.group(CrmApi, "chatSpaces", (handlers) =>
  Effect.gen(function* () {
    const chats = yield* Chats;

    return handlers
      .handle("create", ({ payload }) =>
        Effect.flatMap(chatActor, (who) => chats.createSpace(who, payload)),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(chatActor, (who) => chats.updateSpace(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(chatActor, (who) => chats.removeSpace(who, params.id)),
      )
      .handle("join", ({ params }) =>
        Effect.flatMap(chatActor, (who) => chats.joinSpace(who, params.id)),
      )
      .handle("leave", ({ params }) =>
        Effect.flatMap(chatActor, (who) => chats.leaveSpace(who, params.id)),
      );
  }),
);

const SidebarHandlers = HttpApiBuilder.group(CrmApi, "sidebar", (handlers) =>
  Effect.gen(function* () {
    const chats = yield* Chats;

    return handlers.handle("save", ({ payload }) =>
      Effect.flatMap(chatActor, (who) => chats.saveSidebar(who, payload)),
    );
  }),
);

const WorkspaceSettingsHandlers = HttpApiBuilder.group(CrmApi, "workspaceSettings", (handlers) =>
  Effect.gen(function* () {
    const money = yield* Money;
    const companies = yield* Companies;

    return handlers
      .handle("saveProfile", ({ payload }) =>
        Effect.flatMap(actor, (who) => companies.saveProfile(who, payload)),
      )
      .handle("get", () => Effect.flatMap(actor, money.settings))
      .handle("save", ({ payload }) =>
        Effect.flatMap(actor, (who) => money.saveSettings(who, payload)),
      );
  }),
);

const UsageHandlers = HttpApiBuilder.group(CrmApi, "usage", (handlers) =>
  Effect.gen(function* () {
    const usage = yield* Usage;

    return handlers
      .handle("summary", ({ query }) =>
        Effect.flatMap(actor, (who) => usage.summary(who, query.month)),
      )
      .handle("record", ({ params }) =>
        Effect.flatMap(actor, (who) => usage.record(who, params.id)),
      );
  }),
);

const ExchangeRatesHandlers = HttpApiBuilder.group(CrmApi, "exchangeRates", (handlers) =>
  Effect.gen(function* () {
    const money = yield* Money;

    return handlers
      .handle("setManual", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => money.setManualRate(who, params.currency, payload.rate)),
      )
      .handle("clearManual", ({ params }) =>
        Effect.flatMap(actor, (who) => money.clearManualRate(who, params.currency)),
      );
  }),
);

const SavedViewsHandlers = HttpApiBuilder.group(CrmApi, "savedViews", (handlers) =>
  Effect.gen(function* () {
    const views = yield* SavedViews;

    return handlers
      .handle("create", ({ payload }) => Effect.flatMap(actor, (who) => views.create(who, payload)))
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => views.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => views.remove(who, params.id)),
      );
  }),
);

const ConnectionsHandlers = HttpApiBuilder.group(CrmApi, "connections", (handlers) =>
  Effect.gen(function* () {
    const connections = yield* Connections;

    return handlers
      .handle("list", () => Effect.flatMap(actor, connections.list))
      .handle("logos", () => Effect.flatMap(actor, connections.logos))
      .handle("catalog", () => Effect.flatMap(actor, connections.catalog))
      .handle("addCustom", ({ payload }) =>
        Effect.flatMap(actor, (who) => connections.addCustom(who, payload)),
      )
      .handle("removeCustom", ({ params }) =>
        Effect.flatMap(actor, (who) => connections.removeCustom(who, params.id)),
      )
      .handle("authorize", ({ params, payload }) =>
        Effect.flatMap(actor, (who) =>
          connections.authorize(who, params.integration, payload.access),
        ),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => connections.update(who, params.integration, payload.access)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => connections.remove(who, params.integration)),
      );
  }),
);

const SkillsHandlers = HttpApiBuilder.group(CrmApi, "skills", (handlers) =>
  Effect.gen(function* () {
    const skills = yield* Skills;

    return handlers
      .handle("list", () => Effect.flatMap(actor, skills.list))
      .handle("create", ({ payload }) =>
        Effect.flatMap(actor, (who) => skills.create(who, payload)),
      )
      .handle("discover", ({ query }) =>
        Effect.flatMap(actor, (who) => skills.discover(who, query.q)),
      )
      .handle("install", ({ payload }) =>
        Effect.flatMap(actor, (who) => skills.install(who, payload.sourceId)),
      )
      .handle("get", ({ params }) => Effect.flatMap(actor, (who) => skills.get(who, params.id)))
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => skills.setEnabled(who, params.id, payload.enabled)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => skills.remove(who, params.id)),
      );
  }),
);

const MemoryHandlers = HttpApiBuilder.group(CrmApi, "memory", (handlers) =>
  Effect.gen(function* () {
    const memory = yield* Memory;

    return handlers
      .handle("workspace", () => Effect.flatMap(actor, (who) => memory.knowledge(who, {})))
      .handle("company", ({ params }) =>
        Effect.flatMap(actor, (who) => memory.knowledge(who, { companyId: params.id })),
      )
      .handle("contact", ({ params }) =>
        Effect.flatMap(actor, (who) => memory.knowledge(who, { contactId: params.id })),
      )
      .handle("deal", ({ params }) =>
        Effect.flatMap(actor, (who) => memory.knowledge(who, { dealId: params.id })),
      )
      .handle("source", ({ params, query }) =>
        Effect.flatMap(actor, (who) => memory.source(who, { ...query, id: params.id })),
      )
      .handle("deleteSource", ({ params, query }) =>
        Effect.flatMap(actor, (who) => memory.deleteSource(who, { ...query, id: params.id })),
      )
      .handle("search", ({ query }) => Effect.flatMap(actor, (who) => memory.search(who, query)))
      .handle("addNote", ({ payload }) =>
        Effect.flatMap(actor, (who) => memory.addNote(who, payload)),
      )
      .handle("research", ({ payload }) =>
        Effect.flatMap(actor, (who) => memory.research(who, payload)),
      )
      .handle("forget", ({ payload }) =>
        Effect.flatMap(actor, (who) => memory.forget(who, payload)),
      )
      .handle("refresh", () => Effect.flatMap(actor, memory.refresh));
  }),
);

/** A member applies or dismisses a fact the agent proposed (ADR 0024). */
const IntelHandlers = HttpApiBuilder.group(
  CrmApi,
  "intel",
  Effect.fn(function* (handlers) {
    const intel = yield* Intel;

    return handlers.handle("decideFact", ({ params, payload }) =>
      Effect.flatMap(actor, (who) => intel.decideFact(who, params.id, payload.status)),
    );
  }),
);

const ApiRoutes = HttpApiBuilder.layer(CrmApi).pipe(
  Layer.provide([
    UsageHandlers,
    IntelHandlers,
    SystemHandlers,
    AccountHandlers,
    MailHandlers,
    CompaniesHandlers,
    ContactsHandlers,
    DealsHandlers,
    ActivitiesHandlers,
    FieldsHandlers,
    ConnectionsHandlers,
    SkillsHandlers,
    MemoryHandlers,
    ChatsHandlers,
    ChatSpacesHandlers,
    SidebarHandlers,
    WorkspaceSettingsHandlers,
    ExchangeRatesHandlers,
    SavedViewsHandlers,
    TrackingHandlers,
    WorkflowsHandlers,
  ]),
  Layer.provide(AuthenticationLive),
);

/** Client IP for better-auth and the desktop start limiter (see client-ip.ts). */
const ipOf = (request: HttpServerRequest.HttpServerRequest) =>
  clientIp(
    Option.getOrUndefined(request.remoteAddress),
    request.headers["x-forwarded-for"] ?? null,
  );

const badRequest = HttpServerResponse.text("Invalid desktop sign-in request", { status: 400 });

/**
 * better-auth owns `/api/auth/*` (sign-in, sign-out, session, OAuth callbacks). The two
 * `/api/desktop/*` routes run Google sign-in in the system browser for the Electron app.
 */
const AuthRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;

    yield* router.add("*", "/api/auth/*", (request) =>
      HttpEffect.fromWebHandler((web) => auth.handler(withClientIp(web, ipOf(request)))),
    );

    yield* router.add("GET", "/api/desktop/google", (request) =>
      Option.match(startFromUrl(new URL(request.url, "http://api")), {
        onNone: () => Effect.succeed(badRequest),
        onSome: (start) =>
          auth.desktopStart(start, ipOf(request)).pipe(Effect.map(HttpServerResponse.fromWeb)),
      }),
    );

    yield* router.add("GET", "/api/desktop/callback", (request) =>
      Option.match(callbackFromUrl(new URL(request.url, "http://api")), {
        onNone: () => Effect.succeed(badRequest),
        onSome: ({ callback, oauthError }) =>
          auth
            .desktopFinish(new Headers(request.headers), callback, oauthError)
            .pipe(Effect.map(HttpServerResponse.fromWeb)),
      }),
    );
  }),
);

const noStore = { "cache-control": "no-store", vary: "Cookie" };

const encodeError = Schema.encodeSync(Schema.Union([Unauthorized, NoActiveWorkspace]));

/** The same error bodies the HttpApi endpoints send, never cached. */
const syncError = (error: Unauthorized | NoActiveWorkspace) =>
  HttpServerResponse.jsonUnsafe(encodeError(error), {
    status: error instanceof Unauthorized ? 401 : 403,
    headers: noStore,
  });

/**
 * Synced tables: each proxy path and the shape it serves for a verified workspace and user.
 * A table needs a migration-free setup only: Electric sets REPLICA IDENTITY FULL itself. A shape
 * about one record reads its id from the query (`?run=`) and returns null when it is malformed.
 */
const synced: ReadonlyArray<
  readonly [
    HttpRouter.PathInput,
    (workspaceId: string, userId: string, query: URLSearchParams) => SyncSpec | null,
  ]
> = [
  [
    WORKSPACE_DIRECTORY_SYNC_PATH,
    (_workspace, user) => ({
      table: "workspace",
      where: 'id IN (SELECT "organizationId" FROM member WHERE "userId" = $1)',
      params: [user],
      columns: ["id", "name", "website", "logo"],
    }),
  ],
  [
    DIRECTORY_MEMBERS_SYNC_PATH,
    (workspace) => ({
      table: "member",
      where: '"organizationId" = $1',
      params: [workspace],
      columns: ["id", '"userId"', "role"],
    }),
  ],
  [
    DIRECTORY_USERS_SYNC_PATH,
    (workspace) => ({
      table: "user",
      where: 'id IN (SELECT "userId" FROM member WHERE "organizationId" = $1)',
      params: [workspace],
      columns: ["id", "name", "image"],
    }),
  ],
  [
    MAILBOX_STATUS_SYNC_PATH,
    (_workspace, user) => ({
      table: "mailbox",
      where: "user_id = $1",
      params: [user],
      columns: ["id", "status", "updated_at", "granted_scopes"],
    }),
  ],
  [
    DRAFT_STATUS_SYNC_PATH,
    (workspace, user) => ({
      table: "outbound_email",
      where: "workspace_id = $1 AND created_by_id = $2",
      params: [workspace, user],
      columns: ["id", "status", "updated_at"],
    }),
  ],
  [
    COMPANY_VISITS_SYNC_PATH,
    (workspace, _user, query) => recordVisitsSync(workspace, "company", query),
  ],
  [
    CONTACT_VISITS_SYNC_PATH,
    (workspace, _user, query) => recordVisitsSync(workspace, "contact", query),
  ],
  [COMPANIES_SYNC_PATH, (workspaceId) => companiesSync(workspaceId)],
  [CONTACTS_SYNC_PATH, (workspaceId) => contactsSync(workspaceId)],
  [DEALS_SYNC_PATH, (workspaceId) => dealsSync(workspaceId)],
  [DEAL_CONTACTS_SYNC_PATH, (workspaceId) => dealContactsSync(workspaceId)],
  [ACTIVITIES_SYNC_PATH, (workspaceId) => activitiesSync(workspaceId)],
  [FIELD_DEFINITIONS_SYNC_PATH, (workspaceId) => fieldDefinitionsSync(workspaceId)],
  [FIELD_OPTIONS_SYNC_PATH, (workspaceId) => fieldOptionsSync(workspaceId)],
  [FIELD_VALUES_SYNC_PATH, (workspaceId) => fieldValuesSync(workspaceId)],
  [CONNECTIONS_SYNC_PATH, (workspaceId, userId) => connectionsSync(workspaceId, userId)],
  [CUSTOM_CONNECTORS_SYNC_PATH, (workspaceId) => customConnectorsSync(workspaceId)],
  [SKILLS_SYNC_PATH, (workspaceId) => skillsSync(workspaceId)],
  [MEMORY_SOURCES_SYNC_PATH, (workspaceId) => memorySourcesSync(workspaceId)],
  [MEMORY_FACTS_SYNC_PATH, (workspaceId) => memoryFactsSync(workspaceId)],
  [CHATS_SYNC_PATH, (workspaceId, userId) => chatsSync(workspaceId, userId)],
  [CHAT_SPACES_SYNC_PATH, (workspaceId) => chatSpacesSync(workspaceId)],
  [CHAT_SPACE_MEMBERS_SYNC_PATH, (workspaceId) => chatSpaceMembersSync(workspaceId)],
  [SIDEBAR_SYNC_PATH, (workspaceId, userId) => sidebarSync(workspaceId, userId)],
  [WORKSPACE_SETTINGS_SYNC_PATH, (workspaceId) => workspaceSettingsSync(workspaceId)],
  [EXCHANGE_RATES_SYNC_PATH, (workspaceId) => exchangeRatesSync(workspaceId)],
  [SAVED_VIEWS_SYNC_PATH, (workspaceId, userId) => savedViewsSync(workspaceId, userId)],
  [CONTACT_FACTS_SYNC_PATH, (workspaceId) => contactFactsSync(workspaceId)],
  [CONTACT_BRIEFS_SYNC_PATH, (workspaceId) => contactBriefsSync(workspaceId)],
  [USAGE_SYNC_PATH, (workspaceId) => usageSync(workspaceId)],
  [USAGE_COSTS_SYNC_PATH, (workspaceId, userId) => usageCostsSync(workspaceId, userId)],
  [WORKFLOWS_SYNC_PATH, (workspaceId) => workflowsSync(workspaceId)],
  [WORKFLOW_TRIGGERS_SYNC_PATH, (workspaceId) => workflowTriggersSync(workspaceId)],
  [WORKFLOW_RUNS_SYNC_PATH, (workspaceId) => workflowRunsSync(workspaceId)],
  [WORKFLOW_STEP_RUNS_SYNC_PATH, (workspaceId) => workflowStepRunsSync(workspaceId)],
  [WORKFLOW_STEP_ITEMS_SYNC_PATH, (workspaceId) => workflowStepItemsSync(workspaceId)],
  [WORKFLOW_VERSIONS_SYNC_PATH, (workspaceId) => workflowVersionsSync(workspaceId)],
  [
    WORKFLOW_RUN_STEPS_SYNC_PATH,
    (workspaceId, _userId, query) => {
      const runId = runIdOf(query);

      return runId ? workflowRunStepsSync(workspaceId, runId) : null;
    },
  ],
  [
    WORKFLOW_RUN_ITEMS_SYNC_PATH,
    (workspaceId, _userId, query) => {
      const runId = runIdOf(query);

      return runId ? workflowRunItemsSync(workspaceId, runId) : null;
    },
  ],
];

/**
 * Electric shape proxy (raw routes: they stream Electric's body through). The session must be
 * signed in and `?workspace=` must be its active workspace with a membership; the table, row
 * filter, columns and secret are fixed here, and only Electric protocol params pass through.
 */
const SyncRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const companies = yield* Companies;
    const electric = yield* Electric;

    for (const [path, specFor] of synced) {
      yield* router.add("GET", path, (request) =>
        Effect.gen(function* () {
          const headers = new Headers(request.headers);

          const session = yield* auth.session(headers).pipe(
            Effect.tapError((error) => Effect.logError("session lookup failed", error)),
            Effect.option,
            Effect.map(Option.flatten),
          );

          if (Option.isNone(session))
            return syncError(new Unauthorized({ message: "Not signed in" }));

          const query = new URL(request.url, "http://api").searchParams;

          const workspace = yield* companies
            .workspaceFor(
              { userId: session.value.user.id, activeWorkspaceId: session.value.activeWorkspaceId },
              query.get("workspace"),
            )
            .pipe(Effect.result);

          if (Result.isFailure(workspace)) {
            return syncError(workspace.failure);
          }

          const spec = specFor(workspace.success, session.value.user.id, query);

          if (!spec)
            return HttpServerResponse.text("Send a valid record ID for this subscription.", {
              status: 400,
              headers: noStore,
            });

          return yield* electric.sync(spec, query, headers).pipe(
            Effect.map(HttpServerResponse.fromWeb),
            Effect.catchTag("ElectricError", (error) =>
              Effect.logError("electric unreachable", error).pipe(
                Effect.as(
                  HttpServerResponse.text("Sync service unavailable", {
                    status: 502,
                    headers: noStore,
                  }),
                ),
              ),
            ),
          );
        }).pipe(Effect.interruptible),
      );
    }
  }),
);

/** Shown in a signed-out browser after a sign-in started in the desktop app. */
function finishedPage(target: URL) {
  const connected = target.searchParams.get("connected");

  const message = connected
    ? "The app is connected. You can close this tab and go back to the CRM."
    : "The app could not be connected. Go back to the CRM and try again.";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CRM</title></head><body style="font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0"><p>${message}</p></body></html>`;
}

/**
 * Connections outside the JSON API: the OAuth redirect from each app, this app's Client ID
 * Metadata Document, and the MCP gateway the agent calls (better-auth MCP tokens only). The
 * gateway's RFC 9728 and RFC 8414 discovery documents are better-auth's, at the origin root.
 */
const ConnectionRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const connections = yield* Connections;
    const skills = yield* Skills;
    const crmTools = yield* CrmTools;

    const gateway = createGateway<McpPrincipal>({
      connections: connections.gatewayConnections,
      // The CRM's own records and memory, as `crm__<tool>` (ADR 0018).
      local: crmTools.forCaller,
      fetch: connections.oauth.fetch,
      onError: (error, integration) => {
        Effect.runFork(Effect.logWarning(`gateway: ${integration} failed`, error));
      },
    });

    yield* Effect.addFinalizer(() => Effect.promise(() => gateway.close()));

    const toAuth = (request: HttpServerRequest.HttpServerRequest) =>
      HttpEffect.fromWebHandler((web) => auth.handler(withClientIp(web, ipOf(request))));

    yield* router.add("GET", "/.well-known/oauth-protected-resource/*", toAuth);
    yield* router.add("GET", "/.well-known/oauth-authorization-server/*", toAuth);

    const mcp = auth.protectMcp((request, principal) => gateway.fetch(request, principal));

    yield* router.add("POST", "/api/mcp", () => HttpEffect.fromWebHandler(mcp));

    // The workspace's enabled skills, for the agent. Same better-auth MCP token as the gateway.
    const agentSkills = auth.protectMcp(async (_request, principal) =>
      Response.json(await skills.forAgent(principal), { headers: { "cache-control": "no-store" } }),
    );

    yield* router.add("GET", "/api/agent/skills", () => HttpEffect.fromWebHandler(agentSkills));

    // Who the agent works for: the member and their workspace's name and website.
    const agentContext = auth.protectMcp(async (_request, principal) => {
      const context = await crmTools.contextFor(principal);

      return context
        ? Response.json(context, { headers: { "cache-control": "no-store" } })
        : Response.json({ message: "Not a member of this workspace" }, { status: 403 });
    });

    yield* router.add("GET", "/api/agent/context", () => HttpEffect.fromWebHandler(agentContext));
    // Stateless gateway: no SSE stream to resume and no session to end.
    yield* router.add("GET", "/api/mcp", () =>
      Effect.succeed(HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } })),
    );
    yield* router.add("DELETE", "/api/mcp", () =>
      Effect.succeed(HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } })),
    );

    yield* router.add("GET", "/api/connections/client-metadata.json", () =>
      Effect.succeed(HttpServerResponse.jsonUnsafe(clientMetadata(connections.oauth))),
    );

    yield* router.add("GET", "/api/connections/callback", (request) =>
      Effect.gen(function* () {
        const url = new URL(request.url, "http://api");

        const session = yield* auth.session(new Headers(request.headers)).pipe(
          Effect.map(Option.getOrNull),
          Effect.orElseSucceed(() => null),
        );

        const target = yield* connections.callback(session?.user.id ?? null, {
          state: url.searchParams.get("state"),
          code: url.searchParams.get("code"),
          iss: url.searchParams.get("iss"),
          error: url.searchParams.get("error"),
        });

        // The system browser (desktop) isn't signed in to the web app; tell the user to go back.
        if (!session) return HttpServerResponse.html(finishedPage(target));

        return HttpServerResponse.redirect(target.href, { status: 302 });
      }),
    );
  }),
);

const Target = {
  companyId: Schema.optional(Schema.String),
  contactId: Schema.optional(Schema.String),
  dealId: Schema.optional(Schema.String),
};

/** Request bodies of the agent's memory endpoints. */
const AgentBodies = {
  recall: Schema.Struct({ query: Schema.String }),
  search: Schema.Struct({
    ...Target,
    scope: Schema.optional(Schema.Literal("personal")),
    query: Schema.String,
  }),
  remember: Schema.Struct({
    scope: Schema.optional(Schema.Literal("personal")),
    ...Target,
    text: Schema.String,
    kind: Schema.Literals(["agent_fact", "email"]),
    replaces: Schema.optional(Schema.String),
  }),
  forget: Schema.Struct({ ...Target, factId: Schema.String }),
};

const agentResponse = <T>(result: AgentResult<T>) =>
  result.ok
    ? result.value === null
      ? new Response(null, { status: 204, headers: { "cache-control": "no-store" } })
      : Response.json(result.value, { headers: { "cache-control": "no-store" } })
    : Response.json({ message: result.message }, { status: result.status });

/**
 * Memory for the eve agent (ADR 0014), with the same better-auth MCP token as the gateway. The
 * token names the workspace; the agent never sees the memory store's key.
 */
const AgentMemoryRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const memory = yield* Memory;

    /** A POST endpoint whose JSON body must match `schema`. */
    const post = <S extends Schema.Top & { readonly DecodingServices: never }>(
      path: `/api/agent/memory/${string}`,
      schema: S,
      handle: (
        caller: { userId: string; workspaceId: string },
        body: S["Type"],
      ) => Promise<AgentResult<unknown>>,
    ) => {
      const decode = Schema.decodeUnknownOption(schema);

      const handler = auth.protectMcp(async (request, principal) => {
        const body = Option.getOrNull(decode(await request.json().catch(() => null)));

        if (body === null) return Response.json({ message: "Invalid request" }, { status: 400 });

        return agentResponse(await handle(principal, body));
      });

      return router.add("POST", path, () => HttpEffect.fromWebHandler(handler));
    };

    yield* post("/api/agent/memory/recall", AgentBodies.recall, (caller, body) =>
      memory.agent.recall(caller, body.query),
    );
    yield* post("/api/agent/memory/search", AgentBodies.search, memory.agent.search);
    yield* post("/api/agent/memory/remember", AgentBodies.remember, memory.agent.remember);
    yield* post("/api/agent/memory/forget", AgentBodies.forget, memory.agent.forget);

    const companies = auth.protectMcp(async (_request, principal) =>
      agentResponse(await memory.agent.companies(principal)),
    );

    yield* router.add("GET", "/api/agent/memory/companies", () =>
      HttpEffect.fromWebHandler(companies),
    );
  }),
);

const AGENT_PATH = /^\/api\/chats\/([^/]+)\/agent(\/.*)$/;

/** `POST …/relay/ticket` or `…/view/ticket` on a chat's browser: the socket's path, less `/ticket`. */
const RELAY_TICKET_PATH = /^(\/eve\/v1\/browser\/[^/]+\/(?:relay|view))\/ticket$/;

/** The desktop relay calls for every batch of browser traffic: log only its failures. */
const quietRelay = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const path = AGENT_PATH.exec(new URL(request.url, "http://api").pathname)?.[2] ?? "";

    return response.status < 400 && isRelayPath(path)
      ? yield* HttpMiddleware.withLoggerDisabled(Effect.succeed(response))
      : response;
  });

const ProxyFailure = Schema.Union([
  Unauthorized,
  NotFound,
  NoActiveWorkspace,
  Forbidden,
  Invalid,
  AgentUnavailable,
]);

const encodeProxyFailure = Schema.encodeSync(ProxyFailure);

/** The same error bodies and statuses the HttpApi endpoints send, never cached. */
function proxyFailure(error: typeof ProxyFailure.Type) {
  const status =
    error instanceof Unauthorized
      ? 401
      : error instanceof NotFound
        ? 404
        : error instanceof Invalid
          ? 400
          : error instanceof AgentUnavailable
            ? 502
            : 403;

  return Response.json(encodeProxyFailure(error), { status, headers: noStore });
}

/**
 * The agent proxy (ADR 0018), a raw route because eve's NDJSON stream passes straight through.
 * The browser's `useEveAgent` uses `/api/chats/<id>/agent` as its base URL; the Chats service
 * checks the chat and forwards only that chat's own session routes.
 */
const AgentProxyRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const chats = yield* Chats;

    const handler = async (web: Request) => {
      const match = AGENT_PATH.exec(new URL(web.url).pathname);

      const session = await Effect.runPromise(
        auth.session(web.headers).pipe(Effect.orElseSucceed(() => Option.none())),
      );

      if (Option.isNone(session))
        return proxyFailure(new Unauthorized({ message: "Not signed in" }));

      if (!match?.[1] || !match[2])
        return proxyFailure(new NotFound({ message: "Chat not found" }));

      const { user, activeWorkspaceId } = session.value;

      const caller: ChatActor = {
        id: user.id,
        name: user.name,
        email: user.email,
        activeWorkspaceId,
      };

      // The desktop relay's WebSocket ticket (ADR 0045), checked like a relay request.
      const ticket = RELAY_TICKET_PATH.exec(match[2]);

      if (ticket?.[1] && web.method === "POST") {
        const issued = await Effect.runPromise(
          Effect.result(chats.relayTicket(caller, decodeURIComponent(match[1]), `${ticket[1]}/ws`)),
        );

        return Result.isSuccess(issued)
          ? Response.json(issued.success, { headers: noStore })
          : proxyFailure(issued.failure);
      }

      const result = await Effect.runPromise(
        Effect.result(chats.forward(caller, decodeURIComponent(match[1]), match[2], web)),
      );

      return Result.isSuccess(result) ? result.success : proxyFailure(result.failure);
    };

    // The desktop relay's WebSocket: the ticket names the caller, then frames pass straight
    // through to the agent's socket, as the caller (ADR 0045).
    const relaySocket = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, "http://api");
      const match = AGENT_PATH.exec(url.pathname);

      if (!match?.[1] || !match[2] || !isRelaySocketPath(match[2]))
        return HttpServerResponse.empty({ status: 404 });

      const caller = yield* chats.redeemRelayTicket(
        url.searchParams.get("ticket") ?? "",
        decodeURIComponent(match[1]),
        match[2],
      );

      if (Option.isNone(caller)) return HttpServerResponse.empty({ status: 401 });

      const upstream = yield* Effect.result(chats.relaySocket(caller.value, match[2]));

      if (Result.isFailure(upstream)) return HttpServerResponse.empty({ status: 502 });

      const socket = yield* request.upgrade;
      yield* pipeRelaySocket(socket, upstream.success);

      return HttpServerResponse.empty();
    }).pipe(
      Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 400 }))),
      HttpMiddleware.withLoggerDisabled,
    );

    yield* router.add("GET", "/api/chats/:id/agent/eve/v1/browser/:session/relay/ws", relaySocket);
    yield* router.add("GET", "/api/chats/:id/agent/eve/v1/browser/:session/view/ws", relaySocket);

    yield* router.add("*", "/api/chats/:id/agent/*", () =>
      HttpEffect.fromWebHandler(handler).pipe(Effect.flatMap(quietRelay)),
    );

    // The agent names a chat after its first turn (a small model, in the agent; ADR 0018). Same
    // tokens as the gateway: the agent's own, signed for the chat's caller and workspace.
    const decodeTitle = Schema.decodeUnknownOption(
      Schema.Struct({ sessionId: Schema.String, title: Schema.String }),
    );

    const title = auth.protectMcp(async (request, principal) => {
      const body = Option.getOrNull(decodeTitle(await request.json().catch(() => null)));

      if (body === null) return Response.json({ message: "Invalid request" }, { status: 400 });

      const result = await Effect.runPromise(
        Effect.result(chats.titleFromAgent(principal, body.sessionId, body.title)),
      );

      return Result.isSuccess(result)
        ? new Response(null, { status: 204, headers: noStore })
        : proxyFailure(result.failure);
    });

    yield* router.add("POST", "/api/agent/chats/title", () => HttpEffect.fromWebHandler(title));
  }),
);

/**
 * Every HTTP route, still requiring `Auth`, `Companies`, `Records`, `Electric` and `Connections`. `main.ts`
 * provides the real services; tests provide fakes.
 */
/**
 * The month's usage as CSV (ADR 0027), for billing: a raw route so it downloads as a file. Signed
 * in, in the active workspace; admins also get what each call cost.
 */
const UsageExportRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const usage = yield* Usage;

    yield* router.add("GET", USAGE_EXPORT_PATH, (request) =>
      Effect.gen(function* () {
        const session = yield* auth
          .session(new Headers(request.headers))
          .pipe(Effect.option, Effect.map(Option.flatten));

        if (Option.isNone(session)) {
          return HttpServerResponse.text("Not signed in", { status: 401 });
        }

        const month = new URL(request.url, "http://api").searchParams.get("month") ?? undefined;

        const csv = yield* usage
          .exportCsv(
            { userId: session.value.user.id, activeWorkspaceId: session.value.activeWorkspaceId },
            month,
          )
          .pipe(Effect.result);

        if (Result.isFailure(csv)) {
          return HttpServerResponse.text(csv.failure.message, { status: 400 });
        }

        return HttpServerResponse.text(csv.success, {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="usage-${month ?? "this-month"}.csv"`,
            "cache-control": "no-store",
          },
        });
      }),
    );
  }),
);

export const Routes = Layer.mergeAll(
  ApiRoutes,
  UsageExportRoutes,
  TrackingRoutes,
  AuthRoutes,
  SyncRoutes,
  ConnectionRoutes,
  AgentMemoryRoutes,
  AgentProxyRoutes,
  WorkflowAgentRoutes,
  WorkflowRoutes,
);
