import { Context, type Effect, Layer } from "effect";
import { createApiKeyChecker } from "./api-keys-adapter.ts";
import type { ApiKeyCheck } from "./api-keys.ts";
import type { ApiKeyUnavailable } from "./errors.ts";

export interface ApiKeyCheckerService {
  /**
   * The one read call of an `api-key` entry: the account the values reach, which the connection
   * keeps as its `account_key`, or a refusal. Fails when the provider did not answer.
   */
  readonly check: (
    integration: string,
    values: Readonly<Record<string, string>>,
  ) => Effect.Effect<ApiKeyCheck, ApiKeyUnavailable>;
}

/** The port to the `api-key` providers: `Connections.complete` and each scan session check keys. */
export class ApiKeyChecker extends Context.Service<ApiKeyChecker, ApiKeyCheckerService>()(
  "@comp/api/connections/ApiKeyChecker",
) {
  /** The checker over `fetch` (`api-keys-adapter.ts`). */
  static readonly layer = Layer.sync(ApiKeyChecker, () => createApiKeyChecker());
}
