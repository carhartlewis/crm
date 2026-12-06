/** The gateway's Promise calls on one connection, as Effects (ADR 0062, spec 9.1.4). */
import {
  callConnectionTool,
  type GatewayConnection,
  listConnectionTools,
  upstreamFailure,
} from "@comp/integrations/gateway";
import { isJsonObject, type JsonValue } from "@comp/workflows/json";
import { Effect } from "effect";
import type { ConnectionsService } from "../connections/connections.ts";

type FetchFn = ConnectionsService["oauth"]["fetch"];

/** One gateway call; its rejection stays the gateway's own error. */
const gatewayCall = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error });

/** A connection's tools; fails with the gateway's error when the upstream fails. */
export const connectionTools = (connection: GatewayConnection, fetchFn: FetchFn) =>
  gatewayCall(() => listConnectionTools(connection, fetchFn));

const textOf = (result: Awaited<ReturnType<typeof callConnectionTool>>) =>
  result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

/** One tool call on a connection; a failed upstream is an `isError` answer, never a failure. */
export const callConnection = (
  connection: GatewayConnection,
  fetchFn: FetchFn,
  tool: string,
  input: JsonValue,
) =>
  gatewayCall(() =>
    callConnectionTool(connection, tool, isJsonObject(input) ? input : {}, fetchFn),
  ).pipe(
    Effect.map((result) => ({ isError: result.isError === true, text: textOf(result) })),
    Effect.catch((error) =>
      Effect.succeed({ isError: true, text: textOf(upstreamFailure(connection, error)) }),
    ),
  );
