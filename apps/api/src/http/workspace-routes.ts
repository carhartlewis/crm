import { CompApi } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { Companies } from "../domains/companies/companies.ts";
import { Money } from "../domains/money/money.ts";
import { SavedViews } from "../domains/saved-views/saved-views.ts";
import { actor } from "./actor.ts";

/** The workspace's profile and money settings, its exchange rates, and saved views. */

export const WorkspaceSettingsHandlers = HttpApiBuilder.group(
  CompApi,
  "workspaceSettings",
  (handlers) =>
    Effect.gen(function* () {
      const money = yield* Money;
      const companies = yield* Companies;

      return handlers
        .handle("saveProfile", ({ payload }) =>
          Effect.flatMap(actor, (who) => companies.saveProfile(who, payload)),
        )
        .handle("get", () => Effect.flatMap(actor, money.settings))
        .handle("save", ({ payload }) =>
          Effect.flatMap(actor, (who) => money.saveSettings(who, payload)),
        );
    }),
);

export const ExchangeRatesHandlers = HttpApiBuilder.group(CompApi, "exchangeRates", (handlers) =>
  Effect.gen(function* () {
    const money = yield* Money;

    return handlers
      .handle("setManual", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => money.setManualRate(who, params.currency, payload.rate)),
      )
      .handle("clearManual", ({ params }) =>
        Effect.flatMap(actor, (who) => money.clearManualRate(who, params.currency)),
      );
  }),
);

export const SavedViewsHandlers = HttpApiBuilder.group(CompApi, "savedViews", (handlers) =>
  Effect.gen(function* () {
    const views = yield* SavedViews;

    return handlers
      .handle("create", ({ payload }) => Effect.flatMap(actor, (who) => views.create(who, payload)))
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => views.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => views.remove(who, params.id)),
      );
  }),
);
