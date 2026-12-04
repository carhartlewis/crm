import { useSyncExternalStore } from "react";
import type { RecordKind } from "./records.ts";

/**
 * A record sheet's Agent tab (ADR 0024): chats about one policy, vendor, risk or control. The
 * agent reads the record before each turn; this module holds the tab's words, the fixed prompts
 * the sheet's buttons send, and which conversation each record's tab shows.
 */

export interface AgentTabCopy {
  readonly title: string;
  readonly description: string;
  readonly suggestions: readonly [string, string, string];
  readonly placeholder: string;
}

/** The empty tab of each kind. */
export const AGENT_TAB_COPY: Record<RecordKind, AgentTabCopy> = {
  task: {
    title: "Ask about this task",
    description: "It reads the task, its control and its source, and shows its working.",
    suggestions: ["What does this need?", "Why was this opened?", "What closes it?"],
    placeholder: "What does this need?",
  },
  person: {
    title: "Ask about this person",
    description: "It reads their checks and the policies they have signed.",
    suggestions: [
      "Which checks are missing?",
      "What is due soon?",
      "What happens when they leave?",
    ],
    placeholder: "Which checks are missing?",
  },
  policy: {
    title: "Ask about this policy",
    description: "It reads the policy, the controls it proves and who has signed it.",
    suggestions: [
      "What does this policy cover?",
      "Which controls does it prove?",
      "What should change at the next review?",
    ],
    placeholder: "What should change at the next review?",
  },
  vendor: {
    title: "Ask about this vendor",
    description: "It reads their reports, the data they hold and the risks linked to them.",
    suggestions: [
      "Is their report current?",
      "What data do they hold?",
      "What should we ask them?",
    ],
    placeholder: "Is their report current?",
  },
  risk: {
    title: "Ask about this risk",
    description: "It reads the risk, its controls and its acceptances.",
    suggestions: ["How do we reduce this?", "Which controls cover it?", "Should we accept it?"],
    placeholder: "How do we reduce this?",
  },
  framework: {
    title: "Ask about this framework",
    description: "It reads the requirements, their controls and the score.",
    suggestions: ["What should we do first?", "Which requirements fail?", "How is the score made?"],
    placeholder: "What should we do first?",
  },
  control: {
    title: "Ask about this control",
    description: "It reads the control, its evidence and its findings, and shows its working.",
    suggestions: [
      "What does this control need?",
      "What evidence proves it?",
      "Why is it not passing?",
    ],
    placeholder: "What evidence proves it?",
  },
  pentest: {
    title: "Ask about this pentest",
    description: "It reads the run, its app and what it found.",
    suggestions: ["What should we fix first?", "What did it test?", "Why did it fail?"],
    placeholder: "What should we fix first?",
  },
  pentest_finding: {
    title: "Ask about this finding",
    description: "It reads the finding, how to reproduce it and the controls it affects.",
    suggestions: ["How do we fix this?", "How bad is it?", "Which controls does it affect?"],
    placeholder: "How do we fix this?",
  },
  device: {
    title: "Ask about this device",
    description: "It reads the device, its checks and its person's tasks.",
    suggestions: ["Why is this check failing?", "How do I fix it?", "When did it last check in?"],
    placeholder: "How do I fix it?",
  },
};

/** A message a sheet button sends, and the title of the chat it starts. */
export interface AgentPrompt {
  readonly title: string;
  readonly text: string;
}

/**
 * "Draft it for me" on a new policy: a chat with the `draft-policy` skill (spec 4.6), from the
 * picked policy template when there is one (its key, which `get_policy_template` reads).
 */
export const draftPolicyPrompt = (name: string, template: string | null = null): AgentPrompt => ({
  title: `Draft ${name}`,
  text: template
    ? `Draft the "${name}" policy for this workspace with your draft-policy skill, from the ${template} policy template. Save it as a draft version for review; don't publish it.`
    : `Draft the "${name}" policy for this workspace with your draft-policy skill. Save it as a draft version for review; don't publish it.`,
});

/** Each record's open conversation: a chat id, or absent for New conversation. */
const selected = new Map<string, string>();
const listeners = new Set<() => void>();

const keyOf = (kind: RecordKind, id: string) => `${kind}:${id}`;

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

/** Shows `chatId` in the record's Agent tab; null goes back to New conversation. */
export function selectRecordChat(kind: RecordKind, id: string, chatId: string | null) {
  const key = keyOf(kind, id);

  if (chatId === null) selected.delete(key);
  else selected.set(key, chatId);

  for (const listener of listeners) listener();
}

export function selectedRecordChat(kind: RecordKind, id: string) {
  return selected.get(keyOf(kind, id)) ?? null;
}

/** The conversation the record's Agent tab shows; null for New conversation. */
export function useSelectedRecordChat(kind: RecordKind, id: string) {
  return useSyncExternalStore(
    subscribe,
    () => selectedRecordChat(kind, id),
    () => null,
  );
}
