import { POLICY_FIELDS } from "@comp/core/records";
import type { EntityTableColumn } from "@comp/ui/patterns/entity-sheet";
import { REVIEW_FREQUENCIES } from "@comp/core/compliance";
import { Button } from "@comp/ui/components/button";
import { Field, FieldError } from "@comp/ui/components/field";
import { Markdown } from "@comp/ui/components/markdown";
import { Textarea } from "@comp/ui/components/textarea";
import { SkeletonLine } from "@comp/ui/patterns/skeleton-lines";
import {
  EntityAction,
  EntityHeader,
  EntitySection,
  EntitySheet,
} from "@comp/ui/patterns/entity-sheet";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import {
  labelOf,
  POLICY_STATUS_LABELS,
  REVIEW_FREQUENCY_LABELS,
  VERSION_STATUS_LABELS,
} from "../../lib/compliance/labels.ts";
import { isCountingCheck } from "../../lib/compliance/people.ts";
import {
  acknowledgePolicyMutation,
  decideVersionMutation,
  draftVersionMutation,
  policiesCollection,
  pickedPolicyControls,
  policyControlsMutation,
  policyVersionQuery,
} from "../../lib/compliance/policies.ts";
import {
  type DriftLine,
  driftDraftLine,
  driftedFacts,
  driftLines,
  observedTools,
} from "../../lib/compliance/policy-drift.ts";
import type {
  Control,
  Person,
  Policy,
  PolicyControl,
  PolicyVersion,
} from "../../lib/compliance/rows.ts";
import { useOpenRecord, useRecordSheet } from "../../lib/records.ts";
import { ControlPicker, pickableControls } from "../compliance/control-picker.tsx";
import {
  counted,
  DayDetail,
  MemberDetail,
  SheetList,
  shortDate,
  useSave,
} from "../compliance/sheet-parts.tsx";
import {
  byId,
  isManager,
  type Member,
  useControls,
  useMembers,
  usePeople,
  usePersonChecks,
  usePolicies,
  usePolicyControls,
  usePolicyVersions,
  useTasks,
  useVendors,
  useConnections,
} from "../compliance/use-compliance.ts";
import { ControlState, MemberAvatar, PersonMark, Word } from "../compliance/visuals.tsx";
import { RecordAgentTab, useRecordChat } from "../records/agent-tab.tsx";
import {
  ChoiceDetail,
  DetailList,
  DetailRow,
  ProseDetail,
  TextDetail,
} from "../records/detail-fields.tsx";
import { signedCount } from "./policies-table.tsx";
import { useMinuteClock } from "../../lib/minute-clock.ts";

/**
 * A policy's sheet (`?sheet=policy:<id>`), mounted once in the shell (spec 4.6): its details,
 * the published text beside any draft, the controls it proves, who has signed, and its agent.
 */
export default function PolicySheet({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const record = useRecordSheet("policy");
  const { rows: policies, loading } = usePolicies(workspaceId);
  const { rows: versions } = usePolicyVersions(workspaceId);
  const { rows: links } = usePolicyControls(workspaceId);
  const { rows: controls } = useControls(workspaceId);
  const { rows: people } = usePeople(workspaceId);
  const { rows: checks } = usePersonChecks(workspaceId);
  const { rows: tasks } = useTasks(workspaceId);
  const { rows: vendors } = useVendors(workspaceId);
  const { rows: connections } = useConnections(workspaceId);
  const { members, memberOf, roleOf } = useMembers(workspaceId);
  const openRecord = useOpenRecord();
  const current = policies.find((row) => row.id === record.id);
  const { set } = useSave<Policy>(policiesCollection(workspaceId), current?.id ?? null);
  const now = new Date(useMinuteClock());

  const agent = useRecordChat({ kind: "policy", recordId: record.id ?? "", userId, workspaceId });

  const acknowledge = useMutation({
    ...acknowledgePolicyMutation,
    onSuccess: () => toast.success("Acknowledged"),
    onError: (error) => toast.error(error.message),
  });

  const saveControls = useMutation({
    ...policyControlsMutation,
    onError: (error) => toast.error(error.message),
  });

  const mine = current
    ? versions
        .filter((version) => version.policy_id === current.id)
        .toSorted((a, b) => b.revision - a.revision)
    : [];

  const published = mine.find((version) => version.id === current?.published_version_id);
  const draft = mine.find((version) => version.status === "draft" || version.status === "approved");
  const controlsById = byId(controls);
  const myLinks = current ? links.filter((link) => link.policy_id === current.id) : [];
  const signed = current ? signedCount(current, people, checks, now) : { signed: 0, all: 0 };
  const me = people.find((person) => person.user_id === userId);

  const acknowledged =
    me !== undefined &&
    published !== undefined &&
    checks.some(
      (check) =>
        check.person_id === me.id &&
        check.kind === "policy_acknowledgement" &&
        check.subject_id === published.id &&
        isCountingCheck(check, now),
    );

  const canDecide = current
    ? current.approver_user_id === userId || isManager(roleOf(userId))
    : false;

  const owner = memberOf(current?.owner_user_id);

  // The facts the hub found drifting (open drift tasks), with the tools seen in use.
  const drift = current
    ? driftLines(
        current.facts,
        driftedFacts(tasks, current.id),
        observedTools(vendors, connections),
      )
    : [];

  // When a person acknowledged the published version, or null while they have not.
  const signedAt = (person: Person) => {
    const check = published
      ? checks.find(
          (entry) =>
            entry.person_id === person.id &&
            entry.kind === "policy_acknowledgement" &&
            entry.subject_id === published.id &&
            isCountingCheck(entry, now),
        )
      : undefined;

    return check ? (check.decided_at ?? check.created_at) : null;
  };

  return (
    <EntitySheet
      header={
        current ? (
          <EntityHeader
            actions={
              published && me && !acknowledged ? (
                <EntityAction
                  loading={acknowledge.isPending}
                  onClick={() => acknowledge.mutate({ workspaceId, policyId: current.id })}
                >
                  Acknowledge
                </EntityAction>
              ) : null
            }
            menu={
              current.status === "archived" || !isManager(roleOf(userId))
                ? []
                : [
                    {
                      id: "archive",
                      label: "Archive",
                      onSelect: () => set({ status: "archived" }),
                    },
                  ]
            }
            status={
              acknowledged
                ? "Acknowledged"
                : drift.length > 0
                  ? `${labelOf(POLICY_STATUS_LABELS, current.status)} · Drifted`
                  : labelOf(POLICY_STATUS_LABELS, current.status)
            }
            title={current.name}
          />
        ) : null
      }
      label="Policy"
      loading={record.isOpen && !current && loading}
      onClose={() => void record.close()}
      onTabChange={(tab) => void record.setTab(tab)}
      open={record.isOpen}
      facts={
        current
          ? [
              {
                kind: "status",
                label: "Status",
                value: labelOf(POLICY_STATUS_LABELS, current.status),
              },
              {
                kind: "person",
                label: "Owner",
                value: owner ? (
                  <>
                    <MemberAvatar member={owner} />
                    <span className="truncate">{owner.name}</span>
                  </>
                ) : (
                  "—"
                ),
              },
              {
                kind: "due",
                label: "Next review",
                value: shortDate(current.next_review_at) ?? "—",
              },
              {
                kind: "count",
                label: "Signed",
                value: published ? `${signed.signed} of ${signed.all}` : "Not published",
              },
            ]
          : []
      }
      tab={record.tab}
      tabs={[
        {
          id: "overview",
          label: "Overview",
          content: current ? (
            <>
              {drift.length > 0 ? (
                <DriftSection
                  draft={draft?.source === "drift" ? draft : undefined}
                  lines={drift}
                  onOpenDraft={() => void record.setTab("document")}
                />
              ) : null}
              <EntitySection label="Details">
                <DetailList columns={2}>
                  <DetailRow label="Name">
                    <TextDetail
                      onSave={(value) => value && set({ name: value })}
                      spec={POLICY_FIELDS.name}
                      value={current.name}
                    />
                  </DetailRow>
                  <DetailRow label="Owner">
                    <MemberDetail
                      label="Owner"
                      members={members}
                      none="No owner"
                      onSave={(value) => set({ owner_user_id: value })}
                      value={current.owner_user_id}
                    />
                  </DetailRow>
                  <DetailRow label="Approver">
                    <MemberDetail
                      label="Approver"
                      members={members}
                      none="No approver"
                      onSave={(value) => set({ approver_user_id: value })}
                      value={current.approver_user_id}
                    />
                  </DetailRow>
                  <DetailRow label="Review">
                    <ChoiceDetail
                      label="Review"
                      onSave={(value) => value && set({ review_frequency: value })}
                      options={REVIEW_FREQUENCIES.map((value) => ({
                        value,
                        label: labelOf(REVIEW_FREQUENCY_LABELS, value),
                      }))}
                      value={current.review_frequency}
                    />
                  </DetailRow>
                  <DetailRow label="Next review">
                    <DayDetail
                      label="Next review"
                      onSave={(value) => set({ next_review_at: value })}
                      value={current.next_review_at}
                    />
                  </DetailRow>
                </DetailList>
              </EntitySection>
              <EntitySection label="Description">
                <ProseDetail
                  onSave={(value) => set({ description: value })}
                  placeholder="What this policy is for…"
                  spec={POLICY_FIELDS.description}
                  value={current.description}
                />
              </EntitySection>
            </>
          ) : null,
        },
        {
          id: "document",
          label: "Document",
          content: current ? (
            <PolicyDocument
              canDecide={canDecide}
              draft={draft}
              key={`${current.id}:${draft?.id ?? "none"}`}
              policy={current}
              published={published}
              workspaceId={workspaceId}
            />
          ) : null,
        },
        {
          id: "controls",
          label: "Controls",
          count: myLinks.length,
          content: current ? (
            <SheetList
              actions={
                <ControlPicker
                  controls={pickableControls(controls)}
                  label="Controls"
                  onChange={(ids) =>
                    saveControls.mutate({
                      workspaceId,
                      policyId: current.id,
                      controls: pickedPolicyControls(myLinks, ids),
                    })
                  }
                  value={myLinks.map((link) => link.control_id)}
                />
              }
              columns={policyControlColumns({ controlsById })}
              empty="It proves no control yet."
              getRowId={(row) => row.control_id}
              label="Controls"
              onRowClick={(row) => void openRecord("control", row.control_id)}
              rows={myLinks}
              summary={counted(myLinks.length, "control")}
            />
          ) : null,
        },
        {
          id: "signatures",
          label: "Signatures",
          content: current ? (
            <SheetList
              columns={signatureColumns({ signedAt, memberOf })}
              empty="No one works here yet."
              getRowId={(row) => row.id}
              label="Signatures"
              onRowClick={(row) => void openRecord("person", row.id)}
              rows={people.filter((person) => !person.archived_at && person.status !== "left")}
              summary={
                published
                  ? `${signed.signed} of ${signed.all} signed`
                  : "Signatures start once it is published."
              }
            />
          ) : null,
        },
        {
          id: "agent",
          label: "Agent",
          onIntent: () => agent.warm(),
          content: current ? (
            <RecordAgentTab
              name={current.name}
              key={current.id}
              kind="policy"
              recordId={current.id}
              userId={userId}
              workspaceId={workspaceId}
            />
          ) : null,
        },
      ]}
    />
  );
}

/**
 * The Document tab: the published text, and beside it the draft when there is one. A member
 * writes a draft and submits it for review; the approver publishes or declines it.
 */
/** Writes a draft of the policy in Markdown and submits it for review. */
function DraftEditor({
  initial,
  policyId,
  workspaceId,
  onClose,
}: {
  initial: string;
  policyId: string;
  workspaceId: string;
  onClose: () => void;
}) {
  const submit = useMutation({
    ...draftVersionMutation,
    onSuccess: () => {
      onClose();
      toast.success("Submitted for review");
    },
    onError: (error) => toast.error(error.message),
  });

  const form = useForm({
    defaultValues: { body: initial },
    validationLogic: revalidateLogic({ mode: "submit", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      await submit.mutateAsync({ workspaceId, policyId, body: value.body }).catch(() => undefined);
    },
  });

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <form.Field
        name="body"
        validators={{
          onDynamic: ({ value }) => (value.trim() ? undefined : "Write the policy text"),
        }}
      >
        {(field) => (
          <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
            <Textarea
              aria-label="Draft text"
              className="min-h-64"
              onBlur={field.handleBlur}
              onChange={(event) => field.handleChange(event.target.value)}
              placeholder="Write the policy in Markdown…"
              value={field.state.value}
            />
            {field.state.meta.errors.length > 0 ? (
              <FieldError>{String(field.state.meta.errors[0])}</FieldError>
            ) : null}
          </Field>
        )}
      </form.Field>
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(submitting) => (
          <div className="flex justify-end gap-2">
            <Button onClick={onClose} size="sm" type="button" variant="ghost">
              Cancel
            </Button>
            <Button loading={submitting} size="sm" type="submit">
              Submit for review
            </Button>
          </div>
        )}
      </form.Subscribe>
    </form>
  );
}

function PolicyDocument({
  policy,
  published,
  draft,
  canDecide,
  workspaceId,
}: {
  policy: Policy;
  published: PolicyVersion | undefined;
  draft: PolicyVersion | undefined;
  canDecide: boolean;
  workspaceId: string;
}) {
  // The text the editor opens with, while it is open.
  const [writing, setWriting] = useState<string | null>(null);

  const publishedBody = useQuery({
    ...policyVersionQuery(policy.id, published?.id ?? ""),
    enabled: published !== undefined,
  });

  const draftBody = useQuery({
    ...policyVersionQuery(policy.id, draft?.id ?? ""),
    enabled: draft !== undefined,
  });

  const decide = useMutation({
    ...decideVersionMutation,
    onSuccess: (_, { decision }) =>
      toast.success(decision === "publish" ? "Published" : "Declined"),
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="flex min-w-0 flex-col group-data-[mode=sheet]/adaptive-sheet:flex-row">
      <EntitySection label={published ? `Published · revision ${published.revision}` : "Published"}>
        {published ? (
          publishedBody.data ? (
            <Markdown>{publishedBody.data.body}</Markdown>
          ) : (
            <SkeletonLine width="64" />
          )
        ) : (
          <p className="text-pretty text-muted-foreground">Nothing published yet.</p>
        )}
      </EntitySection>
      <EntitySection
        action={
          writing === null ? (
            <Button
              onClick={() => setWriting(draftBody.data?.body ?? publishedBody.data?.body ?? "")}
              size="sm"
              variant="outline"
            >
              {draft ? "Edit draft" : "Write a draft"}
            </Button>
          ) : null
        }
        label={draft ? `Draft · ${labelOf(VERSION_STATUS_LABELS, draft.status)}` : "Draft"}
      >
        {draft && driftDraftLine(policy, draft) ? (
          <p className="text-pretty font-medium">{driftDraftLine(policy, draft)}</p>
        ) : null}
        {writing !== null ? (
          <DraftEditor
            initial={writing}
            onClose={() => setWriting(null)}
            policyId={policy.id}
            workspaceId={workspaceId}
          />
        ) : draft ? (
          <>
            {draftBody.data ? (
              <Markdown>{draftBody.data.body}</Markdown>
            ) : (
              <SkeletonLine width="64" />
            )}
            {canDecide ? (
              <div className="flex justify-end gap-2">
                <Button
                  loading={decide.isPending && decide.variables?.decision === "decline"}
                  onClick={() =>
                    decide.mutate({
                      workspaceId,
                      policyId: policy.id,
                      versionId: draft.id,
                      decision: "decline",
                    })
                  }
                  size="sm"
                  variant="ghost"
                >
                  Decline
                </Button>
                <Button
                  loading={decide.isPending && decide.variables?.decision === "publish"}
                  onClick={() =>
                    decide.mutate({
                      workspaceId,
                      policyId: policy.id,
                      versionId: draft.id,
                      decision: "publish",
                    })
                  }
                  size="sm"
                >
                  Approve and publish
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <p className="text-pretty text-muted-foreground">No draft.</p>
        )}
      </EntitySection>
    </div>
  );
}

/**
 * A drifted policy (spec 9.4): each fact whose tool the workspace no longer uses, the tools seen
 * in use instead, and the drift draft when the agent has written one for the approver.
 */
function DriftSection({
  lines,
  draft,
  onOpenDraft,
}: {
  lines: readonly DriftLine[];
  draft: PolicyVersion | undefined;
  onOpenDraft: () => void;
}) {
  return (
    <EntitySection
      action={
        draft ? (
          <Button onClick={onOpenDraft} size="sm" variant="outline">
            Review draft
          </Button>
        ) : null
      }
      label="Drift"
    >
      <ul className="flex flex-col gap-1">
        {lines.map((line) => (
          <li className="flex min-w-0 flex-col" key={line.fact}>
            <span className="truncate font-medium">{line.label}</span>
            <span className="text-pretty text-muted-foreground">
              {`The policy names ${line.stated ?? "no tool"}. In use: ${
                line.observed.length > 0 ? line.observed.join(", ") : "none seen"
              }.`}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-pretty text-muted-foreground">
        {draft
          ? "Comp AI drafted a new version for the approver to publish or decline."
          : "Comp AI drafts a new version for the approver. Nothing changes until it is published."}
      </p>
    </EntitySection>
  );
}

/** The controls a policy proves, with their state. */
function policyControlColumns({
  controlsById,
}: {
  readonly controlsById: ReadonlyMap<string, Control>;
}): readonly EntityTableColumn<PolicyControl>[] {
  return [
    {
      id: "scf",
      header: "SCF id",
      width: "20%",
      cell: (row) => (
        <span className="font-mono text-xs tabular-nums">
          {controlsById.get(row.control_id)?.scf_id ?? ""}
        </span>
      ),
    },
    {
      id: "name",
      header: "Control",
      width: "50%",
      cell: (row) => (
        <span className="truncate">{controlsById.get(row.control_id)?.name ?? ""}</span>
      ),
    },
    {
      id: "state",
      header: "State",
      cell: (row) => (
        <ControlState state={controlsById.get(row.control_id)?.state ?? "incomplete"} />
      ),
    },
  ];
}

/** Who has signed the published version. */
function signatureColumns({
  signedAt,
  memberOf,
}: {
  readonly signedAt: (person: Person) => string | null;
  readonly memberOf: (id: string | null) => Member | null;
}): readonly EntityTableColumn<Person>[] {
  return [
    {
      id: "name",
      header: "Person",
      width: "50%",
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2">
          <PersonMark memberOf={memberOf} person={row} />
          <span className="truncate">{row.name}</span>
        </span>
      ),
    },
    {
      id: "state",
      header: "Signed",
      cell: (row) => {
        const at = signedAt(row);

        return at === null ? <Word muted>Not yet</Word> : <Word>{shortDate(at) ?? "Signed"}</Word>;
      },
    },
  ];
}
