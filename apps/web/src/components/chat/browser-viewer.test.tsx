import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentActivityView } from "@comp/ui/components/agent-activity-view";
import { BrowserTab, heldShot } from "./browser-viewer.tsx";
import { PaneActivity } from "./pane-activity.tsx";

const tab = { id: "t1", title: "Vendors", url: "https://a.example/vendors", agent: false };

test("the agent's tab in the strip carries a dot and says so; the others don't", () => {
  const agents = renderToStaticMarkup(
    <BrowserTab tab={{ ...tab, agent: true }} shown={false} disabled={false} onPick={() => {}} />,
  );

  expect(agents).toContain('aria-label="Vendors (agent)"');
  expect(agents).toContain('title="Vendors (agent is working here)"');
  expect(agents).toContain("data-agent-tab");
  expect(agents).toContain("animate-activity-tab-pulse");

  const other = renderToStaticMarkup(
    <BrowserTab tab={tab} shown disabled={false} onPick={() => {}} />,
  );

  expect(other).not.toContain("aria-label");
  expect(other).not.toContain("data-agent-tab");
  expect(other).toContain('aria-current="page"');
});

const capture: AgentActivityView = {
  key: "r:1",
  chipKey: "r:1",
  kind: "shot",
  label: "Capturing evidence",
  chip: true,
  ended: false,
  evidence: true,
  drag: true,
  tab: "t1",
};

const switching: AgentActivityView = {
  key: "r:2",
  chipKey: "r:2",
  kind: "tab",
  label: "Switching to Vendors",
  chip: true,
  ended: false,
  op: "switch",
  drag: false,
  tab: "t2",
  from: "t1",
};

const over = (activity: AgentActivityView, shownTab: string) =>
  renderToStaticMarkup(
    <PaneActivity activity={activity} shownTab={shownTab} waitingForSignin={false} />,
  );

test("a cue plays over the tab it is for, or the tab the agent just left", () => {
  expect(over(capture, "t1")).toContain('data-slot="agent-activity-marquee"');
  expect(over(switching, "t2")).toContain('data-slot="agent-activity-veil"');
  expect(over(switching, "t1")).toContain('data-slot="agent-activity-veil"');

  // A person looking at another tab sees no cue and no chip.
  for (const html of [over(capture, "t3"), over(switching, "t3")]) {
    expect(html).not.toContain('data-slot="agent-activity-layer"');
    expect(html).not.toContain("Capturing evidence");
  }
});

test("while the agent waits for a sign-in, only the sign-in chip shows", () => {
  const html = renderToStaticMarkup(
    <PaneActivity activity={capture} shownTab="t1" waitingForSignin />,
  );

  expect(html).toContain("Waiting for you to sign in");
  expect(html).not.toContain('data-slot="agent-activity-marquee"');
  expect(html).not.toContain("Capturing evidence");
});

test("the page waits out a running full-page or evidence shot on the shown tab", () => {
  expect(heldShot(capture, "t1")).toBe(true);
  expect(heldShot({ ...capture, evidence: false, fullPage: true }, "t1")).toBe(true);
  // A viewport screenshot doesn't hold the page; nor does a shot that ended or plays elsewhere.
  expect(heldShot({ ...capture, evidence: false }, "t1")).toBe(false);
  expect(heldShot({ ...capture, ended: true, outcome: "done" }, "t1")).toBe(false);
  expect(heldShot(capture, "t2")).toBe(false);
  expect(heldShot(switching, "t2")).toBe(false);
  expect(heldShot(null, "t1")).toBe(false);
});
