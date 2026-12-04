import type { ChatRecordKind } from "@comp/core/records";
import { defineDynamic, defineInstructions } from "eve/instructions";
import { compCaller } from "../lib/comp-caller.ts";

const READ_TOOL: Record<ChatRecordKind, string> = {
  person: "connections__comp__list_people",
  policy: "connections__comp__get_policy",
  vendor: "connections__comp__get_vendor",
  risk: "connections__comp__get_risk",
  control: "connections__comp__get_control",
};

/** What the read already includes, so the agent doesn't list it again. */
const RELATED: Record<ChatRecordKind, string> = {
  person: "the person’s status and checks when you pass their id",
  policy: "its published text, its versions and the controls it proves",
  vendor: "its security reports and their validity",
  risk: "its scores, its treatment, its linked controls and its acceptances",
  control: "its evidence items, its live signals and the requirements it serves",
};

/** The next read that keeps a follow-up question on this record. */
const NEXT_READ: Record<ChatRecordKind, string> = {
  person: "the checks on their directory entry",
  policy: "`…get_control` for one of the controls it proves",
  vendor: "`…list_risks` for the risks that name it",
  risk: "`…get_control` for one of its linked controls",
  control: "`…list_tasks` for the tasks open on it",
};

/**
 * What the agent knows about a chat started from a record sheet's Agent tab (ADR 0024): which
 * record it is about. The person sees the chat on that record, so "they", "this company" and
 * "here" mean it, and a list for a question about it is filtered to it.
 */
export function recordInstructions(kind: ChatRecordKind, id: string) {
  return `## This chat is about one ${kind}

The person started this chat from the ${kind}'s own page in Comp AI: ${kind} id \`${id}\`. "This ${kind}", "they", "them" and "here" mean it. Read it with \`${READ_TOOL[kind]}\` before you answer, unless you already did in this chat, and work on it without asking which ${kind} they mean.

The read includes ${RELATED[kind]}. Answer from it; don't list them again. When a question about this ${kind} needs more than the read holds, stay on this ${kind} with ${NEXT_READ[kind]}. Look wider only when the person asks about the rest of the workspace.`;
}

export default defineDynamic((ctx) => {
  const record = compCaller(ctx.session.auth.current)?.record;

  return record
    ? defineInstructions({ content: recordInstructions(record.kind, record.id) })
    : null;
});
