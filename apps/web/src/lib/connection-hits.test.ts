import { describe, expect, test } from "bun:test";
import { rankSearch } from "@comp/ui/lib/search-rank";
import { catalogOf, connectionHits } from "./connections.ts";

const hits = connectionHits(
  catalogOf([]),
  [
    { integration: "granola", user_id: "usr_me" },
    // Another member's connection is theirs alone: never "connected" for the viewer.
    { integration: "stripe", user_id: "usr_other" },
  ],
  "usr_me",
);

const byId = (id: string) => hits.find((hit) => hit.id === id);

describe("⌘K connections", () => {
  test("lists every app, connected or not", () => {
    expect(byId("granola")?.connected).toBe(true);
    expect(byId("stripe")?.connected).toBe(false);
  });

  test("an app not connected opens Discover, filtered to it", () => {
    expect(byId("stripe")?.href).toBe("/settings/connections?view=discover&q=Stripe");
  });

  test("a connected app opens Yours, filtered to it", () => {
    expect(byId("granola")?.href).toBe("/settings/connections?view=yours&q=Granola");
  });

  test("a personal custom connector is listed by its `custom:<id>` integration", () => {
    const acme = {
      id: "cco_1",
      workspace_id: "ws",
      key: "acme",
      name: "Acme",
      mcp_url: "https://mcp.acme.dev/mcp",
      audience: "personal",
      added_by_id: null,
      created_at: "2026-11-01T00:00:00Z",
    };

    const custom = catalogOf([acme]).find((entry) => entry.custom);

    expect(custom?.id).toBe("custom:cco_1");
    expect(custom?.domain).toBe("acme.dev");
    // A workspace connector connects on its vendor, not in Personal settings.
    expect(catalogOf([{ ...acme, audience: "workspace" }]).some((entry) => entry.custom)).toBe(
      false,
    );
  });

  test("searching an app's name finds it first", () => {
    const searchable = hits.map((hit) =>
      Object.assign({ label: hit.name, section: "Connections" }, hit),
    );

    expect(rankSearch(searchable, "stripe")[0]?.item.id).toBe("stripe");
  });
});
