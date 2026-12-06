/**
 * Workspace company field rules (industry, size, country and city options): reading and saving
 * them, and bringing older records in line once.
 */
import { Invalid, NoActiveWorkspace } from "@comp/core/api";
import {
  countryCode,
  profileKeys,
  profileLabels,
  profileOptions,
  readProfileRules,
  resolveProfile,
  validateOptions,
} from "@comp/core/company-profile";
import { Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { type Actor, writeIn } from "../records/record-writes.ts";
import {
  type RecordPatch,
  type RecordRow,
  RecordStore,
  type RecordStoreService,
  type RecordTx,
} from "../records/records-store.ts";
import type { CompaniesService } from "./companies.ts";
import type { CompanyPatch } from "./companies-rules.ts";

/** Run once under the workspace settings lock. Unknown historical values stay on the record. */
export const normalizeExistingProfiles = Effect.fnUntraced(function* (
  tx: RecordTx,
  workspaceId: string,
) {
  for (const row of yield* tx.companyProfiles(workspaceId)) {
    const patch: RecordPatch = {};

    for (const key of profileKeys) {
      const column = key === "employee_count" ? "employeeCount" : key;
      const raw = row[column];

      if (!raw) continue;
      const value = resolveProfile(key, raw, {}, row.country);

      if (value && value !== raw) patch[column] = value;
    }

    if (Object.keys(patch).length) yield* tx.update("company", workspaceId, row.id, patch);
  }
});

/**
 * Workspaces whose companies predate field rules get their values normalised and empty rules
 * saved, one workspace at a time; the API does this once when it starts.
 */
export const normalizeHistoricalProfiles = Effect.fnUntraced(function* (store: RecordStoreService) {
  for (const workspace of yield* store.workspacesWithoutProfileRules()) {
    yield* store.transact(
      Effect.fnUntraced(function* (tx: RecordTx) {
        yield* tx.lock(`company-fields:${workspace}`);

        if ((yield* tx.profileRules(workspace)) !== null) return;

        yield* normalizeExistingProfiles(tx, workspace);
        yield* tx.saveProfileRules(workspace, "{}");
      }),
    );
  }
});

/**
 * Resolves the profile fields of a company patch against the workspace's rules, in place:
 * fails when a value is not allowed, and clears the city when only the country changed.
 */
export const resolvePatchProfile = Effect.fnUntraced(function* (
  tx: RecordTx,
  workspaceId: string,
  current: RecordRow,
  normalized: CompanyPatch,
) {
  const rules = readProfileRules(yield* tx.profileRules(workspaceId));
  const previousCountry = countryCode(String(current["country"] ?? ""));
  const country = "country" in normalized ? normalized["country"] : previousCountry;

  for (const key of profileKeys) {
    const raw = normalized[key];

    if (!raw) continue;
    const value = resolveProfile(key, raw, rules, country);

    if (!value) {
      return yield* new Invalid({
        message:
          key === "city"
            ? "Choose a city in the headquarters country."
            : `Choose an allowed ${profileLabels[key].toLowerCase()} value.`,
      });
    }

    normalized[key] = value;
  }

  if (
    "country" in normalized &&
    !("city" in normalized) &&
    previousCountry !== normalized["country"]
  )
    normalized["city"] = null;
});

const notAllowed = () =>
  new Invalid({ message: "Only workspace admins and owners can configure company fields." });

export const makeProfiles = Effect.gen(function* () {
  const store = yield* RecordStore;

  const profileRules = Effect.fn("Companies.profileRules")(function* (actor: Actor) {
    const workspace = actor.activeWorkspaceId;

    if (!workspace) return yield* new NoActiveWorkspace({ message: "Choose a workspace first" });

    const { result } = yield* store.transact(
      Effect.fnUntraced(function* (tx: RecordTx) {
        return (yield* tx.isMember(workspace, actor.userId))
          ? readProfileRules(yield* tx.profileRules(workspace))
          : null;
      }),
    );

    if (!result) return yield* new NoActiveWorkspace({ message: "Choose a workspace first" });

    return result;
  }, dieOnStoreError);

  const saveProfile = Effect.fn("Companies.saveProfile")(function* (
    actor: Actor,
    input: Parameters<CompaniesService["saveProfile"]>[1],
  ) {
    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspace: string, tx: RecordTx) {
        if (workspace !== input.workspaceId) return yield* notAllowed();

        if (!(yield* tx.canManageProfile(workspace, actor.userId))) return yield* notAllowed();

        yield* tx.lock(`company-fields:${workspace}`);
        const stored = yield* tx.profileRules(workspace);
        const rules = readProfileRules(stored);
        const oldIndustries = profileOptions("industry", rules);

        if (JSON.stringify(rules[input.key] ?? null) !== JSON.stringify(input.previous)) {
          return yield* new Invalid({
            message: "These options changed. Reopen the editor and try again.",
          });
        }

        if (input.options === null) delete rules[input.key];
        else {
          const checked = validateOptions(input.key, input.options);

          if (!checked.ok) return yield* new Invalid({ message: checked.message });
          rules[input.key] = checked.value;
        }

        if (
          input.rename &&
          (input.key !== "industry" ||
            !oldIndustries.includes(input.rename.from) ||
            !rules.industry?.includes(input.rename.to) ||
            rules.industry.includes(input.rename.from))
        ) {
          return yield* new Invalid({
            message: "Choose an existing industry and a replacement name.",
          });
        }

        if (stored === null) yield* normalizeExistingProfiles(tx, workspace);

        if (input.rename) {
          yield* tx.renameIndustry(workspace, input.rename.from, input.rename.to);
        }

        yield* tx.saveProfileRules(workspace, JSON.stringify(rules));
      }),
    );

    return { txid };
  }, dieOnStoreError);

  return { profileRules, saveProfile };
});
