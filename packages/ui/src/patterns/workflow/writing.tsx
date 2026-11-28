import { Badge } from "../../components/badge";
import { DotMatrix } from "../dot-matrix";
import { WORKFLOW_COPY } from "./copy";
import type { StepWriting } from "./types";

// A step the agent writes now (spec 8.4), in monochrome. The outline is in
// workflow-canvas.css: dashed while the step is added, solid while it is
// edited, and one 300ms fade when the call lands. The card wears the mono
// `BorderBeam` while it is written (workflow-node.tsx). This pill names what
// happens, above the card's top-right corner and outside its box, so the card
// and its edges keep their place.

/** "Writing" while a step is added, "Editing" while it changes. Hidden while it settles. */
export function WritingPill({ phase }: { phase: StepWriting["phase"] }) {
  if (phase === "settling") return null;

  return (
    <span
      className="pointer-events-none absolute right-1 bottom-full z-10 mb-1.5"
      data-slot="workflow-writing-pill"
    >
      <Badge className="bg-card shadow-xs" variant="outline">
        <DotMatrix decorative />
        {phase === "adding" ? WORKFLOW_COPY.writing : WORKFLOW_COPY.editing}
      </Badge>
    </span>
  );
}
