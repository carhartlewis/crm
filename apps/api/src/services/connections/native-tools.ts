import type { NativeToolModule } from "@comp/integrations";
import type { LocalTool } from "@comp/integrations/gateway";
import type { FetchFn } from "@comp/integrations/oauth-client";
import { createGithubClient, type GithubClient } from "../github/client.ts";
import { githubTools } from "../github/tools.ts";
import { createOktaClient, type OktaClient } from "../okta/client.ts";
import { oktaTools } from "../okta/tools.ts";
import { githubAccount, oktaAccount } from "./api-keys.ts";

/**
 * The native tools of `api-key` entries (spec 9.1.4, phase 3): `okta` and `github`, built from the
 * connection's opened values for one gateway call, as `googleWorkspaceTools` is from its token.
 * Every tool is a read (`readOnlyHint: true`). Null for a module that has no `api-key` builder, or
 * for values the module cannot use.
 */

export interface ApiKeyToolClients {
  readonly fetch?: FetchFn | undefined;
  readonly okta?: (account: { readonly domain: string; readonly token: string }) => OktaClient;
  readonly github?: (account: {
    readonly organization: string;
    readonly token: string;
  }) => GithubClient;
}

export function apiKeyNativeTools(
  module: NativeToolModule,
  values: Readonly<Record<string, string>>,
  clients: ApiKeyToolClients = {},
): readonly LocalTool[] | null {
  switch (module) {
    case "okta": {
      const account = oktaAccount(values);

      if (!account) return null;

      const config = { domain: account.domain, token: account.apiToken };

      return oktaTools(
        clients.okta ? clients.okta(config) : createOktaClient({ ...config, fetch: clients.fetch }),
      );
    }

    case "github": {
      const account = githubAccount(values);

      if (!account) return null;

      return githubTools(
        clients.github
          ? clients.github(account)
          : createGithubClient({ ...account, fetch: clients.fetch }),
      );
    }

    default:
      return null;
  }
}
