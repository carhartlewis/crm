import { type ConnectionStart, UpstreamUnavailable } from "@comp/core/api";
import type { McpIntegration } from "@comp/integrations";
import { oauthAuthorizeUrl } from "@comp/integrations/oauth-client";
import { DateTime, Effect } from "effect";
import { Kv } from "../../../platform/kv.ts";
import { vendorAwsRoleScript } from "../aws/aws-role-script.ts";
import { AwsSts } from "../aws/aws-sts.ts";
import { awsQuickCreateUrl, newExternalId, vendorAwsRoleName } from "../aws/aws-template.ts";
import { ConnectionSettings } from "../connection-settings.ts";
import type { Resolved } from "../connections-access.ts";
import {
  newState,
  PENDING_REDIRECT_SECONDS,
  PENDING_ROLE_SECONDS,
  redirectKey,
  startKey,
} from "../connections-rules.ts";
import { ConnectionUpstreams } from "../upstreams.ts";
import { type Pending, putPending } from "./pending.ts";

/**
 * What a start returns to the browser, by the entry's connect method (spec 9.1.3): a redirect for
 * `mcp-oauth` and `oauth`, the role setup for `aws-role`, the fields for `api-key`. The start is
 * sealed in Redis until the callback or `complete`. Network calls only; no transaction.
 */
export const makeBegin = Effect.gen(function* () {
  const kv = yield* Kv;
  const settings = yield* ConnectionSettings;
  const upstreams = yield* ConnectionUpstreams;
  const sts = yield* AwsSts;
  const { sealer } = settings;

  return Effect.fnUntraced(function* (pending: Pending, resolved: Resolved) {
    const { entry } = resolved;
    const connect = entry.connect;

    if (connect.kind === "mcp-oauth") {
      const state = newState();
      const app: McpIntegration = { ...entry, connect };

      const authorization = yield* upstreams.startMcp(app, state).pipe(
        Effect.tapError((error) =>
          Effect.logWarning(`connections: ${entry.id} discovery failed`, error.cause),
        ),
        Effect.mapError(
          () =>
            new UpstreamUnavailable({ message: `${entry.name} could not be reached. Try again.` }),
        ),
      );

      yield* putPending(
        kv,
        sealer,
        redirectKey(state),
        state,
        { ...pending, mcp: authorization.credentials },
        PENDING_REDIRECT_SECONDS,
      );

      return {
        kind: "redirect",
        connection_id: pending.connectionId,
        url: authorization.url.href,
      } satisfies ConnectionStart;
    }

    if (connect.kind === "oauth") {
      const client = settings.oauthClients[connect.client];

      if (!client)
        return yield* new UpstreamUnavailable({
          message: `${entry.name} is not set up for Comp AI yet.`,
        });

      const state = newState();

      yield* putPending(kv, sealer, redirectKey(state), state, pending, PENDING_REDIRECT_SECONDS);

      return {
        kind: "redirect",
        connection_id: pending.connectionId,
        url: oauthAuthorizeUrl(connect, client, settings.oauth.redirectUrl, state).href,
      } satisfies ConnectionStart;
    }

    const now = yield* DateTime.now;
    const expiresAt = DateTime.formatIso(DateTime.add(now, { seconds: PENDING_ROLE_SECONDS }));
    const kvKey = startKey(pending.connectionId);

    if (connect.kind === "aws-role") {
      const principalArn = sts.principalArn;

      if (!principalArn || !settings.aws)
        return yield* new UpstreamUnavailable({
          message: "AWS connections are not set up for Comp AI yet.",
        });

      const externalId = newExternalId();

      yield* putPending(
        kv,
        sealer,
        kvKey,
        pending.connectionId,
        { ...pending, externalId },
        PENDING_ROLE_SECONDS,
      );

      return {
        kind: "aws-role",
        connection_id: pending.connectionId,
        role_name: vendorAwsRoleName(externalId),
        cloudformation_url: awsQuickCreateUrl({ ...settings.aws, externalId, principalArn }),
        cloudshell_script: vendorAwsRoleScript({ externalId, principalArn }),
        expires_at: expiresAt,
      } satisfies ConnectionStart;
    }

    yield* putPending(kv, sealer, kvKey, pending.connectionId, pending, PENDING_ROLE_SECONDS);

    return {
      kind: "api-key",
      connection_id: pending.connectionId,
      fields: connect.fields.map(({ key, label, secret }) => ({ key, label, secret })),
      expires_at: expiresAt,
    } satisfies ConnectionStart;
  });
});
