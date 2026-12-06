import { describe, expect, test } from "bun:test";
import { findingLinkText, LINK_ON_EVENTS } from "@comp/compliance/adapters";
import {
  type CandidateControl,
  LINK_FROM,
  linkCacheKey,
  linkQuestions,
  MAX_CANDIDATES,
  picksOf,
  rankCandidates,
} from "./candidates.ts";
import { makeControlLink } from "./control-link.ts";

const control = (id: string, name: string, description: string): CandidateControl => ({
  id,
  name,
  description,
  evidence: [],
});

describe("candidate ranking (9.1.6 step 1)", () => {
  const catalog = [
    control("DCH-01", "Data Protection", "Protect storage buckets from public access."),
    control("NET-03", "Boundary Protection", "Monitor public network access to systems."),
    control("HRS-05", "Personnel Screening", "Screen people before they join."),
    control("CRY-05", "Encryption of Data at Rest", "Encrypt data in storage."),
  ];

  test("controls rank by the words they share with the check, best first", () => {
    const ranked = rankCandidates(
      "S3 bucket public access block | s3 bucket public access block",
      catalog,
    );

    expect(ranked.map((candidate) => candidate.id)).toEqual(["DCH-01", "NET-03"]);
  });

  test("short words and controls with no shared word are left out; ties sort by id", () => {
    expect(rankCandidates("an s3 it", catalog)).toEqual([]);
    expect(rankCandidates("public", catalog).map((candidate) => candidate.id)).toEqual([
      "DCH-01",
      "NET-03",
    ]);
  });

  test("at most 8 candidates from all controls", () => {
    const many = Array.from({ length: 20 }, (_, index) =>
      control(`AAA-${String(index).padStart(2, "0")}`, "Logging", "Central logging of events."),
    );

    expect(rankCandidates("logging events", many)).toHaveLength(MAX_CANDIDATES);
  });

  test("Jev reads the check, not the account or the resource", () => {
    const text = findingLinkText({
      finding: {
        id: "vfd_1",
        provider: "aws",
        accountKey: "123456789012",
        region: "us-east-1",
        checkId: "s3_bucket_public_access_block",
        checkTitle: "S3 bucket public access block",
        service: "s3",
        resourceId: "arn:aws:s3:::payroll",
        resourceKind: "AwsS3Bucket",
        severity: "critical",
        status: "open",
        resolvedBy: null,
        suppressed: false,
        verifiedAbsent: false,
        verifiedAt: null,
        verifiedScanId: null,
        fixAppliedAt: null,
        firstFoundAt: new Date(0),
      },
      acceptance: null,
    });

    expect(text).not.toContain("payroll");
    expect(rankCandidates(text, catalog)[0]?.id).toBe("DCH-01");
  });
});

describe("Jev's question and answer (9.1.6 step 2)", () => {
  const candidates: CandidateControl[] = [
    {
      ...control("DCH-01", "Data Protection", ""),
      evidence: [
        { id: "E-DCH-01", artifact: "Bucket policies" },
        { id: "E-DCH-02", artifact: "Data inventory" },
      ],
    },
    control("NET-03", "Boundary Protection", ""),
    control("CRY-05", "Encryption", ""),
    control("IAC-02", "Identity", ""),
  ];

  test("one link question per candidate, and an item question when it has items", () => {
    const questions = linkQuestions(candidates);

    expect(Object.keys(questions).toSorted()).toEqual([
      "item_c0",
      "link_c0",
      "link_c1",
      "link_c2",
      "link_c3",
    ]);
    expect(questions["item_c0"]).toMatchObject({
      type: "choice",
      criteria: { e0: "Bucket policies", e1: "Data inventory" },
    });
  });

  test("up to 3 controls at 0.6 or more, each with the item Jev picked", () => {
    const picks = picksOf(candidates, {
      link_c0: { type: "boolean", probability: 0.92 },
      item_c0: { type: "choice", choice: "e1", probability: 0.7 },
      link_c1: { type: "boolean", probability: LINK_FROM },
      link_c2: { type: "boolean", probability: 0.59 },
      link_c3: { type: "boolean", probability: 0.8 },
    });

    expect(picks).toEqual([
      { scfControlId: "DCH-01", confidence: 0.92, evidenceCode: "E-DCH-02" },
      { scfControlId: "IAC-02", confidence: 0.8, evidenceCode: null },
      { scfControlId: "NET-03", confidence: 0.6, evidenceCode: null },
    ]);
  });

  test("none picks no item; more than 3 keeps the 3 surest", () => {
    const answers = {
      link_c0: { type: "boolean", probability: 0.7 },
      item_c0: { type: "choice", choice: "none", probability: 0.9 },
      link_c1: { type: "boolean", probability: 0.9 },
      link_c2: { type: "boolean", probability: 0.8 },
      link_c3: { type: "boolean", probability: 0.75 },
    };

    expect(picksOf(candidates, answers).map((pick) => pick.scfControlId)).toEqual([
      "NET-03",
      "CRY-05",
      "IAC-02",
    ]);
  });

  test("the cache key names the release, the kind and the check, and no workspace", () => {
    expect(linkCacheKey("scf-2026.3-strm-2026.3-r2", "vendor_finding", "aws:iam_root_mfa")).toBe(
      "jev:link:scf-2026.3-strm-2026.3-r2:vendor_finding:aws:iam_root_mfa",
    );
  });

  test("the listener's events are the adapters' linkOn events", () => {
    const listener = makeControlLink({
      // SAFETY: never reached; the listener only reads the database in `prepare`.
      db: {} as never,
      jev: null,
      cache: { get: async () => null, set: async () => {} },
    });

    expect(listener.id).toBe("control-link");
    expect(listener.events).toEqual(LINK_ON_EVENTS);
    expect(listener.emits).toEqual(["control_signal.changed"]);
  });
});
