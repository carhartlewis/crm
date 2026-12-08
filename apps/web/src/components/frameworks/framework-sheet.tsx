import type { EntityTableColumn } from "@comp/ui/patterns/entity-sheet";
import { Button } from "@comp/ui/components/button";
import { ScoreHistory } from "@comp/ui/patterns/score-history";
import { SkeletonLine } from "@comp/ui/patterns/skeleton-lines";
import { EntityHeader, EntitySection, EntitySheet } from "@comp/ui/patterns/entity-sheet";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { controlsOfFramework, isLive, stateCounts } from "../../lib/compliance/derive.ts";
import { requirementDetailQuery } from "../../lib/compliance/frameworks.ts";
import {
  CONTROL_STATE_LABELS,
  CONTROL_STATUS_LABELS,
  labelOf,
  RELATIONSHIP_LABELS,
  SOC2_PROFILE_LABELS,
} from "../../lib/compliance/labels.ts";
import type { Control, Requirement, RequirementControl } from "../../lib/compliance/rows.ts";
import {
  linksByRequirement,
  type RequirementScore,
  requirementScore,
} from "../../lib/compliance/score.ts";
import { HISTORY_DAYS, scoreSeries } from "../../lib/compliance/score-history.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { useOpenRecord, useRecordSheet } from "../../lib/records.ts";
import { counted, SheetList } from "../compliance/sheet-parts.tsx";
import {
  byId,
  useControls,
  useFrameworkScoreDays,
  useRequirementControls,
  useRequirements,
} from "../compliance/use-compliance.ts";
import { ControlState, Word } from "../compliance/visuals.tsx";
import { useFrameworkScores } from "./use-scores.ts";

/** A requirement's place in the score: met, not met, not applicable or no control. */
function requirementState(requirement: Requirement, score: ReturnType<typeof requirementScore>) {
  if (!requirement.mapped) return "No control";

  if (score.score === null) return "Not applicable";

  if (!requirement.scored) return "Not scored";

  return score.met ? "Met" : "Not met";
}

/**
 * A framework's sheet (`?sheet=framework:<id>`), mounted once in the shell (spec 4.9): its
 * score, its requirements with their scores, and its controls. Removed requirements and links
 * are left out, as the score leaves them out (ADR 0067).
 */
export default function FrameworkSheet({ workspaceId }: { userId: string; workspaceId: string }) {
  const record = useRecordSheet("framework");
  const { scored, all, loading } = useFrameworkScores(workspaceId);
  const { rows: requirements } = useRequirements(workspaceId);
  const { rows: links } = useRequirementControls(workspaceId);
  const { rows: controls } = useControls(workspaceId);
  const { rows: scoreDays } = useFrameworkScoreDays(workspaceId);
  const now = useMinuteClock();
  const openRecord = useOpenRecord();
  const [selected, setSelected] = useState<string | null>(null);

  const framework = all.find((row) => row.id === record.id);
  const score = scored.find((entry) => entry.framework.id === record.id)?.score;
  const controlsById = byId(controls);
  const byRequirement = linksByRequirement(links);

  const mine = framework
    ? requirements
        .filter((requirement) => requirement.framework_id === framework.id && isLive(requirement))
        .toSorted((left, right) => left.sort - right.sort)
    : [];

  const controlIds = framework
    ? controlsOfFramework(framework.id, requirements, links)
    : new Set<string>();

  const myControls = controls
    .filter((control) => controlIds.has(control.id))
    .toSorted((left, right) => left.scf_id.localeCompare(right.scf_id));

  const counts = stateCounts(myControls);

  const scoreOf = (requirement: Requirement) =>
    requirementScore(byRequirement.get(requirement.id) ?? [], controlsById);

  const chosen = mine.find((requirement) => requirement.id === selected);

  // Stored days, with today's point the live score above it (spec 4.9).
  const history = framework
    ? scoreSeries(
        scoreDays,
        framework.id,
        new Date(now),
        score ? { percent: score.percent, met: score.met, scored: score.scored } : null,
      )
    : [];

  return (
    <EntitySheet
      header={
        framework ? (
          <EntityHeader
            status={framework.status === "archived" ? "Archived" : undefined}
            title={framework.name}
          />
        ) : null
      }
      label="Framework"
      loading={record.isOpen && !framework && loading}
      onClose={() => void record.close()}
      onTabChange={(tab) => void record.setTab(tab)}
      open={record.isOpen}
      facts={
        framework
          ? [
              {
                kind: "status",
                label: "Score",
                value:
                  score?.percent === null || !score
                    ? "No applicable requirements"
                    : `${score.percent}%`,
              },
              {
                kind: "count",
                label: "Met",
                value: score ? `${score.met} of ${score.scored}` : "—",
              },
              { kind: "count", label: "Controls", value: String(myControls.length) },
              { kind: "count", label: "No control", value: String(score?.unmapped ?? 0) },
            ]
          : []
      }
      tab={record.tab}
      tabs={[
        {
          id: "overview",
          label: "Overview",
          content: framework ? (
            <>
              {framework.description ? (
                <EntitySection label="Description">
                  <p className="whitespace-pre-wrap text-pretty leading-5 select-text">
                    {framework.description}
                  </p>
                </EntitySection>
              ) : null}
              <EntitySection label="Controls by state">
                <dl className="grid grid-cols-2 gap-x-8 gap-y-2 group-data-[mode=sheet]/adaptive-sheet:grid-cols-5">
                  {[...counts].map(([state, count]) => (
                    <div className="flex min-w-0 flex-col gap-1" key={state}>
                      <dt className="truncate text-muted-foreground">
                        {labelOf(CONTROL_STATE_LABELS, state)}
                      </dt>
                      <dd className="font-medium text-lg tabular-nums">{count}</dd>
                    </div>
                  ))}
                </dl>
              </EntitySection>
              <EntitySection label="Score history">
                {history.length > 1 ? (
                  <ScoreHistory
                    label={`${framework.name} score, last ${HISTORY_DAYS} days`}
                    points={history}
                  />
                ) : (
                  <p className="text-pretty text-muted-foreground leading-5">
                    The score is saved at the end of each day. Its history shows from tomorrow.
                  </p>
                )}
              </EntitySection>
              {framework.key === "soc2" ? (
                <EntitySection label="Profiles">
                  <p className="text-muted-foreground">
                    {framework.profiles
                      .map((profile) => labelOf(SOC2_PROFILE_LABELS, profile))
                      .join(", ")}
                  </p>
                </EntitySection>
              ) : null}
              <EntitySection label="How the score works">
                <p className="text-pretty text-muted-foreground leading-5">
                  Each requirement scores the controls it maps, weighted by their link strength and
                  weight. Implemented controls with current evidence count in full; controls in
                  progress count half. The score stays under 100% while any requirement is not met.
                </p>
              </EntitySection>
            </>
          ) : null,
        },
        {
          id: "requirements",
          label: "Requirements",
          count: mine.length,
          content: framework ? (
            <>
              {chosen ? (
                <RequirementPanel
                  controlsById={controlsById}
                  links={byRequirement.get(chosen.id) ?? []}
                  onClose={() => setSelected(null)}
                  onOpenControl={(id) => void openRecord("control", id)}
                  requirement={chosen}
                />
              ) : null}
              <SheetList
                columns={requirementScoreColumns({ scoreOf })}
                empty="This framework has no requirements yet."
                getRowId={(row) => row.id}
                label="Requirements"
                onRowClick={(row) => setSelected(row.id)}
                rows={mine}
                summary={
                  score
                    ? `${score.met} of ${score.scored} met`
                    : counted(mine.length, "requirement")
                }
              />
            </>
          ) : null,
        },
        {
          id: "controls",
          label: "Controls",
          count: myControls.length,
          content: framework ? (
            <ControlList controls={myControls} onOpen={(id) => void openRecord("control", id)} />
          ) : null,
        },
      ]}
    />
  );
}

/** A framework's or a requirement's controls: code, name, state and status. */
export function ControlList({
  controls,
  onOpen,
}: {
  controls: readonly Control[];
  onOpen: (id: string) => void;
}) {
  return (
    <SheetList
      columns={controlColumns()}
      empty="No controls."
      getRowId={(row) => row.id}
      label="Controls"
      onRowClick={(row) => onOpen(row.id)}
      rows={controls}
      summary={counted(controls.length, "control")}
    />
  );
}

/**
 * One requirement: its text (loaded on demand: the shape leaves it out), and the controls of its
 * live links with their relations. A requirement with no text shows its code and name only.
 */
function RequirementPanel({
  requirement,
  links,
  controlsById,
  onOpenControl,
  onClose,
}: {
  requirement: Requirement;
  links: readonly RequirementControl[];
  controlsById: ReadonlyMap<string, Control>;
  onOpenControl: (id: string) => void;
  onClose: () => void;
}) {
  const detail = useQuery(requirementDetailQuery(requirement.id));

  return (
    <EntitySection
      action={
        <Button onClick={onClose} size="sm" variant="ghost">
          Close
        </Button>
      }
      label={`${requirement.code}${requirement.name ? ` · ${requirement.name}` : ""}`}
    >
      {detail.isPending ? (
        <SkeletonLine width="64" />
      ) : detail.data?.text ? (
        <p className="whitespace-pre-wrap text-pretty leading-5 select-text">{detail.data.text}</p>
      ) : null}
      {links.length === 0 ? (
        <p className="text-muted-foreground">No control.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {links.map((link) => {
            const control = controlsById.get(link.control_id);

            return control ? (
              <li className="flex min-w-0 items-center gap-3" key={link.control_id}>
                <button
                  className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none pointer-fine:hover:underline focus-visible:underline"
                  onClick={() => onOpenControl(control.id)}
                  type="button"
                >
                  <span className="shrink-0 font-mono text-xs tabular-nums">{control.scf_id}</span>
                  <span className="truncate">{control.name}</span>
                </button>
                <span className="shrink-0 text-muted-foreground">
                  {labelOf(RELATIONSHIP_LABELS, link.relationship)}
                </span>
                <span className="shrink-0">
                  <ControlState state={control.state} />
                </span>
              </li>
            ) : null;
          })}
        </ul>
      )}
    </EntitySection>
  );
}

/** A framework's requirements with their score and state. */
function requirementScoreColumns({
  scoreOf,
}: {
  readonly scoreOf: (requirement: Requirement) => RequirementScore;
}): readonly EntityTableColumn<Requirement>[] {
  return [
    {
      id: "code",
      header: "Code",
      width: "18%",
      cell: (row) => <span className="truncate font-mono text-xs tabular-nums">{row.code}</span>,
    },
    {
      id: "name",
      header: "Requirement",
      width: "46%",
      cell: (row) => <span className="truncate">{row.name ?? row.code}</span>,
    },
    {
      id: "score",
      header: "Score",
      align: "end",
      cell: (row) => {
        const result = scoreOf(row);

        return result.score === null ? "—" : `${Math.round(result.score * 100)}%`;
      },
    },
    {
      id: "state",
      header: "State",
      cell: (row) => {
        const state = requirementState(row, scoreOf(row));

        return <Word muted={state !== "Met" && state !== "Not met"}>{state}</Word>;
      },
    },
  ];
}

/** Controls: code (an SCF id or a custom control's code), name, state and status. */
function controlColumns(): readonly EntityTableColumn<Control>[] {
  return [
    {
      id: "code",
      header: "Code",
      width: "18%",
      cell: (row) => <span className="font-mono text-xs tabular-nums">{row.scf_id}</span>,
    },
    {
      id: "name",
      header: "Control",
      width: "42%",
      cell: (row) => <span className="truncate">{row.name}</span>,
    },
    { id: "state", header: "State", cell: (row) => <ControlState state={row.state} /> },
    { id: "status", header: "Status", cell: (row) => labelOf(CONTROL_STATUS_LABELS, row.status) },
  ];
}
