import { describe, expect, test } from "bun:test";
import { chatRecords, mentionableRecords } from "./chat-records.ts";
import type { Control, Evidence } from "./compliance/rows.ts";
import type { RecordHit } from "./record-search.ts";

const control = (id: string, scf_id: string, in_scope: boolean) =>
  // SAFETY: only the fields `chatRecords` reads matter to these tests.
  ({ id, scf_id, name: "Role Membership", in_scope }) as Control;

const hit = (kind: RecordHit["kind"], id: string, label: string): RecordHit => ({
  kind,
  id,
  label,
  keywords: [],
  mark: null,
  links: [],
  sheets: [{ kind: "task", id, tab: "overview" }],
});

// SAFETY: only the fields `chatRecords` reads matter to these tests.
const item = { id: "evd_1", code: "E-IAC-08", name: "User list" } as Evidence;

describe("chatRecords", () => {
  test("controls go by their SCF id; pentest runs get no chip", () => {
    const records = chatRecords({
      hits: [
        hit("control", "ctl_1", "IAC-08 Role Membership"),
        hit("pentest", "pen_1", "Full test"),
      ],
      controls: [control("ctl_1", "IAC-08", true)],
      evidence: [],
      evidenceControls: [],
    });

    expect(records.map((record) => [record.kind, record.names, record.label])).toEqual([
      ["control", ["IAC-08 (Role Membership)", "IAC-08 Role Membership", "IAC-08"], undefined],
    ]);
  });

  test("a custom control goes by its code, as an SCF control goes by its id (ADR 0067)", () => {
    const records = chatRecords({
      hits: [hit("control", "ctl_2", "NW-SEG-1 Role Membership")],
      controls: [control("ctl_2", "NW-SEG-1", true)],
      evidence: [],
      evidenceControls: [],
    });

    expect(records.map((record) => record.names)).toEqual([
      ["NW-SEG-1 (Role Membership)", "NW-SEG-1 Role Membership", "NW-SEG-1"],
    ]);
  });

  test("evidence opens the Evidence tab of the first in-scope control it proves, or gets no chip", () => {
    const rows = {
      hits: [],
      controls: [control("ctl_out", "IAC-01", false), control("ctl_in", "IAC-08", true)],
      evidence: [item, { ...item, id: "evd_lone" }],
      evidenceControls: [
        { workspace_id: "ws", evidence_id: "evd_1", control_id: "ctl_out" },
        { workspace_id: "ws", evidence_id: "evd_1", control_id: "ctl_in" },
      ],
    };

    const records = chatRecords(rows);

    expect(records).toHaveLength(1);
    expect(records[0]?.sheets).toEqual([{ kind: "control", id: "ctl_in", tab: "evidence" }]);
    expect(mentionableRecords(records).map((record) => record.name)).toEqual([
      "E-IAC-08 (User list)",
      "User list (E-IAC-08)",
      "E-IAC-08: User list",
      "E-IAC-08 — User list",
      "E-IAC-08 – User list",
      "E-IAC-08 - User list",
      "E-IAC-08 User list",
      "E-IAC-08",
      "User list",
    ]);
  });

  test("an evidence chip shows the item's name, even where the chat wrote its code", () => {
    const records = chatRecords({
      hits: [],
      controls: [control("ctl_in", "IAC-08", true)],
      evidence: [item],
      evidenceControls: [{ workspace_id: "ws", evidence_id: "evd_1", control_id: "ctl_in" }],
    });

    expect(records[0]?.label).toBe("User list");
    expect(new Set(mentionableRecords(records).map((record) => record.label))).toEqual(
      new Set(["User list"]),
    );
  });
});
