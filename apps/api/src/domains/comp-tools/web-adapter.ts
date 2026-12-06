/** context.dev's web reads as Effects for the agent's tools (ADR 0062). */
import type {
  BrandQuery,
  BrandResearch,
  PersonMatch,
  PersonQuery,
  WebReader,
} from "@comp/core/brand";
import type { Effect } from "effect";
import { type StoreError, storeCall } from "../../platform/failures.ts";

/** The web reads the tools use; a rejected call is an outage (`StoreError`). */
export interface ToolWeb {
  readonly lookup: (
    query: BrandQuery,
    includeStyleguide?: boolean,
  ) => Effect.Effect<Omit<BrandResearch, "homepage"> | null, StoreError>;
  readonly readPage: (url: string, maxChars?: number) => Effect.Effect<string | null, StoreError>;
  readonly findPerson: (query: PersonQuery) => Effect.Effect<PersonMatch | null, StoreError>;
}

export const toolWeb = (reader: WebReader): ToolWeb => ({
  lookup: (query, includeStyleguide) =>
    storeCall("web.lookup", () => reader.lookup(query, includeStyleguide)),
  readPage: (url, maxChars) => storeCall("web.readPage", () => reader.readPage(url, maxChars)),
  findPerson: (query) => storeCall("web.findPerson", () => reader.findPerson(query)),
});
