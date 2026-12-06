import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  backfillVendorLogos as backfill,
  ensureVendorLogo as ensure,
  type VendorLogoDeps,
  type VendorLogoRow,
} from "./vendor-logos.ts";
import type { VendorLogoStoreService } from "./vendor-logos-store.ts";

const ensureVendorLogo = (deps: VendorLogoDeps, workspaceId: string, vendorId: string) =>
  Effect.runPromise(ensure(deps, workspaceId, vendorId));

const backfillVendorLogos = (deps: VendorLogoDeps) => Effect.runPromise(backfill(deps));

function memoryStore(rows: VendorLogoRow[]) {
  const vendors = new Map(rows.map((row) => [row.id, { ...row }]));

  const store: VendorLogoStoreService = {
    vendor: (workspaceId, id) =>
      Effect.sync(() => {
        const row = vendors.get(id);

        return row?.workspaceId === workspaceId ? { ...row } : null;
      }),
    setLogo: (workspaceId, id, domain, logo) =>
      Effect.sync(() => {
        const row = vendors.get(id);

        if (row?.workspaceId === workspaceId && row.domain === domain)
          vendors.set(id, { ...row, logo });
      }),
    missing: (limit) =>
      Effect.sync(() =>
        [...vendors.values()].filter((row) => row.domain && !row.logo).slice(0, limit),
      ),
  };

  return { store, vendors };
}

const stored = (website: string) => `https://blob.example/logos/${new URL(website).host}`;

describe("vendor logos", () => {
  test("a vendor with a domain gets its logo copied into our storage", async () => {
    const { store, vendors } = memoryStore([
      { workspaceId: "ws_1", id: "vnd_slack", domain: "slack.com", logo: null },
    ]);

    const asked: string[] = [];

    await ensureVendorLogo(
      {
        store,
        logo: (website) =>
          Effect.sync(() => {
            asked.push(website);

            return stored(website);
          }),
      },
      "ws_1",
      "vnd_slack",
    );

    expect(asked).toEqual(["https://slack.com"]);
    expect(vendors.get("vnd_slack")?.logo).toBe("https://blob.example/logos/slack.com");
  });

  test("a vendor with a logo, without a domain, or in another workspace is left alone", async () => {
    const { store, vendors } = memoryStore([
      { workspaceId: "ws_1", id: "vnd_has", domain: "granola.ai", logo: "https://blob.example/a" },
      { workspaceId: "ws_1", id: "vnd_none", domain: null, logo: null },
    ]);

    const asked: string[] = [];

    const deps: VendorLogoDeps = {
      store,
      logo: (website) =>
        Effect.sync(() => {
          asked.push(website);

          return stored(website);
        }),
    };

    await ensureVendorLogo(deps, "ws_1", "vnd_has");
    await ensureVendorLogo(deps, "ws_1", "vnd_none");
    await ensureVendorLogo(deps, "ws_2", "vnd_has");

    expect(asked).toEqual([]);
    expect(vendors.get("vnd_has")?.logo).toBe("https://blob.example/a");
  });

  test("a logo found for an old domain is not written over a new one", async () => {
    const { store, vendors } = memoryStore([
      { workspaceId: "ws_1", id: "vnd_1", domain: "old.example", logo: null },
    ]);

    await ensureVendorLogo(
      {
        store,
        logo: (website) =>
          Effect.sync(() => {
            const row = vendors.get("vnd_1");

            if (row) vendors.set("vnd_1", { ...row, domain: "new.example" });

            return stored(website);
          }),
      },
      "ws_1",
      "vnd_1",
    );

    expect(vendors.get("vnd_1")?.logo).toBeNull();
  });

  test("no logo found, or a failing source, leaves initials and never throws", async () => {
    const { store, vendors } = memoryStore([
      { workspaceId: "ws_1", id: "vnd_1", domain: "superhuman.com", logo: null },
    ]);

    await ensureVendorLogo({ store, logo: () => Effect.succeed(null) }, "ws_1", "vnd_1");
    await ensureVendorLogo({ store, logo: () => Effect.fail(new Error("down")) }, "ws_1", "vnd_1");

    expect(vendors.get("vnd_1")?.logo).toBeNull();
  });

  test("the backfill gives every vendor with a domain and no logo its logo, once", async () => {
    const { store, vendors } = memoryStore([
      { workspaceId: "ws_1", id: "vnd_granola", domain: "granola.ai", logo: null },
      { workspaceId: "ws_2", id: "vnd_superhuman", domain: "superhuman.com", logo: null },
      { workspaceId: "ws_2", id: "vnd_plain", domain: null, logo: null },
    ]);

    const asked: string[] = [];

    const deps: VendorLogoDeps = {
      store,
      logo: (website) =>
        Effect.sync(() => {
          asked.push(website);

          return stored(website);
        }),
    };

    await backfillVendorLogos(deps);
    await backfillVendorLogos(deps);

    expect(asked).toEqual(["https://granola.ai", "https://superhuman.com"]);
    expect(vendors.get("vnd_superhuman")?.logo).toBe("https://blob.example/logos/superhuman.com");
  });
});
