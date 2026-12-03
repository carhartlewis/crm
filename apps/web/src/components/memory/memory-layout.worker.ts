import { answerLayoutRequest } from "@comp/ui/patterns/memory-graph-layout";
import type { LayoutRequest } from "@comp/ui/patterns/memory-graph-layout-protocol";

// The memory graph's layout worker: lays a graph out off the main thread and answers with its
// positions (the x, y list is transferred, not copied). No React here, whichever renderer the
// app is built with. Built on its own by bundler/worker-plugin.ts.
self.addEventListener("message", (event: MessageEvent<LayoutRequest>) => {
  const response = answerLayoutRequest(event.data);

  self.postMessage(response, { transfer: "xy" in response ? [response.xy.buffer] : [] });
});
