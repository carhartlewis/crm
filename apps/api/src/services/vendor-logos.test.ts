import { describe, expect, test } from "bun:test";
import {
  backfillVendorLogos,
  ensureVendorLogo,
  type VendorLogoRow,
  type VendorLogoStore,
} from "./vendor-logos.ts";

/** Vendors in memory, keyed by id, with the same rules as the Postgres store. */
function memoryStore(rows: VendorLogoRow[]) {
  const vendors = new Map(rows.map((row) => [row.id, { ...row }]));

  const store: VendorLogoStore = {
    vendor: async (workspaceId, id) => {
      const row = vendors.get(id);

      return row && row.workspaceId === workspaceId ? row : null;
    },
    setLogo: async (workspaceId, id, domain, logo) => {
      const row = vendors.get(id);

      if (row && row.workspaceId === workspaceId && row.domain === domain) {
        vendors.set(id, { ...row, logo });
      }
    },
    missing: async (limit) =>
      [...vendors.values()].filter((row) => row.domain && !row.logo).slice(0, limit),
  };

  return { store, vendors };
}

/** A logo source that copies `https://<domain>` to our storage, or finds none for `unknown`. */
function logoSource() {
  const asked: string[] = [];

  const logo = async (website: string) => {
    asked.push(website);

    return website.includes("unknown")
      ? null
      : `https://storage.test/logos/${new URL(website).host}`;
  };

  return { logo, asked };
}

const slack: VendorLogoRow = {
  workspaceId: "ws_1",
  id: "vnd_slack",
  domain: "slack.com",
  logo: null,
};

describe("ensureVendorLogo", () => {
  test("copies the logo of a vendor's domain into storage and saves it on the vendor", async () => {
    const { store, vendors } = memoryStore([slack]);
    const { logo, asked } = logoSource();

    await ensureVendorLogo({ store, logo }, "ws_1", "vnd_slack");

    expect(asked).toEqual(["https://slack.com"]);
    expect(vendors.get("vnd_slack")?.logo).toBe("https://storage.test/logos/slack.com");
  });

  test("leaves a vendor without a domain, or with a logo already, alone", async () => {
    const { store, vendors } = memoryStore([
      { workspaceId: "ws_1", id: "vnd_none", domain: null, logo: null },
      { ...slack, logo: "https://storage.test/logos/kept" },
    ]);

    const { logo, asked } = logoSource();

    await ensureVendorLogo({ store, logo }, "ws_1", "vnd_none");
    await ensureVendorLogo({ store, logo }, "ws_1", "vnd_slack");

    expect(asked).toEqual([]);
    expect(vendors.get("vnd_slack")?.logo).toBe("https://storage.test/logos/kept");
  });

  test("never reaches another workspace's vendor", async () => {
    const { store, vendors } = memoryStore([slack]);
    const { logo, asked } = logoSource();

    await ensureVendorLogo({ store, logo }, "ws_2", "vnd_slack");

    expect(asked).toEqual([]);
    expect(vendors.get("vnd_slack")?.logo).toBeNull();
  });

  test("keeps the initials when no logo is found or the source fails", async () => {
    const { store, vendors } = memoryStore([
      { workspaceId: "ws_1", id: "vnd_unknown", domain: "unknown.test", logo: null },
      slack,
    ]);

    await ensureVendorLogo({ store, logo: logoSource().logo }, "ws_1", "vnd_unknown");

    await ensureVendorLogo(
      {
        store,
        logo: async () => {
          throw new Error("context.dev is down");
        },
      },
      "ws_1",
      "vnd_slack",
    );

    expect(vendors.get("vnd_unknown")?.logo).toBeNull();
    expect(vendors.get("vnd_slack")?.logo).toBeNull();
  });

  test("writes nothing when the domain changed while the logo was copied", async () => {
    const { store, vendors } = memoryStore([slack]);

    const logo = async () => {
      vendors.set("vnd_slack", { ...slack, domain: "slack-gov.com" });

      return "https://storage.test/logos/slack.com";
    };

    await ensureVendorLogo({ store, logo }, "ws_1", "vnd_slack");

    expect(vendors.get("vnd_slack")).toEqual({ ...slack, domain: "slack-gov.com" });
  });
});

describe("backfillVendorLogos", () => {
  test("gives every vendor with a domain and no logo its logo, once, one at a time", async () => {
    const { store, vendors } = memoryStore([
      { workspaceId: "ws_1", id: "vnd_granola", domain: "granola.ai", logo: null },
      { workspaceId: "ws_2", id: "vnd_superhuman", domain: "superhuman.com", logo: null },
      { workspaceId: "ws_1", id: "vnd_none", domain: null, logo: null },
    ]);

    const { logo, asked } = logoSource();

    await backfillVendorLogos({ store, logo });

    expect(asked).toEqual(["https://granola.ai", "https://superhuman.com"]);
    expect(vendors.get("vnd_granola")?.logo).toBe("https://storage.test/logos/granola.ai");
    expect(vendors.get("vnd_superhuman")?.logo).toBe("https://storage.test/logos/superhuman.com");
    expect(vendors.get("vnd_none")?.logo).toBeNull();
  });

  test("never throws when the vendors can't be read", async () => {
    const { logo, asked } = logoSource();

    const store: VendorLogoStore = {
      vendor: async () => null,
      setLogo: async () => undefined,
      missing: async () => {
        throw new Error("database is down");
      },
    };

    await backfillVendorLogos({ store, logo });

    expect(asked).toEqual([]);
  });
});
