/** Jev, as an Effect, to say which company a fact the agent saves is about (ADR 0062). */
import type { JevClient } from "@comp/memory/jev";
import { Effect, Option } from "effect";
import { storeCall } from "../../platform/failures.ts";
import { factSubject } from "../intel/fact-subject-adapter.ts";
import type { FactSubject } from "./memory-tools.ts";

/** How long saving a fact waits for Jev to say which company it is about. */
const SUBJECT_WAIT = "3 seconds";

/** `factSubject` with Jev (or none); past the wait, the fact stays with the workspace. */
export const jevSubject =
  (jev: JevClient | null): FactSubject =>
  (text, companies) =>
    storeCall("jev.factSubject", (signal) => factSubject(text, companies, jev, signal)).pipe(
      Effect.timeoutOption(SUBJECT_WAIT),
      Effect.map(Option.getOrNull),
    );
