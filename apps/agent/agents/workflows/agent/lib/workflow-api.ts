import { ManualConfig, TriggerSpec, WorkflowEdge, WorkflowNode } from "@comp/workflows/definition";
import type { JsonObject } from "@comp/workflows/json";
import { Option, Result, Schema } from "effect";

/**
 * The client for the API's agent routes of one workflow (`/api/agent/workflows/:id/*`, the
 * agent-facing contract of spec 6). Each call sends a fresh `comp1.` token for the chat's member
 * and workspace; the API checks the signature, the membership and the member's rights on the
 * workflow every time. The workflow ID comes from the chat's caller, never from the model.
 *
 * A refusal the model must read (forbidden, not found, invalid, conflict, or a step the API
 * answers with `ok: false`) comes back as a value. Only a failure to reach the API, or an answer
 * that does not match the contract, throws.
 */

/** The subset of `fetch` the client uses, so tests pass their own. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export const REFUSAL_CODES = ["forbidden", "locked", "not_found", "invalid", "conflict"] as const;

export type RefusalCode = (typeof REFUSAL_CODES)[number];

export const ProblemSchema = Schema.Struct({ path: Schema.String, message: Schema.String });

export type Problem = typeof ProblemSchema.Type;

/** A refusal from the API, for the model to read and act on. */
export interface Refusal {
  readonly ok: false;
  readonly code: RefusalCode;
  readonly message: string;
  readonly problems?: readonly Problem[] | undefined;
}

export type ApiResult<T> = { readonly ok: true; readonly value: T } | Refusal;

/** The API could not be reached or did not answer as the contract says. */
export class WorkflowApiError extends Error {
  override readonly name = "WorkflowApiError";
}

const { code: _code, ...nodeFields } = WorkflowNode.fields;

/** A draft step as the API shows it: no code, only whether it has some. */
export const StepViewSchema = Schema.Struct({ ...nodeFields, hasCode: Schema.Boolean });

export type StepView = typeof StepViewSchema.Type;

export const DefinitionViewSchema = Schema.Struct({
  nodes: Schema.Array(StepViewSchema),
  edges: Schema.Array(WorkflowEdge),
  triggers: Schema.Array(TriggerSpec),
  manual: Schema.NullOr(ManualConfig),
});

export const WorkflowViewSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  status: Schema.String,
  system: Schema.Boolean,
  presetKey: Schema.NullOr(Schema.String),
  canEdit: Schema.Boolean,
  activeRevision: Schema.NullOr(Schema.Number),
  draftDiffers: Schema.Boolean,
  definition: DefinitionViewSchema,
  problems: Schema.Array(ProblemSchema),
});

export type WorkflowView = typeof WorkflowViewSchema.Type;

const StepCodeSchema = Schema.Struct({
  key: Schema.String,
  code: Schema.NullOr(Schema.String),
  node: Schema.Unknown,
});

export type StepCode = typeof StepCodeSchema.Type;

const DraftSavedSchema = Schema.Struct({
  ok: Schema.Literal(true),
  problems: Schema.Array(ProblemSchema),
  txid: Schema.Unknown,
});

const UndoneSchema = Schema.Struct({ ok: Schema.Boolean, txid: Schema.Unknown });

export const ToolInfoSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: Schema.Unknown,
  readOnly: Schema.Boolean,
  kind: Schema.Literals(["comp", "app"]),
  connectionId: Schema.optionalKey(Schema.String),
  app: Schema.optionalKey(Schema.String),
});

export type ToolInfo = typeof ToolInfoSchema.Type;

const ToolsSchema = Schema.Struct({ tools: Schema.Array(ToolInfoSchema) });

/** `try-tool` answers 200 either way: a refusal such as `approval_required` is `ok: false`. */
const TriedSchema = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), output: Schema.Unknown }),
  Schema.Struct({ ok: Schema.Literal(false), code: Schema.String, message: Schema.String }),
]);

export type Tried = typeof TriedSchema.Type;

const SdkTypesSchema = Schema.Struct({ dts: Schema.String });

const StartedSchema = Schema.Struct({ runId: Schema.String });

export const RunStepViewSchema = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  status: Schema.String,
  error: Schema.NullOr(Schema.String),
  log: Schema.NullOr(Schema.String),
  output: Schema.Unknown,
  wouldDo: Schema.Unknown,
  items: Schema.optionalKey(
    Schema.Struct({ succeeded: Schema.Number, failed: Schema.Number, total: Schema.Number }),
  ),
});

export const RunViewSchema = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  triggerType: Schema.String,
  error: Schema.NullOr(Schema.String),
  skippedReason: Schema.NullOr(Schema.String),
  steps: Schema.Array(RunStepViewSchema),
});

export type RunView = typeof RunViewSchema.Type;

const PublishedSchema = Schema.Struct({ revision: Schema.Number });

const StatusSchema = Schema.Struct({ status: Schema.String });

const RefusalBodySchema = Schema.Struct({
  message: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.String),
  problems: Schema.optionalKey(Schema.Array(ProblemSchema)),
});

const decodeRefusalText = Schema.decodeUnknownOption(Schema.fromJsonString(RefusalBodySchema));

type NodeFields = typeof WorkflowNode.Encoded;

/** The fields an `update_step` may change: all but the key and the code. */
export type StepPatch = Partial<Omit<NodeFields, "key" | "code">>;

/** One edit of the draft (the contract's `DraftOp`). */
export type DraftOp =
  | { readonly op: "add_step"; readonly node: NodeFields; readonly after?: readonly string[] }
  | { readonly op: "update_step"; readonly key: string; readonly patch: StepPatch }
  | { readonly op: "edit_step_code"; readonly key: string; readonly code: string }
  | {
      readonly op: "replace_in_step_code";
      readonly key: string;
      readonly find: string;
      readonly replace: string;
    }
  | { readonly op: "remove_step"; readonly key: string }
  | { readonly op: "set_edges"; readonly edges: readonly (typeof WorkflowEdge.Encoded)[] }
  | { readonly op: "rename"; readonly name: string; readonly description?: string }
  | { readonly op: "set_triggers"; readonly triggers: readonly (typeof TriggerSpec.Encoded)[] }
  | { readonly op: "set_manual"; readonly manual: typeof ManualConfig.Encoded | null };

export interface RunQuery {
  /** A run of this workflow; without it, the latest run. */
  readonly runId?: string | undefined;
  /** With no `runId`: the latest preview run instead of the latest run of any kind. */
  readonly preview?: boolean | undefined;
  /** Hold the answer until the run finishes, up to this many seconds (0 to 120). */
  readonly waitSeconds?: number | undefined;
}

export interface TryToolBody {
  readonly tool: string;
  readonly connectionId?: string | undefined;
  readonly input: JsonObject;
}

export interface WorkflowApi {
  getWorkflow(): Promise<ApiResult<WorkflowView>>;
  readStep(key: string): Promise<ApiResult<StepCode>>;
  editDraft(ops: readonly DraftOp[]): Promise<ApiResult<{ problems: readonly Problem[] }>>;
  undoDraft(): Promise<ApiResult<{ ok: boolean }>>;
  listTools(): Promise<ApiResult<readonly ToolInfo[]>>;
  tryTool(body: TryToolBody): Promise<ApiResult<Tried>>;
  sdkTypes(): Promise<ApiResult<string>>;
  preview(input?: JsonObject): Promise<ApiResult<{ runId: string }>>;
  getRun(query: RunQuery): Promise<ApiResult<RunView>>;
  publish(note: string): Promise<ApiResult<{ revision: number }>>;
  pause(): Promise<ApiResult<{ status: string }>>;
  resume(): Promise<ApiResult<{ status: string }>>;
}

export interface WorkflowApiOptions {
  /** The Comp AI API origin, such as `http://localhost:3001`. */
  readonly baseUrl: string;
  readonly workflowId: string;
  /** A fresh `comp1.` token for the chat's member and workspace. */
  readonly token: () => Promise<string>;
  readonly fetch?: Fetch | undefined;
  /** How long a call may take before it fails; a waiting run read adds its wait. */
  readonly timeoutMs?: number | undefined;
  /** Cancels calls when the turn is cancelled. */
  readonly signal?: AbortSignal | undefined;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** The most a run read waits on the server (the contract allows 0 to 120 seconds). */
export const MAX_WAIT_SECONDS = 120;

/** The refusal each 4xx status means when the body names no code. */
const STATUS_CODES = new Map<number, RefusalCode>([
  [400, "invalid"],
  [403, "forbidden"],
  [404, "not_found"],
  [409, "conflict"],
  [422, "invalid"],
]);

const isRefusalCode = (code: string | undefined): code is RefusalCode =>
  REFUSAL_CODES.some((known) => known === code);

const FALLBACK_MESSAGES = {
  forbidden: "You may not do this to this workflow.",
  locked: "This part of a system check is locked.",
  not_found: "That is not part of this workflow.",
  invalid: "Comp AI refused this change.",
  conflict: "The workflow changed at the same time. Read it again and retry.",
} as const satisfies Record<RefusalCode, string>;

/** The refusal a 4xx answer carries: its own code and message, or the status's. */
function refusalOf(status: RefusalCode, text: string): Refusal {
  const sent = Option.getOrUndefined(decodeRefusalText(text));
  const code = isRefusalCode(sent?.code) ? sent.code : status;

  return {
    ok: false,
    code,
    message: sent?.message ?? FALLBACK_MESSAGES[code],
    problems: sent?.problems,
  };
}

/** The bodies the agent routes take. */
type PostBody =
  | {
      readonly ops?: readonly DraftOp[];
      readonly input?: JsonObject | undefined;
      readonly note?: string;
    }
  | TryToolBody;

const post = (body: PostBody) => JSON.stringify(body);

const mapResult = <A, B>(result: ApiResult<A>, f: (value: A) => B): ApiResult<B> =>
  result.ok ? { ok: true, value: f(result.value) } : result;

interface Call<A> {
  readonly operation: string;
  readonly schema: Schema.Decoder<A>;
  readonly method: "GET" | "POST";
  readonly path: string;
  /** The JSON body, already serialized; GET calls have none. */
  readonly body?: string;
  /** Extra time for a call the server holds, such as a run read that waits. */
  readonly extraWaitMs?: number;
}

export function createWorkflowApi(options: WorkflowApiOptions): WorkflowApi {
  const send = options.fetch ?? fetch;

  const base = new URL(
    `/api/agent/workflows/${encodeURIComponent(options.workflowId)}`,
    options.baseUrl,
  ).href;

  async function call<A>(spec: Call<A>): Promise<ApiResult<A>> {
    const token = await options.token();
    const limit = (options.timeoutMs ?? DEFAULT_TIMEOUT_MS) + (spec.extraWaitMs ?? 0);
    const timeout = AbortSignal.timeout(limit);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const headers = new Headers({ authorization: `Bearer ${token}`, accept: "application/json" });

    if (spec.body !== undefined) headers.set("content-type", "application/json");

    let response: Response;

    try {
      response = await send(`${base}${spec.path}`, {
        method: spec.method,
        headers,
        body: spec.body ?? null,
        signal,
      });
    } catch {
      throw new WorkflowApiError(
        timeout.aborted
          ? `Comp AI did not answer ${spec.operation} in time.`
          : `Comp AI could not be reached for ${spec.operation}.`,
      );
    }

    const text = await response.text().catch(() => "");
    const refused = STATUS_CODES.get(response.status);

    if (refused !== undefined) return refusalOf(refused, text);

    if (!response.ok) {
      throw new WorkflowApiError(`Comp AI failed ${spec.operation} (status ${response.status}).`);
    }

    const decoded = Schema.decodeUnknownResult(Schema.fromJsonString(spec.schema))(text);

    if (Result.isFailure(decoded)) {
      throw new WorkflowApiError(
        `Comp AI answered ${spec.operation} in a shape the agent cannot read.`,
      );
    }

    return { ok: true, value: decoded.success };
  }

  return {
    getWorkflow: () =>
      call({ operation: "get_workflow", schema: WorkflowViewSchema, method: "GET", path: "" }),

    readStep: (key) =>
      call({
        operation: "read_step",
        schema: StepCodeSchema,
        method: "GET",
        path: `/steps/${encodeURIComponent(key)}`,
      }),

    editDraft: async (ops) => {
      const saved = await call({
        operation: "edit_workflow",
        schema: DraftSavedSchema,
        method: "POST",
        path: "/draft",
        body: post({ ops }),
      });

      return mapResult(saved, ({ problems }) => ({ problems }));
    },

    undoDraft: async () => {
      const undone = await call({
        operation: "undo",
        schema: UndoneSchema,
        method: "POST",
        path: "/draft/undo",
        body: post({}),
      });

      return mapResult(undone, ({ ok }) => ({ ok }));
    },

    listTools: async () => {
      const answer = await call({
        operation: "list_tools",
        schema: ToolsSchema,
        method: "GET",
        path: "/tools",
      });

      return mapResult(answer, ({ tools }) => tools);
    },

    tryTool: (body) =>
      call({
        operation: "try_tool",
        schema: TriedSchema,
        method: "POST",
        path: "/try-tool",
        body: post(body),
      }),

    sdkTypes: async () => {
      const answer = await call({
        operation: "sdk_types",
        schema: SdkTypesSchema,
        method: "GET",
        path: "/sdk-types",
      });

      return mapResult(answer, ({ dts }) => dts);
    },

    preview: (input) =>
      call({
        operation: "preview_run",
        schema: StartedSchema,
        method: "POST",
        path: "/preview",
        body: post({ input }),
      }),

    getRun: (query) => {
      const wait = Math.min(Math.max(Math.trunc(query.waitSeconds ?? 0), 0), MAX_WAIT_SECONDS);
      const params = new URLSearchParams();

      if (query.runId === undefined && query.preview) params.set("preview", "1");

      if (wait > 0) params.set("waitSeconds", String(wait));

      const path =
        query.runId === undefined ? "/runs/latest" : `/runs/${encodeURIComponent(query.runId)}`;

      const search = params.size > 0 ? `?${params}` : "";

      return call({
        operation: "get_run",
        schema: RunViewSchema,
        method: "GET",
        path: `${path}${search}`,
        extraWaitMs: wait * 1000,
      });
    },

    publish: (note) =>
      call({
        operation: "publish_workflow",
        schema: PublishedSchema,
        method: "POST",
        path: "/publish",
        body: post({ note }),
      }),

    pause: () =>
      call({
        operation: "pause_workflow",
        schema: StatusSchema,
        method: "POST",
        path: "/pause",
        body: post({}),
      }),

    resume: () =>
      call({
        operation: "resume_workflow",
        schema: StatusSchema,
        method: "POST",
        path: "/resume",
        body: post({}),
      }),
  };
}
