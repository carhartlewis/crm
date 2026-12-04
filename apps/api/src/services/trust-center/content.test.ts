import { describe, expect, test } from "bun:test";
import type { TrustCenterContent } from "@comp/core/api";
import { Option } from "effect";
import { decodeTrustContent, sameTrustContent, shows } from "./content.ts";

/** The trust center content as published and compared (spec 9.7). */

const live: TrustCenterContent = {
  frameworks: [
    {
      framework_id: "frm_soc2",
      key: "soc2",
      name: "SOC 2",
      controls: [{ control_id: "ctl_iac", scf_id: "IAC-02", name: "Identity" }],
    },
  ],
  subprocessors: [
    {
      vendor_id: "vnd_aws",
      name: "AWS",
      domain: "aws.amazon.com",
      logo: null,
      data_shared: ["customer_data"],
    },
  ],
  policies: [
    {
      policy_id: "pol_ac",
      name: "Access Control Policy",
      published_at: "2026-12-01T00:00:00.000Z",
    },
  ],
};

describe("trust center content", () => {
  test("the same content in another key order is the same site", () => {
    // jsonb gives keys back in its own order.
    const stored = JSON.parse(
      '{"policies":[{"name":"Access Control Policy","policy_id":"pol_ac","published_at":"2026-12-01T00:00:00.000Z"}],"frameworks":[{"key":"soc2","name":"SOC 2","controls":[{"name":"Identity","scf_id":"IAC-02","control_id":"ctl_iac"}],"framework_id":"frm_soc2"}],"subprocessors":[{"logo":null,"name":"AWS","domain":"aws.amazon.com","vendor_id":"vnd_aws","data_shared":["customer_data"]}]}',
    );

    const decoded = Option.getOrNull(decodeTrustContent(stored));

    expect(decoded).not.toBeNull();
    expect(decoded && sameTrustContent(decoded, live)).toBe(true);
  });

  test("a new subprocessor, a lost control or a renamed policy changes the site", () => {
    expect(
      sameTrustContent(live, {
        ...live,
        subprocessors: [
          ...live.subprocessors,
          { vendor_id: "vnd_gh", name: "GitHub", domain: null, logo: null, data_shared: [] },
        ],
      }),
    ).toBe(false);
    expect(
      sameTrustContent(live, {
        ...live,
        frameworks: live.frameworks.map((framework) => ({ ...framework, controls: [] })),
      }),
    ).toBe(false);
    expect(
      sameTrustContent(live, {
        ...live,
        policies: live.policies.map((policy) => ({ ...policy, name: "Access Policy" })),
      }),
    ).toBe(false);
  });

  test("content that does not decode is null", () => {
    expect(Option.isNone(decodeTrustContent({ frameworks: "soc2" }))).toBe(true);
    expect(Option.isNone(decodeTrustContent(null))).toBe(true);
  });

  test("the site shows a claim only under its own framework", () => {
    expect(shows(live, "frm_soc2", "ctl_iac")).toBe(true);
    expect(shows(live, "frm_iso", "ctl_iac")).toBe(false);
    expect(shows(live, "frm_soc2", "ctl_other")).toBe(false);
  });
});
