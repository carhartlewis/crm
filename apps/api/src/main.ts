import { BunRuntime } from "@effect/platform-bun";
import { Layer } from "effect";
import { AppLayer } from "./app/app-layer.ts";

// The app layer and its sub-graphs live in `app/` (ADR 0062).
Layer.launch(AppLayer).pipe(BunRuntime.runMain);
