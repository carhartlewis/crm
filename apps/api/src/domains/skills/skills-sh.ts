/**
 * The port for skills.sh (ADR 0062): its leaderboard, its search and its skill packages.
 * `skills-sh-adapter.ts` calls skills.sh over HTTP, with the leaderboard cached in the Kv.
 */
import type { SkillPackage, SkillsShResult } from "@comp/integrations/skills-sh";
import { Context, Effect, Layer } from "effect";
import { Kv } from "../../platform/kv.ts";
import type { SkillsShRefused, SkillsShUnavailable } from "./errors.ts";
import { skillsShAdapter } from "./skills-sh-adapter.ts";

export interface SkillsShService {
  /** The most installed skills, read at most once an hour. */
  readonly top: Effect.Effect<readonly SkillsShResult[], SkillsShUnavailable>;
  readonly search: (query: string) => Effect.Effect<readonly SkillsShResult[], SkillsShUnavailable>;
  /** A skill's package, checked against the limits. */
  readonly fetch: (
    id: string,
  ) => Effect.Effect<SkillPackage, SkillsShRefused | SkillsShUnavailable>;
}

export class SkillsSh extends Context.Service<SkillsSh, SkillsShService>()(
  "@comp/api/skills/SkillsSh",
) {
  /** skills.sh over the network, with the leaderboard cached in Redis. */
  static readonly layer = Layer.effect(
    SkillsSh,
    Effect.gen(function* () {
      return skillsShAdapter(yield* Kv);
    }),
  );
}
