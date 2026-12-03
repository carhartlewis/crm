import { DEFAULT_PERMISSION_MODE, isPermissionMode, type PermissionMode } from "@comp/core/chat";
import { CHAT_RECORD_KINDS, type ChatRecordKind, isRecordOfKind } from "@comp/core/records";
import { Option, Schema } from "effect";
import type { SessionAuthContext } from "eve/context";

/** Who a Comp AI call acts for: the chat's caller and, for chats from Comp AI, its workspace. */
export interface CompCaller {
  readonly userId: string;
  readonly workspaceId: string | null;
  /** The chat's permission mode; Manual when the caller didn't come through a chat. */
  readonly permissionMode: PermissionMode;
  /** The record the chat is about, from a record sheet's Agent tab (ADR 0024). */
  readonly record: { readonly kind: ChatRecordKind; readonly id: string } | null;
  /**
   * What runs the turn, for usage (ADR 0027): `workflow` for an agent step's session, which the
   * workflow engine started (spec 4.3), `sheet` for a chat about one record, otherwise `chat`.
   */
  readonly origin: "chat" | "sheet" | "workflow";
  /** The agent step a workflow session runs; null for chats. */
  readonly workflowStep: WorkflowStep | null;
}

/** The agent step a workflow session runs: its run, step and `each` item. */
export interface WorkflowStep {
  readonly runId: string;
  readonly nodeKey: string;
  readonly itemIndex: number | null;
}

const StepAttributes = Schema.Struct({
  workflowRun: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/)),
  workflowNode: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,59}$/)),
  workflowItem: Schema.optional(Schema.String.check(Schema.isPattern(/^\d{1,6}$/))),
});

const decodeStep = Schema.decodeUnknownOption(StepAttributes);

/** The workflow step a caller's attributes name, when every part is valid. */
function stepOf(attributes: SessionAuthContext["attributes"]): WorkflowStep | null {
  return Option.match(decodeStep(attributes), {
    onNone: () => null,
    onSome: ({ workflowRun, workflowNode, workflowItem }) => ({
      runId: workflowRun,
      nodeKey: workflowNode,
      itemIndex: workflowItem === undefined ? null : Number(workflowItem),
    }),
  });
}

const RecordAttributes = Schema.Struct({
  recordKind: Schema.Literals(CHAT_RECORD_KINDS),
  recordId: Schema.String,
});

const decodeRecord = Schema.decodeUnknownOption(RecordAttributes);

/** The record named by a caller's attributes, when both parts are valid. */
function recordOf(attributes: SessionAuthContext["attributes"]): CompCaller["record"] {
  return Option.match(decodeRecord(attributes), {
    onNone: () => null,
    onSome: ({ recordKind, recordId }) =>
      isRecordOfKind(recordKind, recordId) ? { kind: recordKind, id: recordId } : null,
  });
}

/** The Comp AI user behind a turn; null for service, local-dev and anonymous callers. */
export function compCaller(auth: SessionAuthContext | null | undefined): CompCaller | null {
  if (auth?.principalType !== "user") return null;

  const workspace = auth.attributes["workspaceId"];
  const mode = auth.attributes["permissionMode"];
  const record = recordOf(auth.attributes);
  const workflow = auth.attributes["origin"] === "workflow";

  return {
    userId: auth.principalId,
    workspaceId: String(workspace) === workspace && workspace !== "" ? workspace : null,
    permissionMode:
      String(mode) === mode && isPermissionMode(mode) ? mode : DEFAULT_PERMISSION_MODE,
    record,
    origin: workflow ? "workflow" : record ? "sheet" : "chat",
    workflowStep: workflow ? stepOf(auth.attributes) : null,
  };
}
