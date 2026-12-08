import { describe, expect, test } from "bun:test";
import { memberMarkdown, tidyReply } from "./reply-markdown.ts";

const companies = [
  { id: "com_a", name: "Capgo" },
  { id: "com_b", name: "Docspring" },
];

const records = '```island-records\n{"id":"all","kind":"company","ids":["com_a","com_b"]}\n```';

const table =
  "| Company | Domain |\n| --- | --- |\n| Capgo | capgo.app |\n| **Docspring** | docspring.com |";

describe("tidyReply", () => {
  test("a table that repeats companies shown as records goes", () => {
    expect(tidyReply(`You have 2:\n\n${records}\n\n${table}\n\nDone.`, companies)).toBe(
      `You have 2:\n\n${records}\n\n\nDone.`,
    );
  });

  test("a table's first-column company names open their records", () => {
    expect(tidyReply(table, companies)).toBe(
      "| Company | Domain |\n| --- | --- |\n" +
        '| :company[Capgo]{record="com_a"} | capgo.app |\n' +
        '| :company[Docspring]{record="com_b"} | docspring.com |',
    );
  });

  test("a table with other companies or other rows stays", () => {
    const mixed = "| Company | Domain |\n| --- | --- |\n| Capgo | capgo.app |\n| Acme | acme.com |";
    const onlyCapgo = '```island-records\n{"id":"one","kind":"company","ids":["com_a"]}\n```';

    expect(tidyReply(`${onlyCapgo}\n${mixed}`, companies)).toContain("| Acme | acme.com |");
  });

  test("a mention in backticks, or after the same name in bold, becomes a bare mention", () => {
    const deal = ':deal[Mercury — New opportunity]{record="del_a"}';

    expect(tidyReply(`Created **Mercury — New opportunity** (\`${deal}\`).`, companies)).toBe(
      `Created ${deal}.`,
    );
    expect(tidyReply(`See \`${deal}\` and **Acme** (${deal}).`, companies)).toBe(
      `See ${deal} and **Acme** (${deal}).`,
    );
    expect(tidyReply(`\`\`\`md\n\`${deal}\`\n\`\`\``, companies)).toBe(
      `\`\`\`md\n\`${deal}\`\n\`\`\``,
    );
  });

  test("the first name of a record the turn touched becomes its mention", () => {
    const touched = [
      { kind: "deal" as const, id: "del_a", name: "Mercury — New opportunity" },
      { kind: "company" as const, id: "com_m", name: "Mercury" },
    ];

    expect(
      tidyReply(
        "Created **Mercury — New opportunity** against Mercury. Mercury had no other deals.",
        companies,
        touched,
      ),
    ).toBe(
      'Created :deal[Mercury — New opportunity]{record="del_a"} against :company[Mercury]{record="com_m"}. Mercury had no other deals.',
    );
  });

  test("the first workspace mention in prose gets a chip, preserving its possessive", () => {
    const workspace = { id: "ws_a", name: "Comp AI" };
    const text = "See [Comp AI](/docs) for Comp AI’s logo. Comp AI also has a wordmark.";

    expect(tidyReply(text, companies, [], workspace)).toBe(
      'See [Comp AI](/docs) for :workspace[Comp AI]{record="ws_a"}’s logo. Comp AI also has a wordmark.',
    );
  });

  test("a nickname before the contact's given name stays in the chip", () => {
    const touched = [{ kind: "contact" as const, id: "ctc_m", name: "Maximilian Tagher" }];

    expect(tidyReply("This is **Max (Maximilian) Tagher**.", companies, touched)).toBe(
      'This is :contact[Max (Maximilian) Tagher]{record="ctc_m"}.',
    );
  });

  test("a touched name inside code, a link, a word or a fence, or one already mentioned, stays", () => {
    const touched = [{ kind: "company" as const, id: "com_m", name: "Mercury" }];

    for (const text of [
      "Run `Mercury` now.",
      "See [Mercury](https://mercury.com).",
      "Mercurylike banks.",
      "```\nMercury\n```",
      ':company[Mercury Bank]{record="com_m"} and Mercury.',
    ]) {
      expect(tidyReply(text, companies, touched)).toBe(text);
    }
  });

  test("text without tables is untouched", () => {
    expect(tidyReply("Just a sentence.", companies)).toBe("Just a sentence.");
  });

  test("a bulleted list of companies with a line each becomes a table that opens them", () => {
    const list = [
      "News, one line each:",
      "",
      '- :company[Capgo]{record="com_a"} — shipped Cloud Build.',
      "- **Docspring** – released an MCP server.",
    ].join("\n");

    expect(tidyReply(list, companies)).toBe(
      [
        "News, one line each:",
        "",
        "| Company | Summary |",
        "| --- | --- |",
        '| :company[Capgo]{record="com_a"} | shipped Cloud Build. |',
        '| :company[Docspring]{record="com_b"} | released an MCP server. |',
      ].join("\n"),
    );
  });

  test("a list that isn't one line per known company stays a list", () => {
    const steps = "- Open Capgo — check the domain.\n- Then save.";

    expect(tidyReply(steps, companies)).toBe(steps);
  });
});

test("a sent pitch request links its workspace and target company before a tool runs", () => {
  const mercury = { id: "com_m", name: "Mercury" };
  const workspace = { id: "ws_a", name: "Comp AI" };

  expect(memberMarkdown("Make a one pager pitching Comp AI to Mercury", [mercury], workspace)).toBe(
    'Make a one pager pitching :workspace[Comp AI]{record="ws_a"} to :company[Mercury]{record="com_m"}',
  );
  expect(memberMarkdown("Mercury", [mercury, { ...mercury, id: "com_other" }])).toBe("Mercury");
});

describe("the workspace's records in a chat", () => {
  const label = "Conditions for Group / Role Membership";

  const evidence = [`E-IAC-08 (${label})`, `${label} (E-IAC-08)`, "E-IAC-08", label].map(
    (name) => ({ kind: "evidence" as const, id: "evd_8", name, label }),
  );

  const control = { kind: "control" as const, id: "ctl_8", name: "IAC-08" };
  const slack = { kind: "vendor" as const, id: "ven_s", name: "Slack" };

  test("a record named by its code and name is one chip, and a control id inside it is no chip", () => {
    expect(
      tidyReply(
        "Saved as evidence for E-IAC-08 (Conditions for Group / Role Membership). IAC-08 passes.",
        [],
        [],
        undefined,
        [...evidence, control],
      ),
    ).toBe(
      `Saved as evidence for :evidence[${label}]{record="evd_8"}. :control[IAC-08]{record="ctl_8"} passes.`,
    );

    expect(
      tidyReply("Only E-IAC-08 here, not IAC-08.1.", [], [], undefined, [...evidence, control]),
    ).toBe(`Only :evidence[${label}]{record="evd_8"} here, not IAC-08.1.`);
  });

  test("an evidence item reads as its name wherever the reply wrote its code", () => {
    expect(
      tidyReply(
        `Saved for ${label} (E-IAC-08).\n\nE-IAC-08 is due again, as E-IAC-08 always is.`,
        [],
        [],
        undefined,
        evidence,
      ),
    ).toBe(
      `Saved for :evidence[${label}]{record="evd_8"}.\n\n${label} is due again, as ${label} always is.`,
    );

    expect(tidyReply("Saved for E-IAC-08 and `E-IAC-08`.", [], [], undefined, evidence)).toBe(
      `Saved for :evidence[${label}]{record="evd_8"} and \`E-IAC-08\`.`,
    );
  });

  test("a capitalised name needs its capital, and never matches inside a domain or an email", () => {
    const vendors = [slack];

    expect(tidyReply("We slack off on slack.com.", [], [], undefined, vendors)).toBe(
      "We slack off on slack.com.",
    );
    expect(tidyReply("Ask ops@slack.com, then Slack.", [], [], undefined, vendors)).toBe(
      'Ask ops@slack.com, then :vendor[Slack]{record="ven_s"}.',
    );
  });

  test("a name two records share stays text, and the member's own message links records too", () => {
    const twins = [slack, { ...slack, id: "ven_other" }];

    expect(tidyReply("Slack is fine.", [], [], undefined, twins)).toBe("Slack is fine.");
    expect(memberMarkdown("Review Slack", [], undefined, [slack])).toBe(
      'Review :vendor[Slack]{record="ven_s"}',
    );
  });
});
