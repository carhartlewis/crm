import { NotFound, UpstreamUnavailable } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import {
  connectorKey,
  connectorNameError,
  connectorUrlError,
  customIntegration,
  customIntegrationId,
} from "@comp/integrations";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { Kv } from "../../platform/kv.ts";
import { ConnectionSettings } from "./connection-settings.ts";
import type { Actor } from "./connections.ts";
import { callerIn, forbidden, invalid } from "./connections-access.ts";
import { kvDelete, kvGet, kvSet } from "./connections-kv-adapter.ts";
import {
  isManager,
  LOGO_MISS_TTL_SECONDS,
  LOGO_TTL_SECONDS,
  logoKey,
  toolsCacheKey,
} from "./connections-rules.ts";
import { ConnectionStore } from "./connections-store.ts";
import { ConnectionUpstreams } from "./upstreams.ts";

/** The catalog a workspace sees: the built-in apps and its custom MCP connectors (spec 9.1.2). */
export const makeCustomConnectors = Effect.gen(function* () {
  const store = yield* ConnectionStore;
  const kv = yield* Kv;
  const { entries } = yield* ConnectionSettings;
  const upstreams = yield* ConnectionUpstreams;

  const managerOnly = Effect.fnUntraced(function* (actor: Actor, action: string) {
    yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);

        if (!isManager(caller.role))
          return yield* forbidden(`Only owners and admins can ${action} a custom connector.`);
      }),
    );
  });

  const catalog = Effect.fn("Connections.catalog")(function* (actor: Actor) {
    const { result } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);
        const customs = yield* tx.customConnectors(caller.workspaceId);

        return [
          ...entries.map((entry) => ({ entry, custom: false })),
          ...customs.map((connector) => ({ entry: customIntegration(connector), custom: true })),
        ].map(({ entry, custom }) => ({
          id: entry.id,
          name: entry.name,
          domain: entry.domain,
          summary: entry.summary,
          audience: entry.audience,
          custom,
        }));
      }),
    );

    return result;
  }, dieOnStoreError);

  const addCustom = Effect.fn("Connections.addCustom")(function* (
    actor: Actor,
    input: { name: string; url: string; audience?: "workspace" | "personal" | undefined },
  ) {
    const error = connectorNameError(input.name) ?? connectorUrlError(input.url);

    if (error) return yield* invalid(error);

    // The owner or admin who adds it picks who connects it; personal by default.
    const connector = {
      id: createId(ID_PREFIXES.custom_connector),
      key: connectorKey(input.name),
      name: input.name.trim(),
      mcpUrl: new URL(input.url.trim()).href,
      audience: input.audience ?? "personal",
    };

    // Only owners and admins reach the server check.
    yield* managerOnly(actor, "add");

    if (!(yield* upstreams.checkServer(connector.mcpUrl)))
      return yield* new UpstreamUnavailable({
        message: "That URL isn't an MCP server with sign-in (MCP OAuth). Check the URL.",
      });

    const now = yield* DateTime.nowAsDate;

    const added = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);

        if (!isManager(caller.role))
          return yield* forbidden("Only owners and admins can add a custom connector.");

        if (!(yield* tx.addCustom(caller.workspaceId, connector, caller.userId, now)))
          return yield* invalid("There is already a connector with this name");
      }),
    );

    return { txid: added.txid };
  }, dieOnStoreError);

  const removeCustom = Effect.fn("Connections.removeCustom")(function* (actor: Actor, key: string) {
    const removed = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);

        if (!isManager(caller.role))
          return yield* forbidden("Only owners and admins can remove a custom connector.");

        const connector = (yield* tx.customConnectors(caller.workspaceId)).find(
          (row) => row.key === key,
        );

        if (!connector) return yield* new NotFound({ message: "No such connector" });

        const integration = customIntegrationId(connector.id);

        const gone = (yield* tx.connections(caller.workspaceId)).filter(
          (row) => row.integration === integration,
        );

        yield* tx.removeCustom(caller.workspaceId, key);

        // One transaction, in order.
        for (const row of gone) {
          yield* tx.event(caller.workspaceId, {
            type: "vendor.disconnected",
            subjectId: row.vendorId,
            actorUserId: caller.userId,
            payload: { connectionId: row.id, integration },
          });
        }

        return gone.map((row) => row.id);
      }),
    );

    yield* Effect.forEach(removed.result, (id) => kvDelete(kv, toolsCacheKey(id)), {
      concurrency: "unbounded",
      discard: true,
    });

    return { txid: removed.txid };
  }, dieOnStoreError);

  const logos = Effect.fn("Connections.logos")(function* (actor: Actor) {
    const { result: customs } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);

        return yield* tx.customConnectors(caller.workspaceId);
      }),
    );

    const apps = [
      // The sign-in mailbox (ADR 0041) shows Google's logo.
      { id: "google-mail", domain: "google.com" },
      ...entries,
      ...customs.map(customIntegration),
    ];

    const pairs = yield* Effect.forEach(
      apps,
      Effect.fnUntraced(function* (app) {
        const cached = yield* kvGet(kv, logoKey(app.domain));

        if (cached !== null) return [app.id, cached === "" ? null : cached] as const;

        const url = yield* upstreams.logo(`https://${app.domain}`);

        yield* kvSet(
          kv,
          logoKey(app.domain),
          url ?? "",
          url ? LOGO_TTL_SECONDS : LOGO_MISS_TTL_SECONDS,
        );

        return [app.id, url] as const;
      }),
      { concurrency: "unbounded" },
    );

    return Object.fromEntries(pairs);
  }, dieOnStoreError);

  return { catalog, addCustom, removeCustom, logos };
});
