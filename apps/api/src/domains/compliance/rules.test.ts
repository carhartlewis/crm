import { describe, expect, test } from "bun:test";
import { frameworkByKey, type SupportedFramework } from "@comp/compliance/frameworks";
import { personEmail } from "../people/people.ts";
import { integrationOfDomain, vendorDomain } from "../vendors/vendors.ts";
import { adoptedProfiles, evidenceRows, requirementRows } from "./adoption.ts";
import { Refusal, strongestRole } from "./context.ts";
import { complianceFileType, decodeComplianceFile, fileKey } from "./files.ts";

function known(key: string): SupportedFramework {
  const framework = frameworkByKey(key);

  if (!framework) throw new Error(`No framework ${key}`);

  return framework;
}

const soc2 = known("soc2");
const iso = known("iso27001");

const base64 = (text: string) => new TextEncoder().encode(text).toBase64();

describe("compliance files (spec 12)", () => {
  test("only PDF, PNG, JPEG, CSV and text whose bytes match the name are kept", () => {
    const pdf = new TextEncoder().encode("%PDF-1.7\n…");
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

    expect(complianceFileType(pdf, "report.pdf")).toBe("application/pdf");
    expect(complianceFileType(pdf, "report.png")).toBeNull();
    expect(complianceFileType(png, "screen.PNG")).toBe("image/png");
    expect(complianceFileType(new TextEncoder().encode("a,b\n1,2"), "users.csv")).toBe("text/csv");
    expect(complianceFileType(new TextEncoder().encode("<svg/>"), "logo.svg")).toBeNull();
    expect(complianceFileType(new TextEncoder().encode("<html>"), "page.html")).toBeNull();
    expect(complianceFileType(new Uint8Array([0, 1, 2]), "notes.txt")).toBeNull();
  });

  test("a file decodes from base64 or is refused with a reason", () => {
    expect(decodeComplianceFile({ filename: "a.txt", data: base64("hello") })).toMatchObject({
      ok: true,
      file: { contentType: "text/plain" },
    });
    expect(decodeComplianceFile({ filename: "a.txt", data: "" })).toEqual({
      ok: false,
      message: "The file is empty.",
    });
    expect(decodeComplianceFile({ filename: "a.exe", data: base64("MZ") }).ok).toBe(false);
  });

  test("files live under the workspace, never under the public prefix", () => {
    expect(fileKey("ws_1", "evidence", "prf_1")).toBe("workspaces/ws_1/evidence/prf_1");
  });
});

describe("adoption (spec 6.6)", () => {
  const catalog = [
    { code: "CC6.1", sort: 2, mapped: true },
    { code: "CC6.1-POF1", sort: 3, mapped: true },
    { code: "A1.2", sort: 4, mapped: true },
    { code: "PI1.1", sort: 5, mapped: true },
    { code: "P1.1", sort: 6, mapped: true },
    { code: "CC9.9", sort: 7, mapped: false },
  ].map((row) => ({
    id: `general-aicpa-tsc-2017:${row.code}`,
    frameworkId: "general-aicpa-tsc-2017",
    sourceId: row.code,
    name: row.code,
    text: null,
    sort: row.sort,
    mapped: row.mapped,
  }));

  test("SOC 2 scores mapped criteria of its profiles; points of focus hang under them", () => {
    const security = requirementRows(soc2, catalog, ["security"]);

    expect(security.filter((row) => row.scored).map((row) => row.code)).toEqual(["CC6.1"]);
    expect(security.find((row) => row.code === "CC6.1-POF1")?.parentCode).toBe("CC6.1");

    const more = requirementRows(soc2, catalog, ["security", "processing_integrity"]);

    // `PI1` is processing integrity, not privacy (`P`).
    expect(more.filter((row) => row.scored).map((row) => row.code)).toEqual(["CC6.1", "PI1.1"]);
  });

  test("ISO 27001 copies both documents, Annex A with its prefix, and scores leaves", () => {
    const rows = requirementRows(
      iso,
      [
        ["general-iso-27001-2022", "4.2", 1],
        ["general-iso-27001-2022", "4.2(a)", 2],
        ["general-iso-27002-2022", "5.15", 1],
      ].map(([fdi, code, sort]) => ({
        id: `${fdi}:${code}`,
        frameworkId: String(fdi),
        sourceId: String(code),
        name: null,
        text: null,
        sort: Number(sort),
        mapped: true,
      })),
      [],
    );

    expect(rows.map((row) => [row.code, row.parentCode, row.scored])).toEqual([
      ["4.2", null, false],
      ["4.2(a)", "4.2", true],
      ["A.5.15", null, true],
    ]);
  });

  test("profiles: SOC 2 always keeps security; other frameworks refuse them", () => {
    expect(adoptedProfiles(soc2, undefined)).toEqual(["security"]);
    expect(adoptedProfiles(soc2, ["privacy"])).toEqual(["security", "privacy"]);
    expect(adoptedProfiles(iso, ["privacy"])).toBeNull();
    expect(adoptedProfiles(iso, undefined)).toEqual([]);
  });

  test("evidence: ERL items of the controls, the shortest cadence, and an ATT item otherwise", () => {
    const controls = [
      {
        id: "ctl_a",
        scfId: "GOV-02",
        name: "Policies",
        description: "",
        question: null,
        cadence: "quarterly",
      },
      {
        id: "ctl_b",
        scfId: "GOV-03",
        name: "Review",
        description: "",
        question: null,
        cadence: "annual",
      },
      {
        id: "ctl_c",
        scfId: "IAC-02",
        name: "Identify",
        description: "d",
        question: "Who?",
        cadence: "annual",
      },
    ];

    const rows = evidenceRows(
      controls,
      [{ id: "E-GOV-01", artifact: "Policy set", description: "All policies." }],
      [
        { erlId: "E-GOV-01", scfId: "GOV-02" },
        { erlId: "E-GOV-01", scfId: "GOV-03" },
      ],
    );

    expect(rows).toEqual([
      {
        code: "E-GOV-01",
        name: "Policy set",
        description: "All policies.",
        frequency: "quarterly",
        controlIds: ["ctl_a", "ctl_b"],
      },
      {
        code: "ATT-IAC-02",
        name: "IAC-02 Identify attestation",
        description: "Who?",
        frequency: "yearly",
        controlIds: ["ctl_c"],
      },
    ]);
  });
});

/** What a rule refuses with: the error's message, or "none" when it passes. */
function refused(rule: () => string | null | undefined) {
  try {
    rule();
  } catch (error) {
    return error instanceof Refusal ? error.error.message : "a defect";
  }

  return "none";
}

describe("record rules", () => {
  test("a vendor's domain is a bare host, and it names its catalog integration", () => {
    expect(vendorDomain("https://www.Okta.com/pricing")).toBe("okta.com");
    expect(vendorDomain(" ")).toBeNull();
    expect(refused(() => vendorDomain("not a domain"))).toBe(
      "Website: Enter a valid domain, like acme.com.",
    );
    expect(integrationOfDomain("acme-unknown.example", [])).toBeNull();
    expect(integrationOfDomain("granola.ai", [])).toBe("granola");
  });

  test("a vendor's integration is a catalog entry or custom connector whose domain equals its own", () => {
    const connectors = [{ key: "acme-tools", mcpUrl: "https://www.acme.example/mcp" }];

    expect(integrationOfDomain("acme.example", connectors)).toBe("acme-tools");
    expect(integrationOfDomain("eu.acme.example", connectors)).toBeNull();
    expect(integrationOfDomain("app.granola.ai", connectors)).toBeNull();
    expect(integrationOfDomain(null, connectors)).toBeNull();
  });

  test("a person's email is stored lower case", () => {
    expect(personEmail(" Pat@Example.COM ")).toBe("pat@example.com");
    expect(refused(() => personEmail("pat"))).toBe("Email: Enter a valid email.");
    expect(refused(() => personEmail(" "))).toBe("Email: Enter an email.");
    // The API and the editors share one rule (spec 4.11): 254 characters at most.
    expect(refused(() => personEmail(`${"a".repeat(250)}@x.io`))).toBe(
      "Email: Enter a valid email.",
    );
  });
});

test("a combined role counts as its strongest", () => {
  expect(strongestRole("member,admin")).toBe("admin");
  expect(strongestRole("admin, owner")).toBe("owner");
  expect(strongestRole("member")).toBe("member");
  expect(strongestRole("auditor")).toBe("member");
});
