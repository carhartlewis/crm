import close from "@carbon/icons/es/close/16.js";
import playOutline from "@carbon/icons/es/play--outline/16.js";
import warning from "@carbon/icons/es/warning/16.js";
import type { ReactNode } from "react";
import { Badge } from "../../components/badge";
import { Button } from "../../components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/empty";
import { EntityLogo } from "../../components/entity-logo";
import { Icon } from "../../components/icon";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/tabs";
import { FormattedDate } from "../formatted-date";
import { WORKFLOW_COPY } from "./copy";
import { RunMark } from "./run-mark";
import { formatSpan } from "./timeline";
import { stepErrorText } from "./step-error";
import { LOCKED_ICON } from "./kind-icons";
import { StepTile } from "./step-tile";
import type {
  BuiltinStepView,
  NodeRunState,
  Port,
  StepGrant,
  StepRunView,
  WorkflowStepView,
} from "./types";

// The step detail panel (spec 8.5). The app docks it to the right of the
// canvas when wide, or puts it in a bottom Sheet when narrow, and loads it with
// `preloadable()`. Tabs: Details, Last run, and Code for a code step. The Code
// tab's body is the app's (a render prop), so the AI Elements code block loads
// on demand. Text here is CRM content, so it is `select-text`, unlike on the
// canvas.

export const STEP_DETAIL_TABS = ["details", "last-run", "code"] as const;

export type StepDetailTab = (typeof STEP_DETAIL_TABS)[number];

/** One batch of an `each` step. */
export type StepItemView = { index: number; state: NodeRunState; label: string };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-muted-foreground select-none">{title}</h3>
      {children}
    </section>
  );
}

function List({ children }: { children: ReactNode }) {
  return (
    <ul className="flex flex-col divide-y rounded-md ring-1 ring-foreground/10">{children}</ul>
  );
}

function PortRows({ ports }: { ports: readonly Port[] }) {
  if (ports.length === 0)
    return <p className="text-sm text-muted-foreground">{WORKFLOW_COPY.none}</p>;

  return (
    <List>
      {ports.map((port) => (
        <li className="flex h-9 min-w-0 items-center gap-3 px-3 font-mono text-xs" key={port.name}>
          <span className="shrink-0 select-text">{port.name}</span>
          <span className="truncate font-sans text-muted-foreground select-text">
            {port.description}
          </span>
        </li>
      ))}
    </List>
  );
}

function GrantRows({ grants }: { grants: readonly StepGrant[] }) {
  if (grants.length === 0)
    return <p className="text-sm text-muted-foreground">{WORKFLOW_COPY.none}</p>;

  return (
    <List>
      {grants.map((grant) => (
        <li
          className="flex h-9 min-w-0 items-center gap-2 px-3 font-mono text-xs"
          key={`${grant.app?.name ?? ""}:${grant.name}`}
        >
          {grant.app ? <EntityLogo name={grant.app.name} size="xs" src={grant.app.logo} /> : null}
          <span className="min-w-0 flex-1 truncate select-text">{grant.name}</span>
          <Badge variant="outline">
            {grant.access === "write" ? WORKFLOW_COPY.write : WORKFLOW_COPY.read}
          </Badge>
        </li>
      ))}
    </List>
  );
}

/** A built-in step's details: what it does, when it starts, the lock, and what it gives. */
function BuiltinDetails({
  builtin,
  outputs,
}: {
  builtin: BuiltinStepView;
  outputs: readonly Port[];
}) {
  return (
    <div className="flex flex-col gap-5">
      <Section title={WORKFLOW_COPY.whatItDoes}>
        <p className="text-sm text-pretty select-text">{builtin.description}</p>
      </Section>
      <Section title={WORKFLOW_COPY.starts}>
        <p className="text-sm text-pretty select-text">{builtin.starts}</p>
      </Section>
      <p
        className="flex items-start gap-2 rounded-md bg-muted px-3 py-2.5 text-sm text-pretty text-muted-foreground"
        data-slot="workflow-step-locked"
      >
        <Icon icon={LOCKED_ICON} className="mt-0.5 shrink-0" />
        <span>{WORKFLOW_COPY.builtinLocked}</span>
      </p>
      <Section title={WORKFLOW_COPY.outputs}>
        <PortRows ports={outputs} />
      </Section>
    </div>
  );
}

function DetailsTab({ step }: { step: WorkflowStepView }) {
  if (step.builtin) return <BuiltinDetails builtin={step.builtin} outputs={step.outputs} />;

  return (
    <div className="flex flex-col gap-5">
      <Section title={WORKFLOW_COPY.inputs}>
        <PortRows ports={step.inputs} />
      </Section>
      <Section title={WORKFLOW_COPY.outputs}>
        <PortRows ports={step.outputs} />
      </Section>
      <Section title={WORKFLOW_COPY.grants}>
        <GrantRows grants={step.grants} />
      </Section>
      {step.agent ? (
        <>
          <Section title={WORKFLOW_COPY.skill}>
            <p className="font-mono text-xs select-text">{step.agent.skill}</p>
          </Section>
          <Section title={WORKFLOW_COPY.permissionMode}>
            <p className="text-sm">{WORKFLOW_COPY.permission[step.agent.permissionMode]}</p>
          </Section>
          <Section title={WORKFLOW_COPY.returns}>
            <PortRows
              ports={step.agent.returns.map((field) => ({
                name: `${field.name}: ${field.type}`,
                description: field.description,
              }))}
            />
          </Section>
        </>
      ) : null}
    </div>
  );
}

function Block({ label, children }: { label: string; children: string }) {
  return (
    <Section title={label}>
      <pre className="max-h-72 overflow-auto rounded-md bg-muted px-3 py-2.5 font-mono text-xs whitespace-pre-wrap break-words select-text">
        {children}
      </pre>
    </Section>
  );
}

function ErrorBlock({ error }: { error: string }) {
  return (
    <section className="flex flex-col gap-1.5 rounded-md bg-muted px-3 py-2.5">
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground select-none">
        <Icon icon={warning} className="size-3.5" />
        {WORKFLOW_COPY.error}
      </h3>
      <pre className="max-h-72 overflow-auto font-mono text-xs whitespace-pre-wrap break-words select-text">
        {stepErrorText(error)}
      </pre>
    </section>
  );
}

function duration(run: StepRunView): string | null {
  if (!run.startedAt || !run.finishedAt) return null;

  return formatSpan(Date.parse(run.finishedAt) - Date.parse(run.startedAt));
}

function LastRunTab({
  run,
  builtin,
  items,
  notFound,
  onOpenTranscript,
}: {
  run?: StepRunView;
  /** A built-in step never runs by hand: its empty state says it runs on its own. */
  builtin?: boolean;
  items?: readonly StepItemView[];
  notFound?: readonly string[];
  onOpenTranscript?: () => void;
}) {
  if (!run || run.state === "not_run")
    return (
      <Empty className="select-none">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Icon icon={playOutline} />
          </EmptyMedia>
          <EmptyTitle>{WORKFLOW_COPY.notRunYet}</EmptyTitle>
          <EmptyDescription>
            {builtin ? WORKFLOW_COPY.builtinNotRunYet : WORKFLOW_COPY.notRunYetDescription}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );

  const took = duration(run);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <RunMark run={run} state={run.state} />
        {run.startedAt ? (
          <>
            <span aria-hidden>·</span>
            <FormattedDate value={run.startedAt} />
          </>
        ) : null}
        {took ? (
          <>
            <span aria-hidden>·</span>
            <span className="tabular-nums">{took}</span>
          </>
        ) : null}
        {onOpenTranscript ? (
          <Button className="ml-auto" onClick={onOpenTranscript} size="xs" variant="outline">
            {WORKFLOW_COPY.openTranscript}
          </Button>
        ) : null}
      </div>
      {run.input ? <Block label={WORKFLOW_COPY.input}>{run.input}</Block> : null}
      {run.output ? <Block label={WORKFLOW_COPY.output}>{run.output}</Block> : null}
      {run.wouldDo && run.wouldDo.length > 0 ? (
        <Block label={WORKFLOW_COPY.wouldDo}>{run.wouldDo.join("\n")}</Block>
      ) : null}
      {run.log ? <Block label={WORKFLOW_COPY.logTail}>{run.log}</Block> : null}
      {run.error ? <ErrorBlock error={run.error} /> : null}
      {items && items.length > 0 ? (
        <Section title={WORKFLOW_COPY.items}>
          <List>
            {items.map((item) => (
              <li className="flex h-9 min-w-0 items-center gap-3 px-3 text-xs" key={item.index}>
                <span className="min-w-0 flex-1 truncate select-text">{item.label}</span>
                <RunMark state={item.state} />
              </li>
            ))}
          </List>
        </Section>
      ) : null}
      {notFound && notFound.length > 0 ? (
        <Block label={WORKFLOW_COPY.notFound}>{notFound.join("\n")}</Block>
      ) : null}
    </div>
  );
}

/** One step's detail: what it takes and gives, what it may touch, how its last run went, and its code. */
export function StepDetail({
  step,
  run,
  tab,
  onTabChange,
  onClose,
  renderCode,
  onCodeIntent,
  items,
  notFound,
  onOpenTranscript,
}: {
  step: WorkflowStepView;
  /** The step in the run shown on the canvas. */
  run?: StepRunView;
  tab: StepDetailTab;
  onTabChange: (tab: StepDetailTab) => void;
  onClose: () => void;
  /** The Code tab's body: the read-only code block. Left out for an agent step. */
  renderCode?: () => ReactNode;
  /** A pointer entered or focus reached the Code tab: warm its chunk. */
  onCodeIntent?: () => void;
  /** The batches of an `each` step. */
  items?: readonly StepItemView[];
  /** The "Not found" group of a fill step (spec 9.1). */
  notFound?: readonly string[];
  /** An agent step's session; opens its transcript. */
  onOpenTranscript?: () => void;
}) {
  const code = step.hasCode && step.kind !== "builtin" && renderCode !== undefined;
  // A built-in step's own label is "Built in"; its kind's lock says that, so it shows when it starts.
  const label = step.builtin?.starts ?? step.label;
  const current = tab === "code" && !code ? "details" : tab;

  return (
    <aside
      aria-label={step.name || WORKFLOW_COPY.stepKind[step.kind]}
      className="flex size-full min-h-0 flex-col bg-background"
      data-slot="workflow-step-detail"
    >
      <header className="flex shrink-0 items-start gap-3 px-4 pt-4 pb-3">
        <StepTile size="lg" step={step} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="truncate text-sm font-medium select-text">{step.name}</h2>
          {label ? (
            <p className="line-clamp-2 text-label text-pretty text-muted-foreground select-text">
              {label}
            </p>
          ) : null}
        </div>
        <Button aria-label={WORKFLOW_COPY.close} onClick={onClose} size="icon-sm" variant="ghost">
          <Icon icon={close} />
        </Button>
      </header>
      <Tabs
        className="min-h-0 flex-1"
        onValueChange={(value: StepDetailTab) => onTabChange(value)}
        value={current}
      >
        <TabsList className="mx-4" variant="line">
          <TabsTrigger value="details">{WORKFLOW_COPY.details}</TabsTrigger>
          <TabsTrigger value="last-run">{WORKFLOW_COPY.lastRun}</TabsTrigger>
          {code ? (
            <TabsTrigger onFocus={onCodeIntent} onPointerEnter={onCodeIntent} value="code">
              {WORKFLOW_COPY.code}
            </TabsTrigger>
          ) : null}
        </TabsList>
        <TabsContent className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-4" value="details">
          <DetailsTab step={step} />
        </TabsContent>
        <TabsContent
          className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-2 pb-4"
          value="last-run"
        >
          <LastRunTab
            builtin={step.kind === "builtin"}
            items={items}
            notFound={notFound}
            onOpenTranscript={onOpenTranscript}
            run={run}
          />
        </TabsContent>
        {code ? (
          <TabsContent className="flex min-h-0 flex-1 flex-col px-4 pt-2 pb-4" value="code">
            {renderCode()}
          </TabsContent>
        ) : null}
      </Tabs>
    </aside>
  );
}
