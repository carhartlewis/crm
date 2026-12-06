// The canvas-only stylesheets (spec 8.10), as file URLs: a plain CSS import in a lazy chunk joins
// the entry's CSS. css.d.ts declares both specifiers for every program that compiles this file; a
// type import cannot carry an ambient module declaration.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./css.d.ts" />
import xyflowStylesheet from "@xyflow/react/dist/base.css" with { type: "file" };
import canvasStylesheet from "./workflow-canvas.css" with { type: "file" };
import zoomFit from "@carbon/icons/es/zoom--fit/16.js";
import zoomIn from "@carbon/icons/es/zoom--in/16.js";
import zoomOut from "@carbon/icons/es/zoom--out/16.js";
import flowIcon from "@carbon/icons/es/flow/16.js";
import {
  Background,
  BackgroundVariant,
  type EdgeTypes,
  type FitViewOptions,
  type NodeTypes,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  useUpdateNodeInternals,
} from "@xyflow/react";
import {
  type KeyboardEvent,
  type Ref,
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Button } from "../../components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/empty";
import { Icon } from "../../components/icon";
import { Kbd } from "../../components/kbd";
import { useTheme } from "../../components/theme-provider";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/tooltip";
import { WORKFLOW_COPY } from "./copy";
import type { EdgeState } from "./edge-state";
import { canvasFocusHandoff } from "./focus-handoff";
import {
  type CanvasMove,
  graphNodes,
  layoutGraph,
  moveSelection,
  NODE_WIDTH,
  TRIGGER_WIDTH,
} from "./graph";
import { type RunView, TRIGGER_ID, type WorkflowView } from "./types";
import { type WorkflowEdge, WorkflowEdgeView } from "./workflow-edge";
import {
  type StepNode,
  type StepNodeData,
  StepNodeView,
  stepAriaLabel,
  triggerAriaLabel,
  type TriggerNode,
  type TriggerNodeData,
  TriggerNodeView,
} from "./workflow-node";
import { newKeys, revealDelay } from "./writing-steps";

// The workflow's graph on @xyflow/react (spec 8.3), ported from comp-neo's
// workflow-canvas.tsx. Read only: nothing drags or connects; the agent edits
// the graph in the chat. A click selects a step; the empty canvas around it
// clears the choice. The canvas owns its keys while it has focus (j/k and
// ↓/↑ through the layout order, h/l and ←/→ in a row, Enter or o to open,
// Escape), and the app binds the zoom keys through `controlsRef`.
//
// xyflow hides a node it has not measured, and forgets a node's size whenever
// it gets a new node object. The canvas makes new node objects on every
// render, so each one carries the size xyflow already measured
// (`getInternalNode(...).measured`). Let the content set the height from the
// first layout. xyflow removes initialHeight during measurement, which would
// resize the observed node again inside the same ResizeObserver delivery.

const NODE_TYPES: NodeTypes = { step: StepNodeView, trigger: TriggerNodeView };

const EDGE_TYPES: EdgeTypes = { workflow: WorkflowEdgeView };

const EDGE_CLASS: Readonly<Record<EdgeState, string>> = {
  idle: "workflow-edge-idle",
  done: "workflow-edge-done",
  active: "workflow-edge-active",
  canceled: "workflow-edge-canceled",
};

/** The layout move a key makes on the canvas (spec 8.3), or none. */
export function keyMove(key: string): CanvasMove | undefined {
  switch (key) {
    case "j":
    case "ArrowDown":
      return "next";
    case "k":
    case "ArrowUp":
      return "previous";
    case "h":
    case "ArrowLeft":
      return "left";
    case "l":
    case "ArrowRight":
      return "right";
    default:
      return undefined;
  }
}

/** Camera moves the app can call, such as from the `=`, `-` and `⇧1` hotkeys. */
export type WorkflowCanvasControls = {
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
  /** Keeps a node in view with no camera motion, as for a key. */
  centerOn: (id: string) => void;
};

/**
 * A camera move's length: none under keyboard modality or reduced motion, so
 * a key never animates the camera (spec 8.3).
 */
export function cameraDuration(ms: number): number {
  if (globalThis.document?.documentElement.dataset["modality"] === "keyboard") return 0;

  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : ms;
}

/** The controls inside the frame that keep their own keys, such as Enter on a zoom tool. */
const OWN_KEYS =
  "input, textarea, select, button, a[href], [role='button'], [contenteditable='true']";

/** What a key lands on: an element, or the frame. `closest` as on `Element`. */
export type KeyTarget = { closest: (selector: string) => KeyTarget | null };

/**
 * True when a key belongs to the control it was pressed on (a field, a button or a link inside the
 * frame), not to the canvas. Keys on the frame itself or on a node are the canvas's.
 */
export function leavesKeyToTarget(target: KeyTarget | null, frame: KeyTarget | null): boolean {
  if (target === null || target === frame) return false;

  return target.closest(OWN_KEYS) !== null;
}

/**
 * The step keys a canvas counts as shown when it mounts: all of them but the steps the agent adds
 * now, so the first steps of a new workflow ease in too (spec 8.4).
 */
export function initialShown(view: Pick<WorkflowView, "nodes">): ReadonlySet<string> {
  return new Set(
    view.nodes.filter((node) => node.writing?.phase !== "adding").map((node) => node.key),
  );
}

/** A zoom tool's hotkey: its key caps and its `aria-keyshortcuts` value. */
export type ZoomHotkey = { keys: readonly string[]; ariaKeyShortcuts: string };

/** A zoom tool with its hotkey in the tooltip, as the app's `HotkeyTooltip` shows one. */
function ZoomButton({
  label,
  hotkey,
  icon,
  onClick,
}: {
  label: string;
  hotkey?: ZoomHotkey;
  icon: typeof zoomIn;
  onClick: () => void;
}) {
  const button = <Button aria-label={label} onClick={onClick} size="icon-sm" variant="outline" />;

  if (!hotkey)
    return (
      <Tooltip>
        <TooltipTrigger render={button}>
          <Icon icon={icon} />
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    );

  return (
    <Tooltip>
      <TooltipTrigger aria-keyshortcuts={hotkey.ariaKeyShortcuts} delay={400} render={button}>
        <Icon icon={icon} />
      </TooltipTrigger>
      <TooltipContent sideOffset={6} variant="keys">
        <span className="px-1 text-xs">{label}</span>
        {hotkey.keys.map((key) => (
          <Kbd key={key}>{key}</Kbd>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

export type WorkflowCanvasProps = {
  view: WorkflowView;
  /** The run whose states show on the canvas; none shows the graph at rest. */
  run?: RunView | null;
  /** The selected node: a step key or `TRIGGER_ID`. */
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Enter or o on the selected node: open its detail. */
  onOpen?: (id: string) => void;
  /** Escape: close the detail, or clear the selection. Without it, Escape clears the selection. */
  onEscape?: () => void;
  /** One node per row, with the view fitted to the top two nodes and no zoom tools. */
  stacked?: boolean;
  /** The canvas keys work only while no sheet or dialog is open. */
  keysEnabled?: boolean;
  /** Camera moves for the app's hotkeys. */
  controlsRef?: Ref<WorkflowCanvasControls>;
  /** Each zoom tool's hotkey, for its tooltip and `aria-keyshortcuts`. */
  zoomHotkeys?: { zoomIn?: ZoomHotkey; zoomOut?: ZoomHotkey; fit?: ZoomHotkey };
  /** A pointer entered or focus reached a step: warm the detail panel. */
  onStepIntent?: (id: string) => void;
  /** A waiting step's action button (its `waitingFor.action`), such as "Sign in". */
  onWaitAction?: (id: string) => void;
};

function Graph({
  view,
  run,
  selectedId,
  onSelect,
  onOpen,
  onEscape,
  stacked = false,
  keysEnabled = true,
  controlsRef,
  zoomHotkeys,
  onStepIntent,
  onWaitAction,
}: WorkflowCanvasProps) {
  const flow = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();
  const { theme } = useTheme();
  const ids = [TRIGGER_ID, ...view.nodes.map((node) => node.key)];

  // The measured heights as one string, so the layout runs again only when a height changes.
  const heightKey = useStore((state) =>
    ids.map((id) => state.nodeLookup.get(id)?.measured.height ?? 0).join(","),
  );

  const measured = new Map(
    heightKey.split(",").flatMap((height, index) => {
      const id = ids[index];
      const value = Number(height);

      return id && value > 0 ? [[id, value] as const] : [];
    }),
  );

  const graph = graphNodes(view, run);
  const layout = layoutGraph(graph, view.edges, { stacked, measured });

  // The keys the canvas has shown. Only keys new since then ease in, in layout order.
  const [shown, setShown] = useState<ReadonlySet<string>>(() => initialShown(view));

  const arriving = newKeys(shown, layout.order);
  const reveal = new Map(arriving.map((key, index) => [key, revealDelay(index)]));

  // xyflow's pan surface cancels the pointer's default, so a click does not focus the frame.
  // The click handlers focus it, so the canvas keys work after a click.
  const frame = useRef<HTMLElement>(null);
  const focusFrame = () => frame.current?.focus({ preventScroll: true });

  // A remount (the editor's `key`) hands focus from the old frame to this one.
  const frameRef = useCallback((node: HTMLElement | null) => {
    frame.current = node;
    const handoff = canvasFocusHandoff(node);

    return () => {
      frame.current = null;
      handoff?.();
    };
  }, []);

  // The nodes xyflow has measured once. While the agent writes, a first measure refits the view.
  const firstMeasured = useRef(new Set<string>());

  const fitOptions: FitViewOptions = { padding: 0.08, maxZoom: 1 };

  if (stacked) fitOptions.nodes = layout.order.slice(0, 2).map((id) => ({ id }));

  const centerOn = (id: string) => {
    const node = flow.getInternalNode(id);

    if (!node) return;

    const width = node.measured.width ?? NODE_WIDTH;
    const height = node.measured.height ?? 0;

    void flow.setCenter(
      node.internals.positionAbsolute.x + width / 2,
      node.internals.positionAbsolute.y + height / 2,
      { zoom: flow.getZoom(), duration: 0 },
    );
  };

  const fit = () => void flow.fitView({ ...fitOptions, duration: cameraDuration(200) });

  const controls: WorkflowCanvasControls = {
    zoomIn: () => void flow.zoomIn({ duration: cameraDuration(150) }),
    zoomOut: () => void flow.zoomOut({ duration: cameraDuration(150) }),
    fit,
    centerOn,
  };

  useImperativeHandle(controlsRef, () => controls);

  const skipped = Object.values(run?.steps ?? {}).some((step) => step.state === "skipped");
  const stepOrder = layout.order.filter((id) => id !== TRIGGER_ID);
  const byKey = new Map(view.nodes.map((node) => [node.key, node]));

  const triggerData: TriggerNodeData = {
    triggers: view.triggers,
    state: graph[0]?.state ?? "not_run",
  };

  const nodes: (StepNode | TriggerNode)[] = [
    {
      id: TRIGGER_ID,
      type: "trigger",
      position: layout.positions.get(TRIGGER_ID) ?? { x: 0, y: 0 },
      selected: selectedId === TRIGGER_ID,
      measured: flow.getInternalNode(TRIGGER_ID)?.measured,
      width: TRIGGER_WIDTH,
      data: triggerData,
      ariaLabel: triggerAriaLabel(triggerData),
    },
    ...stepOrder.flatMap((key, index): StepNode[] => {
      const step = byKey.get(key);

      if (!step) return [];

      const state = run?.steps[key]?.state ?? "not_run";

      const data: StepNodeData = {
        step,
        state,
        run: run?.steps[key],
        index: index + 1,
        total: stepOrder.length,
        afterSkip: skipped,
        reveal: reveal.get(key),
        onRevealed: () => setShown((previous) => new Set(previous).add(key)),
        onWaitAction: onWaitAction ? () => onWaitAction(key) : undefined,
      };

      return [
        {
          id: key,
          type: "step",
          position: layout.positions.get(key) ?? { x: 0, y: 0 },
          selected: selectedId === key,
          measured: flow.getInternalNode(key)?.measured,
          width: NODE_WIDTH,
          data,
          ariaLabel: stepAriaLabel(data),
        },
      ];
    }),
  ];

  const edges: WorkflowEdge[] = layout.edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    type: "workflow",
    className: EDGE_CLASS[edge.state],
    interactionWidth: 0,
  }));

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!keysEnabled || event.metaKey || event.ctrlKey || event.altKey) return;

    const target = event.target instanceof Element ? event.target : null;

    if (leavesKeyToTarget(target, event.currentTarget)) return;

    const move = keyMove(event.key);

    if (move) {
      event.preventDefault();

      const next = moveSelection(layout, selectedId, move);

      if (next !== null) {
        onSelect(next);
        centerOn(next);
      }

      return;
    }

    if ((event.key === "Enter" || event.key === "o") && selectedId !== null) {
      event.preventDefault();
      onOpen?.(selectedId);

      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();

      if (onEscape) onEscape();
      else onSelect(null);
    }
  };

  // The frame is a named landmark that takes focus, so its keys work (spec 8.3).
  /* oxlint-disable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */
  return (
    <section
      aria-label={WORKFLOW_COPY.canvas}
      className="size-full bg-muted/40 select-none"
      data-slot="workflow-canvas"
      onKeyDown={onKeyDown}
      ref={frameRef}
      tabIndex={0}
    >
      <ReactFlow
        colorMode={theme}
        deleteKeyCode={null}
        disableKeyboardA11y
        edgeTypes={EDGE_TYPES}
        edges={edges}
        elementsSelectable
        fitView
        fitViewOptions={fitOptions}
        maxZoom={1.5}
        minZoom={0.2}
        multiSelectionKeyCode={null}
        nodeTypes={NODE_TYPES}
        nodes={nodes}
        nodesConnectable={false}
        nodesDraggable={false}
        onInit={() => updateNodeInternals(ids)}
        onNodeClick={(_, node) => {
          focusFrame();
          onSelect(node.id);
        }}
        onNodeMouseEnter={(_, node) => {
          if (node.id !== TRIGGER_ID) onStepIntent?.(node.id);
        }}
        onNodesChange={(changes) => {
          let fresh = false;

          for (const change of changes)
            if (change.type === "dimensions" && !firstMeasured.current.has(change.id)) {
              firstMeasured.current.add(change.id);
              fresh = true;
            }

          if (fresh && view.nodes.some((node) => node.writing))
            void flow.fitView({ ...fitOptions, duration: cameraDuration(300) });
        }}
        onPaneClick={() => {
          focusFrame();
          onSelect(null);
        }}
        panOnScroll
        proOptions={{ hideAttribution: true }}
        selectionKeyCode={null}
        zoomOnDoubleClick={false}
      >
        <Background gap={20} variant={BackgroundVariant.Dots} />
        {stacked ? null : (
          <Panel position="top-right">
            <div className="flex gap-1">
              <ZoomButton
                hotkey={zoomHotkeys?.zoomIn}
                icon={zoomIn}
                label={WORKFLOW_COPY.zoomIn}
                onClick={controls.zoomIn}
              />
              <ZoomButton
                hotkey={zoomHotkeys?.zoomOut}
                icon={zoomOut}
                label={WORKFLOW_COPY.zoomOut}
                onClick={controls.zoomOut}
              />
              <ZoomButton
                hotkey={zoomHotkeys?.fit}
                icon={zoomFit}
                label={WORKFLOW_COPY.fit}
                onClick={fit}
              />
            </div>
          </Panel>
        )}
      </ReactFlow>
    </section>
  );
  /* oxlint-enable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */
}

/**
 * The canvas's stylesheets, in their order. React hoists each `<link>` into the head once, and holds
 * the canvas until they apply. The editor can preload them with the canvas chunk.
 */
export const WORKFLOW_CANVAS_STYLESHEETS: readonly string[] = [xyflowStylesheet, canvasStylesheet];

function CanvasStylesheets() {
  return WORKFLOW_CANVAS_STYLESHEETS.map((href) => (
    <link href={href} key={href} precedence="workflow-canvas" rel="stylesheet" />
  ));
}

/** "No steps yet", on the canvas frame. It eases in on first view only. */
function EmptyCanvas() {
  return (
    <section
      aria-label={WORKFLOW_COPY.canvas}
      className="flex size-full items-center justify-center bg-muted/40 select-none"
      data-slot="workflow-canvas"
    >
      <div className="animate-enter">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Icon icon={flowIcon} />
            </EmptyMedia>
            <EmptyTitle>{WORKFLOW_COPY.noStepsTitle}</EmptyTitle>
            <EmptyDescription>{WORKFLOW_COPY.noStepsDescription}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    </section>
  );
}

/**
 * The workflow's steps as a graph. Load it with `preloadable()` in the editor's
 * chunk; it never belongs in cold entry. The editor refits it when the detail dock changes width.
 */
export function WorkflowCanvas(props: WorkflowCanvasProps) {
  return (
    <>
      <CanvasStylesheets />
      {props.view.nodes.length === 0 ? (
        <EmptyCanvas />
      ) : (
        <ReactFlowProvider>
          <Graph {...props} />
        </ReactFlowProvider>
      )}
    </>
  );
}
