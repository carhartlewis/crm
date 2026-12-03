import {
  callConnectionTool,
  type GatewayConnection,
  listConnectionTools,
  upstreamFailure,
} from "@comp/integrations/gateway";
import { isJsonObject, type JsonObject, type JsonValue } from "@comp/workflows/json";
import type { Tool } from "@modelcontextprotocol/client";
import type { ConnectionsService } from "./Connections.ts";
import type { AppTools, StepCaller } from "./workflow-step-tool.ts";
import type { AppTool, ToolCaller } from "./workflow-tools.ts";

/**
 * Workflow steps' apps (spec 9.1.4): a step's app grant names a workspace connection by its `cnx_`
 * id, and the step opens that one connection, not a connection of the member who published. The
 * editor lists the workspace connections with tools, keyed by connection id.
 */

type Source = Pick<ConnectionsService, "stepConnection" | "workspaceToolConnections" | "oauth">;

const textOf = (result: Awaited<ReturnType<typeof callConnectionTool>>) =>
  result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

async function call(
  connection: GatewayConnection,
  fetchFn: Source["oauth"]["fetch"],
  tool: string,
  input: JsonValue,
) {
  try {
    const result = await callConnectionTool(
      connection,
      tool,
      isJsonObject(input) ? input : {},
      fetchFn,
    );

    return { isError: result.isError === true, text: textOf(result) };
  } catch (error) {
    return { isError: true, text: textOf(upstreamFailure(connection, error)) };
  }
}

/** A tool's input schema as plain JSON (it arrived as JSON from the upstream). */
function jsonSchema(schema: Tool["inputSchema"]): JsonObject {
  const json: JsonValue = JSON.parse(JSON.stringify(schema));

  return isJsonObject(json) ? json : { type: "object" };
}

/** The step-tool route's apps: one granted connection, by id. */
export function stepAppTools(connections: Source): AppTools {
  return {
    list: async (caller: StepCaller, connectionId: string) => {
      const connection = await connections.stepConnection(caller.workspaceId, connectionId);

      if (!connection) return null;

      try {
        const tools = await listConnectionTools(connection, connections.oauth.fetch);

        return tools.map((tool) => ({
          name: tool.name,
          readOnly: tool.annotations?.readOnlyHint === true,
        }));
      } catch {
        return null;
      }
    },
    call: async (caller, connectionId, tool, input) => {
      const connection = await connections.stepConnection(caller.workspaceId, connectionId);

      if (!connection)
        return { isError: true, text: `${connectionId} is not a workspace connection.` };

      return call(connection, connections.oauth.fetch, tool, input);
    },
  };
}

/** The workflow editor's apps: every workspace connection's tools, keyed by connection id. */
export function editorAppTools(connections: Source) {
  return {
    list: async (caller: ToolCaller): Promise<AppTool[]> => {
      const all = await connections.workspaceToolConnections(caller.workspaceId);

      const lists = await Promise.all(
        all.map(async (connection) => {
          const tools = await listConnectionTools(connection, connections.oauth.fetch).catch(
            () => [],
          );

          return tools.map(
            (tool): AppTool => ({
              connectionId: connection.id,
              app: connection.key,
              name: tool.name,
              description: tool.description ?? "",
              inputSchema: jsonSchema(tool.inputSchema),
              readOnly: tool.annotations?.readOnlyHint === true,
            }),
          );
        }),
      );

      return lists.flat();
    },
    call: async (caller: ToolCaller, connectionId: string, tool: string, input: JsonObject) => {
      const connection = await connections.stepConnection(caller.workspaceId, connectionId);

      if (!connection)
        return { isError: true, text: `${connectionId} is not a workspace connection.` };

      return call(connection, connections.oauth.fetch, tool, input);
    },
  };
}
