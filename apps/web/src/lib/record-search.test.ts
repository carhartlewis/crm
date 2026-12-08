import { describe, expect, test } from "bun:test";
import { rankSearch } from "@comp/ui/lib/search-rank";
import type { Control, Device, Framework, PentestFinding, PentestRun } from "./compliance/rows.ts";
import { newPerson } from "./compliance/people.ts";
import { newPolicy } from "./compliance/policies.ts";
import { newRisk } from "./compliance/risks.ts";
import { newTask } from "./compliance/tasks.ts";
import { newVendor } from "./compliance/vendors.ts";
import { RECORD_KINDS } from "./records.ts";
import { controlByScfId, type RecordHit, recordHits, vendorHit } from "./record-search.ts";

const ada = newPerson("ws_a", {
  name: "Ada Park",
  email: "Ada@Example.com",
  title: "Staff engineer",
  department: "Platform",
  manager_person_id: null,
  employment: "employee",
  started_at: null,
});

const lewis = {
  ...newPerson("ws_a", {
    name: "Lewis Carhart",
    email: "lewis@example.com",
    title: null,
    department: null,
    manager_person_id: null,
    employment: "employee",
    started_at: null,
  }),
  user_id: "usr_lewis",
};

const aws = newVendor("ws_a", {
  name: "Amazon Web Services",
  domain: "aws.amazon.com",
  criticality: "critical",
  owner_user_id: null,
  data_shared: [],
  is_subprocessor: true,
});

const control = (scf_id: string, name: string, in_scope = true): Control => ({
  id: `ctl_${scf_id}`,
  workspace_id: "ws_a",
  source: "catalog",
  release_id: "rel",
  scf_id,
  domain_code: scf_id.split("-")[0] ?? "",
  name,
  weight: 10,
  cadence: null,
  edited_at: null,
  status: "not_started",
  not_applicable_reason: null,
  owner_user_id: null,
  notes: null,
  in_scope,
  state: "incomplete",
  evidence_status: "none",
  evidence_due_at: null,
  open_signals: 0,
  blocking_signals: 0,
  accepted_until: null,
  state_changed_at: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
});

const soc2: Framework = {
  id: "frm_soc2",
  workspace_id: "ws_a",
  source: "catalog",
  release_id: "rel",
  key: "soc2",
  fdis: ["general-aicpa-tsc-2017"],
  name: "SOC 2",
  description: null,
  score_unit: "criterion",
  profiles: ["security"],
  status: "active",
  sort: 0,
  adopted_by_id: null,
  adopted_at: "2026-12-01T00:00:00Z",
  archived_at: null,
};

const run: PentestRun = {
  id: "ptr_1",
  workspace_id: "ws_a",
  target: "https://app.example.com",
  trigger: "manual",
  retest_of_finding_id: null,
  status: "completed",
  requested_by_id: null,
  current_step: null,
  critical: 1,
  high: 0,
  medium: 0,
  low: 0,
  info: 0,
  leased_until: null,
  cancel_requested_at: null,
  error_code: null,
  error: null,
  created_at: "2026-12-01T00:00:00Z",
  started_at: "2026-12-01T00:01:00Z",
  finished_at: "2026-12-01T01:00:00Z",
  updated_at: "2026-12-01T01:00:00Z",
};

const finding: PentestFinding = {
  id: "ptf_1",
  workspace_id: "ws_a",
  target: "https://app.example.com",
  fingerprint: "fp",
  first_run_id: "ptr_1",
  last_run_id: "ptr_1",
  title: "SQL injection in the search API",
  severity: "critical",
  status: "open",
  resolved_by: null,
  resolved_by_run_id: null,
  resolved_at: null,
  cvss: 9.8,
  cwe: "CWE-89",
  endpoint: "/api/search",
  method: "GET",
  summary: "The q parameter reaches SQL unescaped.",
  impact: null,
  remediation: null,
  risk_id: null,
  first_seen_at: "2026-12-01T00:30:00Z",
  last_seen_at: "2026-12-01T00:30:00Z",
  created_at: "2026-12-01T00:30:00Z",
  updated_at: "2026-12-01T00:30:00Z",
};

const device = (id: string, name: string, removed_at: string | null = null): Device => ({
  id,
  workspace_id: "ws_a",
  person_id: ada.id,
  device_key: `key_${id}`,
  name,
  hostname: `${id}.local`,
  platform: "macos",
  os_version: "15.4",
  hardware_model: "MacBookPro18,3",
  serial_number: `SN-${id.toUpperCase()}`,
  agent_version: "1.0.0",
  status: "fail",
  checks: {},
  last_run_id: null,
  last_check_in_at: "2026-12-01T00:00:00Z",
  token_issued_at: "2026-12-01T00:00:00Z",
  previous_token_expires_at: null,
  removed_at,
  removed_by_id: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
});

const controls = [
  control("IAC-02", "Identification & authentication for organizational users"),
  control("CRY-09", "Cryptographic key management", false),
  // A custom control (ADR 0067): its code is in `scf_id`, with no release.
  {
    ...control("NW-SEG-1", "Quarterly network segmentation review"),
    source: "custom",
    release_id: null,
    domain_code: "CUSTOM",
  },
];

const acme: Framework = {
  ...soc2,
  id: "frm_acme",
  source: "custom",
  release_id: null,
  key: "custom-acme-security-standard",
  fdis: [],
  name: "Acme security standard",
  description: "What Acme asks of its suppliers.",
  score_unit: "leaf",
  profiles: [],
};

const task = (title: string) =>
  newTask("ws_a", "usr", { title, description: null, assignee_user_id: null, due_at: null });

const backgroundCheck = {
  ...task("Run a background check for Lewis Carhart"),
  person_id: lewis.id,
};

const awsReview = { ...task("Review Amazon Web Services' SOC 2 report"), vendor_id: aws.id };

const images = new Map([["usr_lewis", "https://storage.test/users/usr_lewis/avatar"]]);

const hits: readonly RecordHit[] = recordHits({
  tasks: [task("Rotate the root keys"), backgroundCheck, awsReview],
  people: [ada, lewis],
  policies: [
    newPolicy("ws_a", {
      name: "Access control policy",
      owner_user_id: null,
      approver_user_id: null,
      review_frequency: "yearly",
    }),
  ],
  vendors: [aws],
  risks: [
    newRisk("ws_a", {
      title: "Stolen laptop",
      description: null,
      scf_risk_id: "R-AC-4",
      owner_user_id: null,
      inherent_likelihood: 2,
      inherent_impact: 4,
    }),
  ],
  frameworks: [
    soc2,
    acme,
    { ...soc2, id: "frm_old", key: "gdpr", name: "GDPR", status: "archived" },
  ],
  controls,
  pentestRuns: [run],
  pentestFindings: [finding],
  devices: [
    device("dev_1", "Studio laptop"),
    device("dev_2", "Old desktop", "2026-12-02T00:00:00Z"),
  ],
  imageOf: (person) => (person.user_id ? (images.get(person.user_id) ?? null) : null),
});

const hitOf = (kind: string, id: string) => hits.find((one) => one.kind === kind && one.id === id);

const searchable = hits.map((hit) => Object.assign({ section: hit.kind }, hit));

/** What ⌘K would list first for `query`, ranked as the palette ranks it. */
const found = (query: string) =>
  rankSearch(searchable, query).map(({ item }) => `${item.kind}:${item.label}`);

describe("⌘K record search", () => {
  test("every record kind has a source", () => {
    expect(new Set(hits.map((hit) => hit.kind))).toEqual(new Set(RECORD_KINDS));
  });

  test("finds each kind by its name", () => {
    expect(found("rotate root")[0]).toBe("task:Rotate the root keys");
    expect(found("ada park")[0]).toBe("person:Ada Park");
    expect(found("access control policy")[0]).toBe("policy:Access control policy");
    expect(found("amazon")[0]).toBe("vendor:Amazon Web Services");
    expect(found("stolen laptop")[0]).toBe("risk:Stolen laptop");
    expect(found("soc 2")[0]).toBe("framework:SOC 2");
  });

  test("finds people by email or department, vendors by domain, risks by SCF risk", () => {
    expect(found("ada@example.com")).toContain("person:Ada Park");
    expect(found("platform")).toEqual(["person:Ada Park"]);
    expect(found("aws.amazon.com")).toContain("vendor:Amazon Web Services");
    expect(found("R-AC-4")).toContain("risk:Stolen laptop");
  });

  test("finds in-scope controls by SCF id; archived frameworks and out-of-scope controls stay out", () => {
    expect(found("IAC-02")[0]).toStartWith("control:IAC-02");
    expect(found("CRY-09")).toEqual([]);
    expect(found("gdpr")).toEqual([]);
  });

  test("finds a custom framework by its name and a custom control by its code (ADR 0067)", () => {
    expect(found("acme security")[0]).toBe("framework:Acme security standard");
    expect(found("NW-SEG-1")[0]).toBe("control:NW-SEG-1 Quarterly network segmentation review");
  });

  test("an exact code picks its control only when a framework maps it", () => {
    expect(controlByScfId(controls, " iac-02 ")?.scf_id).toBe("IAC-02");
    expect(controlByScfId(controls, "nw-seg-1")?.source).toBe("custom");
    expect(controlByScfId(controls, "CRY-09")).toBeUndefined();
    expect(controlByScfId(controls, "IAC")).toBeUndefined();
  });

  test("finds pentest runs by their app and findings by title, CWE or endpoint", () => {
    expect(found("pentest app.example.com")[0]).toBe("pentest:Pentest of app.example.com");
    expect(found("sql injection")[0]).toBe("pentest_finding:SQL injection in the search API");
    expect(found("CWE-89")).toContain("pentest_finding:SQL injection in the search API");
    expect(found("/api/search")).toContain("pentest_finding:SQL injection in the search API");
  });

  test("finds enrolled devices by name, hostname, serial or person; removed ones stay out", () => {
    expect(found("studio laptop")[0]).toBe("device:Studio laptop");
    expect(found("dev_1.local")).toContain("device:Studio laptop");
    expect(found("SN-DEV_1")).toContain("device:Studio laptop");
    expect(found("ada park")).toContain("device:Studio laptop");
    expect(found("old desktop")).not.toContain("device:Old desktop");
  });

  test("a vendor leads with its logo, or its initials until it has one", () => {
    expect(vendorHit(aws).mark).toEqual({ kind: "vendor", name: aws.name, logo: null });

    const withLogo = { ...aws, logo: "https://storage.test/logos/aws.amazon.com" };

    expect(vendorHit(withLogo).mark).toEqual({
      kind: "vendor",
      name: aws.name,
      logo: "https://storage.test/logos/aws.amazon.com",
    });
  });

  test("a person leads with their member account's picture, or initials when not a member", () => {
    expect(hitOf("person", lewis.id)?.mark).toEqual({
      kind: "person",
      name: "Lewis Carhart",
      image: "https://storage.test/users/usr_lewis/avatar",
    });

    expect(hitOf("person", ada.id)?.mark).toEqual({
      kind: "person",
      name: "Ada Park",
      image: null,
    });
  });

  test("a task links the person or vendor it is about, with their avatar or logo, for chips", () => {
    expect(hitOf("task", backgroundCheck.id)?.links).toEqual([
      {
        kind: "person",
        id: lewis.id,
        name: "Lewis Carhart",
        mark: {
          kind: "person",
          name: "Lewis Carhart",
          image: "https://storage.test/users/usr_lewis/avatar",
        },
      },
    ]);

    expect(hitOf("task", awsReview.id)?.links.map((link) => link.id)).toEqual([aws.id]);
    expect(found("lewis")).toContain("task:Run a background check for Lewis Carhart");
  });

  test("a record opens its own sheet; a device opens over its person's Devices tab", () => {
    expect(hitOf("task", backgroundCheck.id)?.sheets).toEqual([
      { kind: "task", id: backgroundCheck.id, tab: "overview" },
    ]);

    expect(hitOf("device", "dev_1")?.sheets).toEqual([
      { kind: "person", id: ada.id, tab: "devices" },
      { kind: "device", id: "dev_1", tab: "overview" },
    ]);
  });
});
