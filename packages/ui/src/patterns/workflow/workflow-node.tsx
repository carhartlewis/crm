import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { useState } from "react";
import { cn } from "../../lib/utils";
import { Badge } from "../../components/badge";
import { Button } from "../../components/button";
import { BorderBeam } from "../../components/border-beam";
import { EntityLogo } from "../../components/entity-logo";
import { Icon } from "../../components/icon";
import { Skeleton } from "../../components/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/tooltip";
import { WORKFLOW_COPY } from "./copy";
import { chipWidth, GRANTS_LINE_WIDTH, visibleChipCount } from "./grant-overflow";
import { canWrite, EACH_ICON, soleApp, WRITES_ICON } from "./kind-icons";
import { RunIcon, RunMark } from "./run-mark";
import { RUN_STATE, runWord } from "./run-state";
import { firstErrorLine, stepErrorText } from "./step-error";
import { StepTile, TriggerTile } from "./step-tile";
import type {
  NodeRunState,
  StepGrant,
  StepRunView,
  StepWriting,
  TriggerView,
  WorkflowStepView,
} from "./types";
import { WritingPill } from "./writing";

// One step of the workflow as a card (spec 8.3), and the trigger as a
// capsule. Run state shows as an icon and a word in the header band, never as
// a colour. The selected ring, the writing outline and the keyboard focus
// outline live in workflow-canvas.css, keyed on data attributes.

export type StepNodeData = {
  step: WorkflowStepView;
  state: NodeRunState;
  run?: StepRunView;
  /** 1-based place in the layout order, and the number of steps, for the label. */
  index: number;
  total: number;
  /** Not run after a skip: the card shows at `opacity-50`. */
  afterSkip?: boolean;
  /** Set while the node eases in: its CSS animation delay. */
  reveal?: string;
  onRevealed?: () => void;
  /** Ends a waiting step's wait, such as by signing in; the button shows `run.waitingFor.action`. */
  onWaitAction?: () => void;
};

export type StepNode = Node<StepNodeData, "step">;

export type TriggerNodeData = {
  triggers: readonly TriggerView[];
  state: NodeRunState;
};

export type TriggerNode = Node<TriggerNodeData, "trigger">;

/** Invisible anchors: the floating edge computes its ends from the cards' boxes. */
const HANDLE = "size-1! border-0! bg-transparent! opacity-0";

function chipText(grant: StepGrant): string {
  return grant.app?.name ?? grant.name;
}

/** The distinct chips of a step, without the app that is already its tile. */
function grantChips(step: WorkflowStepView): StepGrant[] {
  const tile = soleApp(step)?.name;
  const seen = new Set<string>();

  return step.grants.filter((grant) => {
    const text = chipText(grant);

    if (seen.has(text) || (grant.app && grant.app.name === tile)) return false;

    seen.add(text);

    return true;
  });
}

function Chip({ text, logo }: { text: string; logo?: { name: string; src?: string | null } }) {
  return (
    <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 text-caption text-muted-foreground">
      {logo ? <EntityLogo name={logo.name} size="xs" src={logo.src} /> : null}
      {text}
    </span>
  );
}

/** The grants on one line; chips that do not fit become one `+N` chip. */
function GrantsLine({ step }: { step: WorkflowStepView }) {
  const chips = grantChips(step);

  if (chips.length === 0) return null;

  const shown = visibleChipCount(
    chips.map((grant) => chipWidth(chipText(grant), Boolean(grant.app))),
    GRANTS_LINE_WIDTH,
  );

  const hidden = chips.length - shown;

  return (
    <div className="mt-1.5 flex min-w-0 gap-1 overflow-hidden" data-slot="workflow-step-grants">
      {chips.slice(0, shown).map((grant) => (
        <Chip
          key={chipText(grant)}
          logo={grant.app ? { name: grant.app.name, src: grant.app.logo } : undefined}
          text={chipText(grant)}
        />
      ))}
      {hidden > 0 ? <Chip text={`+${hidden}`} /> : null}
    </div>
  );
}

/** A 2px line at the card's bottom edge: how many batches of an `each` step have ended. */
function EachProgress({ run }: { run: StepRunView | undefined }) {
  const items = run?.items;

  if (!items || items.total === 0) return null;

  const done = Math.min(1, (items.succeeded + items.failed) / items.total);

  return (
    <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-muted">
      <span
        className="block h-full origin-left bg-foreground transition-transform duration-150 ease-out motion-reduce:transition-none"
        style={{ transform: `scaleX(${done.toFixed(4)})` }}
      />
    </span>
  );
}

/** The first line of the error, under the card and outside its box, so edges never move. */
function ErrorLine({ state, run }: { state: NodeRunState; run: StepRunView | undefined }) {
  if ((state !== "failed" && state !== "outcome_unknown") || !run?.error) return null;

  return (
    <div className="absolute inset-x-0 top-full z-10 px-3 pt-1" data-slot="workflow-step-error">
      <Tooltip>
        <TooltipTrigger
          render={<span />}
          className="flex min-w-0 items-center gap-1 text-xs text-foreground"
        >
          <RunIcon state={state} className="size-3" />
          <span className="truncate">{firstErrorLine(run.error)}</span>
        </TooltipTrigger>
        <TooltipContent className="max-w-80 whitespace-pre-wrap">
          {stepErrorText(run.error)}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

/**
 * What a waiting step waits for, under the card like an error line, with the action that ends
 * the wait: "Sign in to google.com again  [Sign in]".
 */
function WaitLine({
  state,
  run,
  onAction,
}: {
  state: NodeRunState;
  run: StepRunView | undefined;
  onAction?: () => void;
}) {
  const waiting = run?.waitingFor;

  if (state !== "waiting" || !waiting) return null;

  return (
    <div
      className="absolute inset-x-0 top-full z-10 flex items-center gap-2 px-3 pt-1"
      data-slot="workflow-step-wait"
    >
      <span className="flex min-w-0 flex-1 items-center gap-1 text-xs text-foreground">
        <RunIcon state={state} className="size-3" />
        <span className="truncate">{waiting.line}</span>
      </span>
      {waiting.action && onAction ? (
        <Button
          className="nodrag nopan shrink-0"
          onClick={(event) => {
            // The click is the button's, not the card's selection.
            event.stopPropagation();
            onAction();
          }}
          size="xs"
          variant="outline"
        >
          {waiting.action}
        </Button>
      ) : null}
    </div>
  );
}

function HeaderBand({
  step,
  state,
  run,
}: {
  step: WorkflowStepView;
  state: NodeRunState;
  run?: StepRunView;
}) {
  return (
    <div className="flex h-9 items-center gap-2 border-b border-foreground/5 pr-2 pl-2.5">
      <StepTile step={step} />
      <span className="flex min-w-0 flex-1 items-center gap-1 text-caption text-muted-foreground">
        <span className="truncate">{WORKFLOW_COPY.stepKind[step.kind]}</span>
        {step.each ? (
          <>
            <span aria-hidden>·</span>
            <Icon icon={EACH_ICON} className="size-3" />
            <span className="truncate">{WORKFLOW_COPY.each(step.each.batch)}</span>
          </>
        ) : null}
      </span>
      {canWrite(step) ? (
        <Badge variant="outline">
          <Icon icon={WRITES_ICON} data-icon="inline-start" />
          {WORKFLOW_COPY.writes}
        </Badge>
      ) : null}
      <RunMark run={run} spacer state={state} />
    </div>
  );
}

function StepBody({ step }: { step: WorkflowStepView }) {
  const streaming =
    step.writing && step.writing.phase !== "settling" ? step.writing.field : undefined;

  // A built-in step says when it starts; its kind word already says "Built in".
  const label = step.builtin?.starts ?? step.label;

  return (
    <div className="flex flex-col gap-0.5 px-3 pt-2.5 pb-3">
      {step.name ? (
        <span
          className={cn("truncate text-body font-medium", streaming === "name" && "text-shimmer")}
        >
          {step.name}
        </span>
      ) : (
        <Skeleton className="my-0.5 h-4 w-40" />
      )}
      {label ? (
        <span
          className={cn(
            "truncate text-label text-muted-foreground",
            streaming === "label" && "text-shimmer",
          )}
        >
          {label}
        </span>
      ) : null}
      <GrantsLine step={step} />
    </div>
  );
}

/** The node's name for a screen reader: "Step 2 of 4, Research the company, agent step, Succeeded". */
export function stepAriaLabel(data: StepNodeData): string {
  return WORKFLOW_COPY.stepLabel({
    index: data.index,
    total: data.total,
    name: data.step.name || WORKFLOW_COPY.stepKind[data.step.kind],
    kind: WORKFLOW_COPY.stepKindSpoken[data.step.kind],
    state: runWord(data.state),
  });
}

/** States in which a step is doing work right now. */
const WORKING: ReadonlySet<NodeRunState> = new Set(["running", "agent_working", "each_running"]);

/** The card's beam runs while the agent writes the step, while it runs, or under the pointer. */
export function stepBeamActive(
  writing: StepWriting["phase"] | undefined,
  state: NodeRunState,
  hovered: boolean,
): boolean {
  return writing === "adding" || writing === "editing" || WORKING.has(state) || hovered;
}

/** A step card. */
export function StepNodeView({ data, selected }: NodeProps<StepNode>) {
  const { step, state, run, reveal, onRevealed } = data;
  const writing = step.writing?.phase;
  const beam = writing === "adding" || writing === "editing";
  // Only this card renders when the pointer comes and goes.
  const [hovered, setHovered] = useState(false);
  const faded = RUN_STATE[state].faded || (data.afterSkip && state === "not_run");

  const card = (
    <div
      className={cn(
        "relative overflow-hidden rounded-xl border border-border bg-card text-card-foreground select-none",
        faded && "opacity-50",
      )}
      data-locked={step.kind === "builtin" || undefined}
      data-selected={selected || undefined}
      data-slot="workflow-step"
      data-status={state}
      data-writing={writing}
    >
      <Handle className={HANDLE} position={Position.Top} type="target" />
      <HeaderBand run={run} state={state} step={step} />
      <StepBody step={step} />
      {step.each ? <EachProgress run={run} /> : null}
      <Handle className={HANDLE} position={Position.Bottom} type="source" />
    </div>
  );

  return (
    <div
      className={cn("relative w-75", reveal !== undefined && "animate-enter")}
      data-slot="workflow-node"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onAnimationEnd={
        reveal === undefined
          ? undefined
          : (event) => {
              // A child's own animation must not settle the node early.
              if (event.target === event.currentTarget) onRevealed?.();
            }
      }
      style={reveal === undefined ? undefined : { animationDelay: reveal }}
    >
      <BorderBeam active={stepBeamActive(writing, state, hovered)} size="md">
        {card}
      </BorderBeam>
      {beam && writing ? <WritingPill phase={writing} /> : null}
      <ErrorLine run={run} state={state} />
      <WaitLine onAction={data.onWaitAction} run={run} state={state} />
    </div>
  );
}

/** The trigger's name for a screen reader: "Starts when, Succeeded". */
export function triggerAriaLabel(data: TriggerNodeData): string {
  return WORKFLOW_COPY.triggerLabel(runWord(data.state));
}

/** The trigger capsule: every way the workflow starts. */
export function TriggerNodeView({ data, selected }: NodeProps<TriggerNode>) {
  const first = data.triggers[0];

  return (
    <div className="relative w-100" data-slot="workflow-node">
      <div
        className={cn(
          "relative flex min-h-11 items-center gap-2.5 overflow-hidden rounded-full bg-card pr-3 pl-3 text-card-foreground ring-1 ring-foreground/10 select-none",
          RUN_STATE[data.state].faded && "opacity-50",
        )}
        data-selected={selected || undefined}
        data-slot="workflow-step"
        data-status={data.state}
      >
        <TriggerTile kind={first?.kind ?? "manual"} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-2">
          <span className="truncate text-caption text-muted-foreground">
            {WORKFLOW_COPY.startsWhen}
          </span>
          {data.triggers.length === 0 ? (
            <span className="truncate text-label">{WORKFLOW_COPY.runsByHand}</span>
          ) : (
            data.triggers.map((trigger, index) => (
              // A workflow can have two triggers of one kind; the place keeps them apart.
              // oxlint-disable-next-line react/no-array-index-key
              <span className="flex min-w-0 flex-col" key={index}>
                <span className="truncate text-label">{trigger.sentence}</span>
                {trigger.next ? (
                  <span className="truncate text-label text-muted-foreground">{trigger.next}</span>
                ) : null}
              </span>
            ))
          )}
        </span>
        <RunMark spacer state={data.state} />
        <Handle className={HANDLE} position={Position.Bottom} type="source" />
      </div>
    </div>
  );
}
