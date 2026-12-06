/** What the agent recalls before a turn (ADR 0014): who it works for, and what a message names. */
import { EMPTY_PROFILE, mentionedCompanies, type SearchHit } from "@comp/memory";
import type { CompanyRecall } from "@comp/memory/recall";
import { Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { BackendStore } from "./memory-backend.ts";
import type { MemoryCore } from "./memory-core.ts";
import { type AgentCaller, personalNamespace, RECALL_COMPANIES } from "./memory-rules.ts";

/** Recall never fails a turn: a store failure leaves that part empty. */
const quietly = <A>(fallback: A, work: Effect.Effect<A, StoreError>) =>
  work.pipe(
    Effect.catch((error) =>
      Effect.as(Effect.logWarning("memory: recall part failed", error.cause), fallback),
    ),
  );

/**
 * The member's preferences, the workspace's profile and what the message is about, and the same
 * for the companies it names (a few at most).
 */
export const recallFor = Effect.fnUntraced(function* (
  { directory, namespace, prefix }: MemoryCore,
  memory: BackendStore,
  caller: AgentCaller,
  query: string,
) {
  const [workspace, companies] = yield* Effect.all(
    [directory.workspace(caller.workspaceId), directory.companies(caller.workspaceId)],
    { concurrency: "unbounded" },
  );

  const own = namespace(caller.workspaceId, { type: "workspace" });
  const text = query.slice(0, 1_000);
  const named = mentionedCompanies(text, companies).slice(0, RECALL_COMPANIES);
  const none: readonly SearchHit[] = [];

  const recallCompany = Effect.fnUntraced(function* (company: (typeof named)[number]) {
    const ns = namespace(caller.workspaceId, { type: "company", companyId: company.id });

    const [companyProfile, hits] = yield* Effect.all(
      [
        quietly(EMPTY_PROFILE, memory.profile(ns)),
        quietly(none, memory.search(ns, { query: text, limit: 5 })),
      ],
      { concurrency: "unbounded" },
    );

    return {
      id: company.id,
      name: company.name,
      domain: company.domain,
      profile: [...companyProfile.static, ...companyProfile.dynamic]
        .slice(0, 12)
        .map((entry) => entry.text),
      relevant: hits.map((hit) => hit.text),
    } satisfies CompanyRecall;
  });

  const [preferences, profile, relevant, recalled] = yield* Effect.all(
    [
      quietly(EMPTY_PROFILE, memory.profile(personalNamespace(prefix, caller))),
      quietly(EMPTY_PROFILE, memory.profile(own)),
      quietly(
        none,
        text.trim() ? memory.search(own, { query: text, limit: 6 }) : Effect.succeed(none),
      ),
      Effect.forEach(named, recallCompany, { concurrency: "unbounded" }),
    ],
    { concurrency: "unbounded" },
  );

  return {
    ok: true as const,
    value: {
      workspace: {
        name: workspace?.name ?? "",
        profile: [...profile.static, ...profile.dynamic].slice(0, 15).map((entry) => entry.text),
        relevant: relevant.map((hit) => hit.text),
      },
      preferences: [...preferences.static, ...preferences.dynamic]
        .slice(0, 15)
        .map((entry) => entry.text),
      companies: recalled,
    },
  };
});
