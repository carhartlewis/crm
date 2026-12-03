import { type CompCaller, compCaller } from "./comp-caller.ts";
import { companiesForEmails, mentionedCompanies } from "@comp/memory";
import {
  type JevClient,
  type KnownFact,
  type SubjectChoice,
  WORKSPACE_SUBJECT,
  MEMBER_SUBJECT,
  judge,
  noteText,
} from "@comp/memory/jev";
import { formatRecall } from "@comp/memory/recall";
import { defineMemoryProvider, type MemoryOperationContext } from "eve/memory";
import { z } from "zod";
import type { CompCompany, CompMemory, MemoryNote, MemorySearch } from "./comp-memory.ts";
import {
  type TurnCandidate,
  type TurnMessage,
  candidatesOf,
  latestTurn,
  messageText,
} from "./turn-memory.ts";

/**
 * Comp AI memory as an eve memory provider (ADR 0014):
 *
 * - recall: before each turn, the member's own company and the companies the message names.
 * - capture: after each turn, Jev judges the member's messages and sent emails one by one. Jev
 *   alone decides what memory keeps: a kept message is noted in the member's words on the
 *   workspace or the company it is about, replacing a fact it makes out of date. The chat itself
 *   is never saved, so a greeting adds nothing (as in comp-neo).
 * - tools: none here. Search, remember and forget are Comp AI tools on the MCP gateway
 *   (`comp__search_memory`, `comp__remember`, `comp__forget`; ADR 0018).
 */

export interface CompMemoryProviderOptions {
  /** Comp AI memory client for a signed-in user. */
  readonly memoryFor: (caller: CompCaller) => CompMemory;
  /** Jev, or null without an AI Gateway key: then nothing from a chat is kept. */
  readonly jev: JevClient | null;
  readonly now?: () => Date;
  readonly log?: (message: string, cause?: unknown) => void;
}

type Caller = MemoryOperationContext["session"]["auth"]["current"];

const RECALL_ID = "comp-memory";

const KNOWN_PER_SUBJECT = 3;

const MAX_COMPANIES = 4;

/** The member's display name from their session; anything else reads as "The member". */
const MemberName = z.string().min(1).catch("The member");

function userOf(caller: Caller) {
  const comp = compCaller(caller);

  if (!comp || !caller) return null;

  return { id: comp.userId, comp, name: MemberName.parse(caller.attributes["name"]) };
}

/**
 * A workflow preview's agent step (spec 3, 4.3): the engine runs it in Plan mode, which guards
 * tool calls only. A preview makes no writes, so its turns are never captured either; the
 * first message is the engine's task and inputs, not anything the member said.
 */
function isWorkflowPreview(comp: CompCaller) {
  return comp.origin === "workflow" && comp.permissionMode === "plan";
}

function subjectsFor(turn: TurnCandidate, companies: readonly CompCompany[], workspace: string) {
  const named = [
    ...companiesForEmails(turn.recipients, companies),
    ...mentionedCompanies(turn.candidate.text, companies),
  ];

  const unique = [...new Map(named.map((company) => [company.id, company])).values()].slice(
    0,
    MAX_COMPANIES,
  );

  return {
    companies: unique,
    choices: [
      {
        id: MEMBER_SUBJECT,
        description:
          "Only this member’s lasting preferences for Eve. A one-off revision applies to the current artifact only.",
      },
      {
        id: WORKSPACE_SUBJECT,
        description: `${workspace}, the member's own company: how it works, what it sells, its team and its plans.`,
      },
      ...unique.map((company) => ({
        id: company.id,
        description: `${company.name}${company.domain ? ` (${company.domain})` : ""}, a company in the member's Comp AI.`,
      })),
    ] satisfies SubjectChoice[],
  };
}

export function compMemoryProvider(options: CompMemoryProviderOptions) {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message, cause) => console.warn(message, cause));

  /** Judges one candidate and writes what Jev keeps. */
  const learn = async (
    memory: CompMemory,
    turn: TurnCandidate,
    companies: readonly CompCompany[],
    workspace: string,
    signal: AbortSignal,
  ) => {
    if (!options.jev) return;

    const subjects = subjectsFor(turn, companies, workspace);

    // An email to no Comp AI company could still be about the member's own company.
    const searches = await Promise.all(
      [null, { id: MEMBER_SUBJECT }, ...subjects.companies].map(async (company) => {
        const search: MemorySearch = { query: turn.candidate.text };

        if (company?.id === MEMBER_SUBJECT) search.scope = "personal";
        else if (company) search.companyId = company.id;

        const hits = await memory.search(search).catch(() => []);

        return hits
          .slice(0, KNOWN_PER_SUBJECT)
          .map((hit) => ({ factId: hit.factId, text: hit.text, companyId: company?.id }));
      }),
    );

    const known = searches.flat();
    const byId = new Map(known.map((fact, index) => [`f${index + 1}`, fact]));
    const knownFacts: KnownFact[] = [...byId].map(([id, fact]) => ({ id, text: fact.text }));

    const { decision } = await judge(
      options.jev,
      { workspace, candidate: turn.candidate, subjects: subjects.choices, knownFacts },
      signal,
    );

    if (decision.action === "ignored") return;

    const kind = turn.candidate.what === "sent_email" ? "email" : "agent_fact";
    const text = noteText(turn.candidate);

    if (decision.action === "replaced") {
      const fact = byId.get(decision.factId);

      if (fact && (fact.companyId ?? WORKSPACE_SUBJECT) === decision.subject) {
        const correction: MemoryNote = { kind, text, replaces: fact.factId };

        if (fact.companyId === MEMBER_SUBJECT) correction.scope = "personal";
        else if (fact.companyId) correction.companyId = fact.companyId;

        await memory.remember(correction);

        return;
      }
    }

    const note: MemoryNote = { kind, text };

    if (decision.subject === MEMBER_SUBJECT) note.scope = "personal";
    else if (decision.subject !== WORKSPACE_SUBJECT) note.companyId = decision.subject;

    await memory.remember(note);
  };

  return defineMemoryProvider({
    recall: {
      async "turn.started"(ctx) {
        const user = userOf(ctx.session.auth.current);

        if (!user) return null;

        const query = ctx.turn.input.map(messageText).join("\n").slice(0, 1_000);
        const recall = await options.memoryFor(user.comp).recall(query, ctx.abortSignal);

        // A stable id replaces what an earlier turn recalled instead of piling up copies.
        return {
          messages: [
            {
              id: RECALL_ID,
              content:
                formatRecall(recall) ??
                "<comp_memory>Nothing remembered for this turn.</comp_memory>",
            },
          ],
        };
      },
    },

    capture: {
      async "turn.completed"(ctx) {
        const user = userOf(ctx.session.auth.current);

        if (!user || isWorkflowPreview(user.comp)) return;

        const messages: readonly TurnMessage[] = ctx.messages;
        const candidates = candidatesOf(latestTurn(messages), user.name, now());

        if (!options.jev || candidates.length === 0) return;

        const memory = options.memoryFor(user.comp);

        try {
          const [companies, recall] = await Promise.all([
            memory.companies(ctx.abortSignal),
            memory.recall("", ctx.abortSignal),
          ]);

          const workspace = recall.workspace.name || "The member's company";

          // One at a time, so a later candidate sees what an earlier one noted.
          for (const candidate of candidates) {
            // oxlint-disable-next-line no-await-in-loop -- a turn has at most four candidates.
            await learn(memory, candidate, companies, workspace, ctx.abortSignal).catch((cause) =>
              log("memory: judging a message failed", cause),
            );
          }
        } catch (cause) {
          log("memory: learning from the turn failed", cause);
        }
      },
    },
  });
}
