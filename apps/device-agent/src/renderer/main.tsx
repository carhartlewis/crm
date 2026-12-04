import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { snapshotStore } from "./bridge.ts";

const bridge = window.deviceAgent;
const root = document.getElementById("root");

// Data before render: the first snapshot is read before React mounts.
const store = snapshotStore(bridge, await bridge.getSnapshot());

if (root) {
  createRoot(root).render(
    <StrictMode>
      <App bridge={bridge} store={store} />
    </StrictMode>,
  );
}
