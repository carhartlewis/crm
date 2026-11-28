import edit from "@carbon/icons/es/edit/16.js";
import { Button } from "../../components/button";
import { Icon } from "../../components/icon";
import { WORKFLOW_COPY } from "./copy";
import { keyedByText, keyedLines } from "./list-keys";
import { RunIcon, RunMark } from "./run-mark";
import type { NodeRunState } from "./types";

// The card a workflow chat shows for a preview run (spec 8.7), adapted from
// comp-neo's workflow-preview-card.tsx with Card styling and no tones: the
// run's mark, the steps it ran, and the "would do" lines with an `edit` icon in
// muted text (not a warning Alert). The title is one truncated line; the error
// sentence goes in the body.

export type PreviewStep = { name: string; state: NodeRunState };

export const PREVIEW_COPY = {
  stepsRan: "Steps",
  wouldDo: WORKFLOW_COPY.wouldDo,
} as const;

const NO_STEPS: readonly PreviewStep[] = [];

const NO_LINES: readonly string[] = [];

export function PreviewCard({
  state,
  title,
  duration,
  steps = NO_STEPS,
  wouldDo = NO_LINES,
  error,
  open,
}: {
  state: NodeRunState;
  /** How the run stands: "The preview stopped at “Check the owner”". */
  title: string;
  /** How long the run took, or has run so far: "48s". */
  duration?: string;
  steps?: readonly PreviewStep[];
  /** The writes the preview recorded and did not make, one plain line each. */
  wouldDo?: readonly string[];
  /** The failed step's error, in plain words. */
  error?: string;
  /** Shows the run in the editor: "Open run". */
  open?: { label: string; onClick: () => void };
}) {
  return (
    <section
      aria-label={title}
      className="flex w-full max-w-md flex-col overflow-hidden rounded-xl bg-card text-card-foreground ring-1 ring-foreground/10 select-none"
      data-slot="workflow-preview-card"
      data-status={state}
    >
      <div className="flex flex-col gap-3 p-4">
        <div className="flex min-w-0 items-center gap-2">
          <RunIcon state={state} />
          <p className="min-w-0 flex-1 truncate text-sm font-medium">{title}</p>
          {duration ? (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{duration}</span>
          ) : null}
        </div>
        {error ? <p className="text-sm text-pretty text-foreground select-text">{error}</p> : null}
        {steps.length > 0 ? (
          <ul aria-label={PREVIEW_COPY.stepsRan} className="flex flex-col gap-1">
            {keyedByText(steps, (step) => step.name).map(({ key, item: step }) => (
              <li className="flex min-w-0 items-center justify-between gap-3" key={key}>
                <span className="truncate text-label select-text">{step.name}</span>
                <RunMark state={step.state} />
              </li>
            ))}
          </ul>
        ) : null}
        {wouldDo.length > 0 ? (
          <ul aria-label={PREVIEW_COPY.wouldDo} className="flex flex-col gap-1">
            {keyedLines(wouldDo).map(({ key, item: line }) => (
              <li
                className="flex min-w-0 items-center gap-1.5 text-label text-muted-foreground"
                key={key}
              >
                <Icon icon={edit} className="size-3.5 shrink-0" />
                <span className="truncate select-text">{line}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {open ? (
        <div className="flex min-h-12 items-center justify-end border-t bg-muted/50 py-2 pr-2 pl-4">
          <Button onClick={open.onClick} size="sm" variant="outline">
            {open.label}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
