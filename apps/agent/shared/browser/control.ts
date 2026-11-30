import { browserRegistration, queueBrowserCommand, readBrowserView } from "./broker.ts";

/**
 * Whether a message hands the browser back to the agent: the person who owns it took control and
 * has now asked for something. Sending a message is the hand-back; "Return to agent" stays for
 * handing back without one.
 */
export function handsBackControl(
  view: { owner: "user" | "agent" } | null,
  registration: { userId: string; workspaceId: string } | null,
  caller: { userId: string; workspaceId: string | null } | null,
  sentSomething: boolean,
) {
  return Boolean(
    sentSomething &&
      view?.owner === "user" &&
      registration &&
      caller &&
      registration.userId === caller.userId &&
      registration.workspaceId === caller.workspaceId,
  );
}

/**
 * Gives the agent back control of the session's browser when the owner's message asks it to act.
 * The command is queued ahead of anything the turn sends, and the worker runs commands in order,
 * so the agent's next browser call already has control.
 */
export async function returnControlOnMessage(
  session: string,
  caller: { userId: string; workspaceId: string | null } | null,
  sentSomething: boolean,
) {
  if (!sentSomething || !caller) return false;

  const [view, registration] = await Promise.all([
    readBrowserView(session).catch(() => null),
    browserRegistration(session),
  ]);

  if (!handsBackControl(view, registration, caller, sentSomething)) return false;
  await queueBrowserCommand(session, { source: "user", args: [], owner: "agent" });

  return true;
}
