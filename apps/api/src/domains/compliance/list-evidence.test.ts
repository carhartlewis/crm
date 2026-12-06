import { expect, test } from "bun:test";
import { domainsAnswer, evidenceAnswer } from "./compliance-tools-reads.ts";

const row = (code: string, status: string) => ({
  id: `evd_${code}`,
  code,
  name: code,
  frequency: "quarterly",
  status,
  controls: ["IAC-10"],
  shows: null,
});

test("without domains, the agent gets the workspace's domains to choose from", () => {
  const rows = [row("E-IAC-03", "none"), row("ATT-IAC-25", "current"), row("E-MON-09", "expired")];

  expect(
    domainsAnswer(
      rows,
      new Map([
        ["IAC", "Identification & Authentication"],
        ["MON", "Continuous Monitoring"],
      ]),
    ).domains,
  ).toEqual([
    "IAC Identification & Authentication · 2 items, 1 without current proof",
    "MON Continuous Monitoring · 1 item, 1 without current proof",
  ]);
});

test("with domains, every item is one line", () => {
  expect(evidenceAnswer([row("E-IAC-03", "none")]).items).toEqual([
    "evd_E-IAC-03 E-IAC-03 E-IAC-03 · quarterly · none · IAC-10",
  ]);
});
