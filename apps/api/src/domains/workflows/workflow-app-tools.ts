import { isJsonObject, type JsonObject, type JsonValue } from "@comp/workflows/json";
import type { Tool } from "@modelcontextprotocol/client";
import { Effect } from "effect";
import type { ConnectionsService } from "../connections/connections.ts";
import { callConnection, connectionTools } from "./workflow-app-tools-adapter.ts";
import type { AppTools, StepCaller } from "./workflow-step-tool.ts";
import type { AppTool, ToolCaller } from "./workflow-tools.ts";

/**
 * Workflow steps' apps (spec 9.1.4): a step's app grant names a workspace connection by its `cnx_`
 * id, and the step opens that one connection, not a connection of the member who published. The
 * editor lists the workspace connections with tools, keyed by connection id.
 */

type Source = Pick<ConnectionsService, "stepConnection" | "workspaceToolConnections" | "oauth">;

/** A tool's input schema as plain JSON (it arrived as JSON from the upstream). */
function jsonSchema(schema: Tool["inputSchema"]): JsonObject {
  const json: JsonValue = JSON.parse(JSON.stringify(schema));

  return isJsonObject(json) ? json : { type: "object" };
}

/** One granted connection's tool call; an unknown connection is an `isError` answer. */
const callIn = (
  connections: Source,
  workspaceId: string,
  connectionId: string,
  tool: string,
  input: JsonValue,
) =>
  connections.stepConnection(workspaceId, connectionId).pipe(
    Effect.flatMap((connection) =>
      connection
        ? callConnection(connection, connections.oauth.fetch, tool, input)
        : Effect.succeed({
            isError: true,
            text: `${connectionId} is not a workspace connection.`,
          }),
    ),
  );

/** The step-tool route's apps: one granted connection, by id. */
export function stepAppTools(connections: Source): AppTools {
  return {
    list: Effect.fn("StepAppTools.list")(function* (caller: StepCaller, connectionId: string) {
      const connection = yield* connections.stepConnection(caller.workspaceId, connectionId);

      if (!connection) return null;

      return yield* connectionTools(connection, connections.oauth.fetch).pipe(
        Effect.map((tools) =>
          tools.map((tool) => ({
            name: tool.name,
            readOnly: tool.annotations?.readOnlyHint === true,
          })),
        ),
        Effect.catch(() => Effect.succeed(null)),
      );
    }),
    call: (caller, connectionId, tool, input) =>
      callIn(connections, caller.workspaceId, connectionId, tool, input),
  };
}

/** The workflow editor's apps: every workspace connection's tools, keyed by connection id. */
export function editorAppTools(connections: Source) {
  return {
    list: Effect.fn("EditorAppTools.list")(function* (caller: ToolCaller) {
      const all = yield* connections.workspaceToolConnections(caller.workspaceId);

      const lists = yield* Effect.forEach(
        all,
        (connection) =>
          connectionTools(connection, connections.oauth.fetch).pipe(
            Effect.catch(() => Effect.succeed([])),
            Effect.map((tools) =>
              tools.map(
                (tool): AppTool => ({
                  connectionId: connection.id,
                  app: connection.key,
                  name: tool.name,
                  description: tool.description ?? "",
                  inputSchema: jsonSchema(tool.inputSchema),
                  readOnly: tool.annotations?.readOnlyHint === true,
                }),
              ),
            ),
          ),
        { concurrency: "unbounded" },
      );

      return lists.flat();
    }),
    call: (caller: ToolCaller, connectionId: string, tool: string, input: JsonObject) =>
      callIn(connections, caller.workspaceId, connectionId, tool, input),
  };
}
