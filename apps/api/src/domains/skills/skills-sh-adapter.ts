/** The skills.sh adapter of `SkillsSh` (ADR 0062): each call is one named effect. */
import { createPreloader, type Kv as KvStore } from "@comp/core/kv";
import {
  type Fetch,
  fetchSkillsShSkill,
  searchSkillsSh,
  SkillsShError,
  type SkillsShResult,
  topSkillsSh,
} from "@comp/integrations/skills-sh";
import { Effect } from "effect";
import { SkillsShRefused, SkillsShUnavailable } from "./errors.ts";
import type { SkillsShService } from "./skills-sh.ts";

const TOP_KEY = "skills:top";
const TOP_SECONDS = 60 * 60;

/** `fetch` replaces the global one, for tests. */
export function skillsShAdapter(kv: KvStore, fetch?: Fetch): SkillsShService {
  const upstream = fetch ? { fetch } : {};
  const preload = createPreloader(kv);

  return {
    top: Effect.tryPromise({
      try: async () => {
        const cached = await preload(TOP_KEY, TOP_SECONDS, async () =>
          JSON.stringify(await topSkillsSh(upstream)),
        );

        // SAFETY: only `top` writes this key, with `topSkillsSh`'s validated result.
        return JSON.parse(cached) as readonly SkillsShResult[];
      },
      catch: (cause) => new SkillsShUnavailable({ operation: "skills.sh top", cause }),
    }),
    search: (query) =>
      Effect.tryPromise({
        try: () => searchSkillsSh(query, upstream),
        catch: (cause) => new SkillsShUnavailable({ operation: "skills.sh search", cause }),
      }),
    fetch: (id) =>
      Effect.tryPromise({
        try: () => fetchSkillsShSkill(id, upstream),
        catch: (cause) =>
          cause instanceof SkillsShError
            ? new SkillsShRefused({ message: cause.message })
            : new SkillsShUnavailable({ operation: "skills.sh fetch", cause }),
      }),
  };
}
