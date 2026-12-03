import { parseArgs } from "node:util";
import { LISTENER_ID } from "@comp/core/events/listener";

/** What `hub:redrive` and `hub:reconcile` take (spec 8.7, 8.8). */
export interface HubCliOptions {
  readonly listener: string;
  readonly workspaceId: string | null;
  readonly since: Date | null;
}

/** Reads `--listener <id> [--workspace <id>] [--since <date>]`; a message when they are wrong. */
export function parseHubArgs(
  args: readonly string[],
  allowSince: boolean,
):
  | { readonly ok: true; readonly options: HubCliOptions }
  | { readonly ok: false; readonly error: string } {
  let values: { listener?: string; workspace?: string; since?: string };

  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        listener: { type: "string" },
        workspace: { type: "string" },
        since: { type: "string" },
      },
      strict: true,
    }));
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
  }

  if (!allowSince && values.since !== undefined)
    return { ok: false, error: "--since applies only to hub:redrive." };

  if (!values.listener || !LISTENER_ID.test(values.listener))
    return { ok: false, error: "--listener <id> is required: a kebab-case listener id." };

  const since = values.since ? new Date(values.since) : null;

  if (since && Number.isNaN(since.getTime()))
    return { ok: false, error: `--since ${values.since} is not a date.` };

  return {
    ok: true,
    options: { listener: values.listener, workspaceId: values.workspace ?? null, since },
  };
}
