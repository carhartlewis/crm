import type { RegisteredListener } from "../listener.ts";
import { controlState } from "./control-state.ts";
import { evidence } from "./evidence.ts";
import { peopleDirectory } from "./people-directory.ts";
import { risks } from "./risks.ts";
import { scoreHistory } from "./score-history.ts";
import { signals } from "./signals.ts";
import { tasks } from "./tasks.ts";

/**
 * Every hub listener (ADR 0054, spec 8.4), as code in a static registry. A listener's id is
 * stored on each of its deliveries, so it never changes; raise its `version` when its output
 * rules change, and every workspace reconciles (spec 8.8). `registry.test.ts` checks the ids,
 * the event names and the loop bound.
 */
export const LISTENERS: readonly RegisteredListener[] = [
  peopleDirectory,
  signals,
  evidence,
  controlState,
  tasks,
  risks,
  scoreHistory,
];
