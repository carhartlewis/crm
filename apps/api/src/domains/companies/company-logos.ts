/** Company logos in object storage: copied when a domain is set, backfilled at startup. */
import { Context, Effect, Layer } from "effect";
import { Images } from "../../platform/images.ts";
import { RecordStore } from "../records/records-store.ts";
import { fetchLogo } from "./company-logos-adapter.ts";

/** The most companies one startup backfill gives a logo. */
const BACKFILL_LIMIT = 500;

export interface CompanyLogosService {
  /**
   * Copies a company's logo into storage and saves it on the row, if the domain is still the
   * same by then. Never fails: a company without a logo shows its initials.
   */
  readonly copy: (
    workspaceId: string,
    companyId: string,
    domain: string | null,
  ) => Effect.Effect<void>;
}

export class CompanyLogos extends Context.Service<CompanyLogos, CompanyLogosService>()(
  "@comp/api/companies/CompanyLogos",
) {
  /**
   * Also gives companies that have a domain but no logo theirs, one at a time, when the API
   * starts (companies made before logos were copied).
   */
  static readonly layer = Layer.effect(
    CompanyLogos,
    Effect.gen(function* () {
      const store = yield* RecordStore;
      const images = yield* Images;

      const copy = Effect.fn("CompanyLogos.copy")(
        function* (workspaceId: string, companyId: string, domain: string | null) {
          if (!domain) return;

          const url = yield* fetchLogo(images, `https://${domain}`);

          if (!url) return;

          yield* store.transact((tx) =>
            Effect.gen(function* () {
              const current = yield* tx.get("company", workspaceId, companyId);

              if (current?.["domain"] === domain) {
                yield* tx.update("company", workspaceId, companyId, { iconUrl: url });
              }
            }),
          );
        },
        Effect.catchCause((cause) => Effect.logDebug("companies: copying a logo failed", cause)),
      );

      // One at a time, to go easy on the logo sources.
      yield* store.companiesWithoutLogo(BACKFILL_LIMIT).pipe(
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) => copy(row.workspaceId, row.id, row.domain), {
            discard: true,
          }),
        ),
        Effect.catchCause((cause) => Effect.logWarning("companies: logo backfill failed", cause)),
        Effect.forkScoped,
      );

      return CompanyLogos.of({ copy });
    }),
  );
}
