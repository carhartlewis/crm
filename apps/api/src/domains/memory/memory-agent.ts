/**
 * Memory for the eve agent (ADR 0014). The token already names the workspace; membership is
 * checked again here. A store failure answers 502, so the agent can say memory is unavailable.
 */
import { MAX_NOTE_CHARACTERS, RESEARCH_SOURCE } from "@comp/core/memory";
import { createHash } from "node:crypto";
import { Effect } from "effect";
import { dieOnStoreError, type StoreError } from "../../platform/failures.ts";
import type { BackendStore } from "./memory-backend.ts";
import { loadKnowledge, type MemoryCache } from "./memory-cache.ts";
import { BRANDING_SOURCE } from "./memory-contexts.ts";
import type { MemoryCore } from "./memory-core.ts";
import { recallFor } from "./memory-recall.ts";
import {
  type AgentCaller,
  type AgentResult,
  MAX_RESEARCH_CHARACTERS,
  noRecord,
  personalNamespace,
  subjectOf,
  type Target,
  wellFormed,
} from "./memory-rules.ts";
import { type MemoryWrites, put } from "./memory-writes.ts";

const done: AgentResult<null> = { ok: true, value: null };

const refused = (message: string): AgentResult<never> => ({ ok: false, status: 400, message });

export function agentMethods(core: MemoryCore, cache: MemoryCache, writes: MemoryWrites) {
  const { store, directory, namespace } = core;

  /** Runs `work` for a member; a store failure in it is logged and answers 502. */
  const agentCall = <T>(
    caller: AgentCaller,
    work: (memory: BackendStore) => Effect.Effect<AgentResult<T>, StoreError>,
  ): Effect.Effect<AgentResult<T>, StoreError> => {
    if (!store) return Effect.succeed({ ok: false, status: 502, message: "Memory isn't set up." });

    return Effect.flatMap(directory.isMember(caller.workspaceId, caller.userId), (isMember) =>
      isMember
        ? work(store).pipe(
            Effect.catch((error) =>
              Effect.as(Effect.logWarning("memory: agent call failed", error.cause), {
                ok: false as const,
                status: 502 as const,
                message: "Memory is unavailable right now.",
              }),
            ),
          )
        : Effect.succeed({
            ok: false as const,
            status: 403 as const,
            message: "Not a member of this workspace.",
          }),
    );
  };

  /** The subject an agent call names, when it is one record (or none) in the workspace. */
  const agentTarget = Effect.fnUntraced(function* (caller: AgentCaller, input: Target) {
    const subject = subjectOf(input);

    if (!subject || !wellFormed(subject)) return null;

    if (subject.type === "workspace") return subject;

    return (yield* writes.describe(caller.workspaceId, subject)) ? subject : null;
  });

  const brandGuidelines = Effect.fn("Memory.agent.brandGuidelines")(function* (
    caller: AgentCaller,
    input: Pick<Target, "companyId">,
  ) {
    return yield* agentCall(caller, (memory) =>
      Effect.gen(function* () {
        const subject = yield* agentTarget(caller, input);

        if (!subject) return noRecord;

        const ns = namespace(caller.workspaceId, subject);

        const [source, domain] = yield* Effect.all(
          [
            Effect.flatMap(memory.getSource(ns, BRANDING_SOURCE), (brand) =>
              brand ? Effect.succeed(brand) : memory.getSource(ns, RESEARCH_SOURCE),
            ),
            input.companyId
              ? Effect.map(
                  directory.company(caller.workspaceId, input.companyId),
                  (row) => row?.domain ?? null,
                )
              : Effect.map(directory.workspace(caller.workspaceId), (row) => row?.website ?? null),
          ],
          { concurrency: "unbounded" },
        );

        return { ok: true as const, value: { domain, source: source?.content ?? null } };
      }),
    );
  }, dieOnStoreError);

  /** Saved knowledge for a record read, without a relevance filter. */
  const knowledge = Effect.fn("Memory.agent.knowledge")(function* (
    caller: AgentCaller,
    input: Target,
  ) {
    return yield* agentCall(caller, (memory) =>
      Effect.gen(function* () {
        const subject = yield* agentTarget(caller, input);

        if (!subject) return noRecord;

        const ns = namespace(caller.workspaceId, subject);

        return {
          ok: true as const,
          value: yield* cache.cachedKnowledge(ns, loadKnowledge(memory, ns)),
        };
      }),
    );
  }, dieOnStoreError);

  const recall = Effect.fn("Memory.agent.recall")(function* (caller: AgentCaller, query: string) {
    return yield* agentCall(caller, (memory) => recallFor(core, memory, caller, query));
  }, dieOnStoreError);

  const companies = Effect.fn("Memory.agent.companies")(function* (caller: AgentCaller) {
    return yield* agentCall(caller, () =>
      Effect.map(directory.companies(caller.workspaceId), (value) => ({
        ok: true as const,
        value,
      })),
    );
  }, dieOnStoreError);

  const search = Effect.fn("Memory.agent.search")(function* (
    caller: AgentCaller,
    input: Target & { query: string; scope?: "personal" | undefined },
  ) {
    return yield* agentCall(caller, (memory) =>
      Effect.gen(function* () {
        const subject = yield* agentTarget(caller, input);

        if (!subject) return noRecord;

        const hits = yield* memory.search(
          input.scope === "personal"
            ? personalNamespace(core.prefix, caller)
            : namespace(caller.workspaceId, subject),
          { query: input.query.slice(0, 1_000), limit: 10 },
        );

        return {
          ok: true as const,
          value: hits.map((hit) => ({
            factId: hit.factId,
            text: hit.text,
            companyId: input.companyId ?? null,
          })),
        };
      }),
    );
  }, dieOnStoreError);

  const remember = Effect.fn("Memory.agent.remember")(function* (
    caller: AgentCaller,
    input: Target & {
      scope?: "personal" | undefined;
      text: string;
      kind: "agent_fact" | "email";
      replaces?: string | undefined;
    },
  ) {
    return yield* agentCall(caller, (memory) =>
      Effect.gen(function* () {
        const text = input.text.trim();

        if (!text || text.length > MAX_NOTE_CHARACTERS) {
          return refused("A fact must be 1 to 4,000 characters.");
        }

        if (input.scope === "personal") {
          const ns = personalNamespace(core.prefix, caller);

          yield* put(memory, ns, {
            workspaceId: caller.workspaceId,
            kind: "agent_fact",
            title: "Member preference",
            content: text,
            sourceId: "pref-" + createHash("sha256").update(text).digest("hex"),
            supportingContext: "Keep this member’s stated working preferences in their words.",
          });

          if (input.replaces) yield* memory.forgetFacts(ns, [input.replaces]);

          return done;
        }

        const subject = yield* agentTarget(caller, input);

        if (!subject) return noRecord;

        if (input.replaces) {
          yield* writes.forgetFacts(memory, caller.workspaceId, subject, [input.replaces]);
        }

        yield* writes.writeNote(memory, caller.workspaceId, subject, {
          kind: input.kind,
          text,
          title: input.kind === "email" ? "Sent email" : "Remembered by the agent",
        });

        return done;
      }),
    );
  }, dieOnStoreError);

  const forget = Effect.fn("Memory.agent.forget")(function* (
    caller: AgentCaller,
    input: Target & { factId: string },
  ) {
    return yield* agentCall(caller, (memory) =>
      Effect.gen(function* () {
        const subject = yield* agentTarget(caller, input);

        if (!subject) return noRecord;

        yield* writes.forgetFacts(memory, caller.workspaceId, subject, [input.factId]);

        return done;
      }),
    );
  }, dieOnStoreError);

  /**
   * Saves what the agent's research found about a contact or deal as the record's research
   * source, replacing the earlier one. It becomes the core of the record's graph (ADR 0029).
   */
  const research = Effect.fn("Memory.agent.research")(function* (
    caller: AgentCaller,
    input: Target & { content: string },
  ) {
    return yield* agentCall(caller, (memory) =>
      Effect.gen(function* () {
        const content = input.content.trim();

        if (!content || content.length > MAX_RESEARCH_CHARACTERS) {
          return refused("Research must be 1 to 12,000 characters.");
        }

        const subject = yield* agentTarget(caller, input);

        if (!subject) return noRecord;

        // Companies and the workspace keep their website research (ADR 0014).
        if (subject.type !== "contact" && subject.type !== "deal") {
          return refused("Save research on a contact or a deal.");
        }

        const about = yield* writes.describe(caller.workspaceId, subject);

        yield* writes.write(memory, caller.workspaceId, subject, {
          sourceId: RESEARCH_SOURCE,
          workspaceId: caller.workspaceId,
          kind: "research",
          title: `Research: ${about?.title ?? "record"}`,
          content,
          supportingContext: about?.context ?? "",
        });

        return done;
      }),
    );
  }, dieOnStoreError);

  return { brandGuidelines, knowledge, recall, companies, search, remember, forget, research };
}
