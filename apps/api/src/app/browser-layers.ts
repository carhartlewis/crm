import { Layer } from "effect";
import { EvidenceCapturesStore } from "../domains/browser-evidence/captures/evidence-captures-store.ts";
import { EvidenceCaptures } from "../domains/browser-evidence/captures/evidence-captures.ts";
import { TimestampAuthorityPort } from "../domains/browser-evidence/captures/timestamp-adapter.ts";
import { DesktopCaptures } from "../domains/browser-evidence/desktop/desktop-captures.ts";
import { DesktopJobStore } from "../domains/browser-evidence/desktop/desktop-jobs-store.ts";
import { PageJudgePort } from "../domains/browser-evidence/judge/page-judge-port.ts";
import { CaptureRunnerPort } from "../domains/browser-evidence/runner/capture-runner-port.ts";
import { CaptureRunsStore } from "../domains/browser-evidence/step/capture-runs-store.ts";
import { CaptureRuns } from "../domains/browser-evidence/step/capture-runs.ts";
import { CaptureStep } from "../domains/browser-evidence/step/capture-step.ts";
import { SigninNotifierStore } from "../domains/browser-evidence/step/signin-notifier-store.ts";
import { SigninNotifier } from "../domains/browser-evidence/step/signin-notifier.ts";
import { BrowserSigninsStore } from "../domains/browser-signins/browser-signins-store.ts";
import { BrowserSignins } from "../domains/browser-signins/browser-signins.ts";

/**
 * The browser evidence stores and adapters (ADR 0058), over the agent's page judge (ADR 0061),
 * which the runner and the desktop captures both ask.
 */
const BrowserStoresLayer = Layer.mergeAll(
  BrowserSigninsStore.layer,
  CaptureRunsStore.layer,
  EvidenceCapturesStore.layer,
  TimestampAuthorityPort.layer,
  CaptureRunnerPort.layer,
  SigninNotifierStore.layer,
).pipe(Layer.provideMerge(PageJudgePort.layer));

/**
 * Browser sign-ins, evidence captures, desktop captures and the workflow capture step.
 * `DesktopJobStore` is provided to `CaptureStep` too: it reads it with `Effect.serviceOption`, so
 * its type does not ask for it, and without it desktop sign-ins' steps fail. `SigninNotifier`
 * touches lost sign-ins through `BrowserSignins`. Needs the connections, domain, shared and
 * platform layers.
 */
export const BrowserLayer = Layer.mergeAll(DesktopCaptures.layer, CaptureStep.layer).pipe(
  Layer.provide(SigninNotifier.layer),
  Layer.provideMerge(Layer.mergeAll(BrowserSignins.layer, EvidenceCaptures.layer)),
  Layer.provide(CaptureRuns.layer),
  Layer.provide([BrowserStoresLayer, DesktopJobStore.layer]),
);
