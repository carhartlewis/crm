import type { EvidenceFrequency } from "@comp/core/compliance";
import { hostInSites, registrableDomain } from "@comp/core/evidence-capture";
import type { BrowserCaptureConfig, WorkflowNode } from "@comp/workflows/definition";
import type { Types } from "effect";

/**
 * Turning a capture into a scheduled one (ADR 0058, spec 6): a workflow with a schedule from the
 * evidence item's frequency and one browser capture step that replays the capture's page with a
 * saved sign-in. The `comp` agent offers it once after a capture (`schedule_evidence_capture`).
 */

/** When each frequency's capture runs, in UTC: early on the first day of each period. */
export const FREQUENCY_CRON: Readonly<Record<Exclude<EvidenceFrequency, "once">, string>> = {
  monthly: "0 6 1 * *",
  quarterly: "0 6 1 1,4,7,10 *",
  semi_annual: "0 6 1 1,7 *",
  yearly: "0 6 1 1 *",
};

const CADENCE_WORDS: Readonly<Record<Exclude<EvidenceFrequency, "once">, string>> = {
  monthly: "every month",
  quarterly: "every quarter",
  semi_annual: "every six months",
  yearly: "every year",
};

export const cadenceWords = (frequency: Exclude<EvidenceFrequency, "once">) =>
  CADENCE_WORDS[frequency];

/** The browser capture step's key in a scheduled capture workflow. */
export const CAPTURE_STEP_KEY = "capture";

export interface ScheduleInput {
  readonly capture_id: string;
  readonly evidence_id: string;
  /** Other items the same page proves: one workflow collects them all. */
  readonly also_evidence_ids?: readonly string[] | undefined;
  readonly signin_id?: string | undefined;
  readonly expect_text?: string | undefined;
  readonly account?: string | undefined;
  readonly summary?: string | undefined;
}

/** What the schedule needs from the rows it reads. */
export interface ScheduleFacts {
  readonly role: "owner" | "admin" | "member" | null;
  readonly capture: { readonly url: string; readonly evidenceId: string | null } | null;
  /** The requested items the workspace has, in any order. */
  readonly evidence: readonly {
    readonly id: string;
    readonly name: string;
    readonly frequency: string;
  }[];
  readonly signins: readonly {
    readonly id: string;
    readonly label: string;
    readonly sites: readonly string[];
    readonly status: string;
    readonly ownerUserId: string | null;
    readonly lastUsedAt: Date | null;
  }[];
}

export type SchedulePlan =
  | { readonly kind: "refused"; readonly message: string }
  /** No sign-in the caller may use covers the page: theirs is made first (`createSignin`). */
  | { readonly kind: "new_signin"; readonly site: string; readonly signinUrl: string }
  | {
      readonly kind: "create";
      readonly name: string;
      readonly description: string;
      readonly cron: string;
      readonly cadence: string;
      readonly node: WorkflowNode;
      readonly signinId: string;
    };

const isFrequency = (value: string): value is Exclude<EvidenceFrequency, "once"> =>
  value in FREQUENCY_CRON;

/** Recurring frequencies, most frequent first: a schedule for several items runs as often as the most frequent. */
const BY_CADENCE: readonly Exclude<EvidenceFrequency, "once">[] = [
  "monthly",
  "quarterly",
  "semi_annual",
  "yearly",
];

/** The items a schedule asks for: the first, then the others, each once. */
export const requestedItems = (input: Pick<ScheduleInput, "evidence_id" | "also_evidence_ids">) => [
  ...new Set([input.evidence_id, ...(input.also_evidence_ids ?? [])]),
];

/** Decides what to create, or why not, from the rows; pure, so it is tested without a database. */
export function planSchedule(
  facts: ScheduleFacts,
  input: ScheduleInput,
  userId: string,
): SchedulePlan {
  if (!facts.role) return { kind: "refused", message: "You are not a member of this workspace." };

  if (!facts.capture) return { kind: "refused", message: "No capture with that id." };

  const requested = requestedItems(input);
  const missing = requested.find((id) => !facts.evidence.some((item) => item.id === id));

  if (missing) return { kind: "refused", message: `No evidence item with the id ${missing}.` };

  if (facts.capture.evidenceId !== null && !requested.includes(facts.capture.evidenceId))
    return { kind: "refused", message: "That capture was made for another evidence item." };

  // Items collected once need their one proof, not a schedule.
  const recurring = requested.flatMap((id) => {
    const item = facts.evidence.find((each) => each.id === id);

    return item && isFrequency(item.frequency) ? [{ ...item, frequency: item.frequency }] : [];
  });

  const [first, ...others] = recurring;

  if (!first)
    return {
      kind: "refused",
      message: "This evidence is collected once, so it needs no schedule.",
    };

  let host = "";

  try {
    const url = new URL(facts.capture.url);

    if (url.protocol !== "https:") throw new Error("not https");

    host = url.hostname;
  } catch {
    return { kind: "refused", message: "Only an https page can be captured on a schedule." };
  }

  const site = registrableDomain(host) ?? host;

  // A member schedules with their own sign-ins; owners and admins with any.
  const covering = facts.signins.filter(
    (signin) =>
      signin.status !== "paused" &&
      hostInSites(host, signin.sites) &&
      (facts.role !== "member" || signin.ownerUserId === userId),
  );

  const chosen = input.signin_id
    ? covering.find((signin) => signin.id === input.signin_id)
    : covering.toSorted(
        (a, b) =>
          Number(b.status === "active") - Number(a.status === "active") ||
          (b.lastUsedAt?.getTime() ?? 0) - (a.lastUsedAt?.getTime() ?? 0),
      )[0];

  // None yet: the caller's own, from the browser they captured in (their desktop app).
  if (!chosen) {
    if (input.signin_id)
      return { kind: "refused", message: "That sign-in does not cover the captured page." };

    return { kind: "new_signin", site, signinUrl: facts.capture.url };
  }

  const frequency =
    BY_CADENCE.find((each) => recurring.some((item) => item.frequency === each)) ?? first.frequency;

  const cadence = cadenceWords(frequency);

  const title = others.length === 0 ? first.name : `${first.name} and ${others.length} more`;

  const summary =
    input.summary?.trim().slice(0, 300) || `${title}: browser capture of ${host}`.slice(0, 300);

  const browser: Types.Mutable<BrowserCaptureConfig> = {
    signinId: chosen.id,
    evidenceId: first.id,
    url: facts.capture.url,
    fullPage: true,
    summary,
  };

  const expectText = input.expect_text?.trim().slice(0, 200);
  const account = input.account?.trim().slice(0, 200);

  if (others.length > 0) browser.alsoEvidenceIds = others.map((item) => item.id);

  if (expectText) browser.expectText = expectText;

  if (account) browser.account = account;

  return {
    kind: "create",
    name: `Collect ${title}`.slice(0, 120),
    description:
      `Captures ${host} ${cadence} with the saved sign-in "${chosen.label}" and adds it as proof.`.slice(
        0,
        500,
      ),
    cron: FREQUENCY_CRON[frequency],
    cadence,
    signinId: chosen.id,
    node: {
      key: CAPTURE_STEP_KEY,
      name: "Capture the page",
      label: host,
      kind: "read",
      inputs: [],
      outputs: [
        { name: "capture_id", description: "The capture's id." },
        { name: "proof_id", description: "The proof it added." },
      ],
      tools: [],
      code: null,
      agent: null,
      each: null,
      browser,
    },
  };
}
