import { cn } from "../../lib/utils";
import { EntityLogo } from "../../components/entity-logo";
import { Icon } from "../../components/icon";
import { STEP_KIND_ICON, soleApp, TRIGGER_ICON } from "./kind-icons";
import type { TriggerKind, WorkflowStepView } from "./types";

const SIZES = {
  sm: { box: "size-6 rounded-md", logo: "xs" },
  md: { box: "size-7 rounded-md", logo: "sm" },
  lg: { box: "size-8 rounded-md", logo: "sm" },
} as const;

/**
 * The tile before a step's name: the kind's icon on `bg-muted`, the same for
 * every kind, or the logo of the one connected app the step uses.
 */
export function StepTile({
  step,
  size = "md",
}: {
  step: Pick<WorkflowStepView, "kind" | "grants">;
  size?: keyof typeof SIZES;
}) {
  const app = soleApp(step);
  const sizes = SIZES[size];

  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center",
        sizes.box,
        app ? "bg-background ring-1 ring-foreground/10" : "bg-muted text-foreground",
      )}
      data-slot="workflow-step-tile"
    >
      {app ? (
        <EntityLogo name={app.name} size={sizes.logo} src={app.logo} />
      ) : (
        <Icon icon={STEP_KIND_ICON[step.kind]} />
      )}
    </span>
  );
}

/** The trigger's disc: a round tile with the first trigger's icon. */
export function TriggerTile({ kind, size = "sm" }: { kind: TriggerKind; size?: "sm" | "md" }) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-muted text-foreground",
        size === "sm" ? "size-6" : "size-7",
      )}
      data-slot="workflow-trigger-tile"
    >
      <Icon icon={TRIGGER_ICON[kind]} className="size-3.5" />
    </span>
  );
}
