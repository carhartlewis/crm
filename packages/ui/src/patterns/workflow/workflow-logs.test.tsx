import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkflowLogs } from "./workflow-logs";

/** The dock's header for a run in `runState`. */
const logs = (runState: "waiting" | "succeeded", stopping = false) =>
  renderToStaticMarkup(
    <WorkflowLogs
      collapsed={false}
      entries={[]}
      onStop={() => undefined}
      onToggle={() => undefined}
      onViewChange={() => undefined}
      runState={runState}
      stopping={stopping}
      view="list"
    />,
  );

describe("WorkflowLogs' Stop", () => {
  it("shows while the run can still be stopped, and says when it is stopping", () => {
    expect(logs("waiting")).toContain("Stop");
    expect(logs("waiting", true)).toContain("Stopping…");
    expect(logs("succeeded")).not.toContain("Stop");
  });
});
