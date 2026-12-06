import type { CSSProperties } from "react";
import { EditorChatPane } from "../workflows/editor-chat-pane.tsx";
import { browserWidthStore, useEditorLayout } from "../workflows/editor-layout.ts";
import { PANES, paneStore, useChatPaneWidth } from "../workflows/pane-resize.ts";
import { PageBreadcrumb } from "../shell/page-breadcrumb.tsx";
import { DropdownMenuItem } from "@comp/ui/components/dropdown-menu";

import {
  Table,
  TableBody,
  TableRow,
  TableHead,
  TableHeader,
  TableCell,
} from "@comp/ui/components/table";

import { checkFiles, toAttachment } from "../../lib/attachments.ts";
import { workspacePolicyText } from "@comp/compliance/policy-facts";
import { PageShell, PageShellActions } from "@comp/ui/patterns/page-shell";
import { Separator } from "@comp/ui/components/separator";
import { WorkspacePageHeader } from "../shell/page-header.tsx";
import { PolicyDocument } from "./policy-document.tsx";
import { PublishedDetail } from "./published-detail.tsx";
import { RunList } from "../workflows/list-record-runs-dialog.tsx";

import { draftPolicyPrompt } from "../../lib/record-agent.ts";

import type { EntityTableColumn } from "@comp/ui/patterns/entity-sheet";
import { REVIEW_FREQUENCIES } from "@comp/core/compliance";
import { Button } from "@comp/ui/components/button";

import { SkeletonLine } from "@comp/ui/patterns/skeleton-lines";
import { EntitySection } from "@comp/ui/patterns/entity-sheet";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Suspense, useDeferredValue, useState } from "react";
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
  policiesCollection,
  pickedPolicyControls,
  policyControlsMutation,
  policyVersionQuery,
} from "../../lib/compliance/policies.ts";
import {
  type DriftLine,
  driftedFacts,
  driftLines,
  observedTools,
} from "../../lib/compliance/policy-drift.ts";
import { recordTaskRows } from "../../lib/compliance/tasks.ts";
import type {
  Control,
  Person,
  PolicyVersion,
  Policy,
  PolicyControl,
} from "../../lib/compliance/rows.ts";
import { useOpenRecord } from "../../lib/records.ts";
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
import { ControlState, PersonMark, Word } from "../compliance/visuals.tsx";
import { RecordAgentTab, useRecordChat } from "../records/agent-tab.tsx";
import { ChoiceDetail, DetailRow } from "../records/detail-fields.tsx";
import { signedCount } from "./policies-table.tsx";
import { useMinuteClock } from "../../lib/minute-clock.ts";

export default function PolicyWorkspace({
  record,
  close,
  setTab,
  userId,
  workspaceId,
}: {
  record: { id: string; tab: string };
  close: () => void;
  setTab: (tab: string) => void;
  userId: string;
  workspaceId: string;
}) {
  const { rows: policies, loading } = usePolicies(workspaceId);
  const { rows: versions } = usePolicyVersions(workspaceId);
  const { rows: links } = usePolicyControls(workspaceId);
  const { rows: controls } = useControls(workspaceId);
  const { rows: people } = usePeople(workspaceId);
  const { rows: checks } = usePersonChecks(workspaceId);
  const { rows: tasks } = useTasks(workspaceId);
  const { rows: vendors } = useVendors(workspaceId);
  const { rows: connections } = useConnections(workspaceId);
  const { members, memberOf, roleOf, nameOf } = useMembers(workspaceId);
  const openRecord = useOpenRecord();
  const current = policies.find((row) => row.id === record.id);
  const { set } = useSave<Policy>(policiesCollection(workspaceId), current?.id ?? null);
  const now = new Date(useMinuteClock());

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

  // The facts the hub found drifting (open drift tasks), with the tools seen in use.
  const drift = current
    ? driftLines(
        current.facts,
        driftedFacts(recordTaskRows(tasks), current.id),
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

  const chat = useRecordChat({ kind: "policy", recordId: record.id, userId, workspaceId });
  const [widthStore] = useState(browserWidthStore);
  const split = useEditorLayout(widthStore) === "split";
  const chatWidth = useChatPaneWidth();

  const paneStyle: CSSProperties & Record<typeof PANES.chat.cssVar, string> = {
    [PANES.chat.cssVar]: `${chatWidth}px`,
  };

  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null);
  const [editingBase, setEditingBase] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [mobilePanel, setMobilePanel] = useState(record.tab === "agent");

  const latest =
    mine.find((v) => v.status === "draft" || v.status === "approved" || v.status === "published") ??
    mine[0];

  const selectVersion = (id: string | null) => {
    setEditingBase(null);
    setSelected(id);
  };

  const version = editingBase
    ? mine.find((v) => v.id === editingBase)
    : (mine.find((v) => v.id === selected) ?? latest);

  const newerVersion = Boolean(editingBase && latest && editingBase !== latest.id);

  const body = useQuery({
    ...policyVersionQuery(record.id, version?.id ?? ""),
    enabled: Boolean(version),
  });

  // The version on screen. A new version, such as the agent's edit, replaces it only once its
  // text has loaded and its document is ready, so the page never blanks to a skeleton.
  const [loadedId, setLoadedId] = useState(version?.id);

  if (loadedId !== version?.id && (!version || body.data)) setLoadedId(version?.id);

  const shownId = useDeferredValue(loadedId);
  const shown = mine.find((v) => v.id === shownId) ?? version;

  const shownBody = useQuery({
    ...policyVersionQuery(record.id, shown?.id ?? ""),
    enabled: Boolean(shown),
  });

  const tools = observedTools(vendors, connections);

  const starter =
    current?.template_key && shown?.revision === 1 && shown.status === "draft" && shownBody.data
      ? workspacePolicyText(shownBody.data.body, (fact) => tools.get(fact) ?? [])
      : null;

  const panel = record.tab === "document" || record.tab === "overview" ? "agent" : record.tab;

  const showPanel = (tab: string) => {
    if (split && paneStore.collapsed("chat")) paneStore.setCollapsed("chat", false);
    setTab(tab);
    setMobilePanel(true);
  };

  const personalize = () => {
    if (!current) return;
    showPanel("agent");
    chat.ask(draftPolicyPrompt(current.name));
  };

  if (!current)
    return (
      <PageShell contained>
        <WorkspacePageHeader>
          <Button size="sm" variant="ghost" onClick={close}>
            Back
          </Button>
          {loading ? "Loading policy…" : "Policy unavailable"}
        </WorkspacePageHeader>
      </PageShell>
    );

  return (
    <PageShell contained width="full">
      <WorkspacePageHeader>
        <PageBreadcrumb to="/policies" parent="Policies" title={current.name}>
          <span className="text-sm text-muted-foreground">
            {labelOf(POLICY_STATUS_LABELS, current.status)}
          </span>
        </PageBreadcrumb>
        <PageShellActions className="app-region-no-drag flex-nowrap">
          {!split && (
            <Button size="sm" variant="outline" onClick={() => setMobilePanel(!mobilePanel)}>
              {mobilePanel ? "Document" : "Assistant"}
            </Button>
          )}
          <div ref={setActionSlot} />
        </PageShellActions>
      </WorkspacePageHeader>
      <div
        ref={widthStore.ref}
        data-pane-frame=""
        style={paneStyle}
        className="-mx-(--page-pad) -mb-6 flex min-h-0 flex-1 md:-mb-10"
      >
        <EditorChatPane
          split={split}
          visible={split || mobilePanel}
          label="Policy assistant"
          openLabel="Open policy chat"
        >
          <div className={panel === "agent" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
            <RecordAgentTab
              kind="policy"
              name={current.name}
              recordId={current.id}
              userId={userId}
              workspaceId={workspaceId}
            />
          </div>
          {panel === "workflows" && (
            <div className="min-h-0 flex-1 overflow-auto mx-4">
              <RunList workspaceId={workspaceId} kind="policy" subjectId={current.id} />
            </div>
          )}
          {panel === "controls" && (
            <div className="min-h-0 flex-1 overflow-auto">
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
            </div>
          )}
          {panel === "signatures" && (
            <div className="min-h-0 flex-1 overflow-auto">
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
            </div>
          )}
        </EditorChatPane>
        <div hidden={!split && mobilePanel} className="min-w-0 flex-1 overflow-y-auto">
          <article className="mx-auto flex w-full max-w-200 flex-col gap-6 px-6 pt-12 pb-16">
            <h1>
              <input
                aria-label="Policy name"
                className="w-full min-w-0 bg-transparent text-3xl font-semibold tracking-tight outline-none"
                defaultValue={current.name}
                key={current.name}
                onBlur={(e) => {
                  const name = e.target.value.trim();

                  if (name && name !== current.name) set({ name });
                  else e.target.value = current.name;
                }}
                maxLength={200}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
              />
            </h1>
            <dl className="grid grid-cols-1 gap-x-8 text-sm xl:grid-cols-2">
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

              <DetailRow label="Version">
                <ChoiceDetail
                  label="Version"
                  value={version?.id ?? null}
                  none="New draft"
                  options={mine.map((v) => ({
                    value: v.id,
                    label: `v${v.revision} · ${labelOf(VERSION_STATUS_LABELS, v.status)}`,
                  }))}
                  onSave={selectVersion}
                />
              </DetailRow>
              <DetailRow label="Classification">
                <ChoiceDetail
                  label="Classification"
                  value={current.classification ?? "internal"}
                  options={["public", "internal", "confidential", "restricted"].map((value) => ({
                    value,
                    label: value[0]?.toUpperCase() + value.slice(1),
                  }))}
                  onSave={(value) => value && set({ classification: value })}
                />
              </DetailRow>
              <DetailRow label="Applies to">
                <ChoiceDetail
                  label="Applies to"
                  value={current.audience ?? "everyone"}
                  options={[
                    { value: "everyone", label: "Everyone" },
                    { value: "employees", label: "Employees" },
                    { value: "employees_and_contractors", label: "Employees and contractors" },
                  ]}
                  onSave={(value) => value && set({ audience: value })}
                />
              </DetailRow>
              <DetailRow label="Published">
                <PublishedDetail
                  policy={current}
                  published={published}
                  publishable={draft}
                  canDecide={canDecide}
                />
              </DetailRow>
              <DetailRow label="Signed">
                {signed.signed} of {signed.all}
              </DetailRow>
            </dl>
            <Separator />
            {drift.length > 0 && (
              <DriftSection
                lines={drift}
                draft={draft?.source === "drift" ? draft : undefined}
                onOpenDraft={() => selectVersion(draft?.id ?? null)}
              />
            )}
            {shown && !shownBody.data ? (
              shownBody.isError ? (
                <Button variant="outline" onClick={() => void shownBody.refetch()}>
                  Retry loading version
                </Button>
              ) : (
                <SkeletonLine width="64" />
              )
            ) : (
              <Suspense fallback={<SkeletonLine width="64" />}>
                <PolicyDocument
                  key={`${current.id}/${shown?.id ?? "new"}`}
                  menuSlot={actionSlot}
                  menuItems={
                    <>
                      {published && me && !acknowledged && (
                        <DropdownMenuItem
                          onClick={() => acknowledge.mutate({ workspaceId, policyId: current.id })}
                        >
                          Acknowledge
                        </DropdownMenuItem>
                      )}
                      {panel !== "agent" && (
                        <DropdownMenuItem onClick={() => showPanel("agent")}>
                          Policy chat
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onClick={() => showPanel("workflows")}>
                        Workflow runs
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => showPanel("controls")}>
                        Linked controls
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => showPanel("signatures")}>
                        Signatures
                      </DropdownMenuItem>
                      {current.status !== "archived" && isManager(roleOf(userId)) && (
                        <DropdownMenuItem onClick={() => set({ status: "archived" })}>
                          Archive policy
                        </DropdownMenuItem>
                      )}
                    </>
                  }
                  policy={current}
                  userId={userId}
                  version={shown}
                  initial={shownBody.data?.body ?? ""}
                  starter={starter}
                  historical={Boolean(
                    !editingBase && shown && shown.id === version?.id && shown.id !== latest?.id,
                  )}
                  onEdit={() => setEditingBase(shown?.id ?? "new")}
                  onClean={() => {
                    if (!newerVersion) setEditingBase(null);
                  }}
                  newerVersion={newerVersion}
                  canDecide={canDecide}
                  onSaved={() => selectVersion(null)}
                  previous={mine.find((v) => v.revision < (shown?.revision ?? 0))}
                  onUpload={(file) => {
                    const checked = checkFiles([file], 0);

                    if (checked.refused[0]) {
                      toast.error(checked.refused[0]);

                      return;
                    }

                    showPanel("agent");
                    chat.ask(
                      {
                        title: `Import ${file.name}`,
                        text: `Import this file into the policy "${current.name}" as Markdown. Preserve the document’s wording and headings. Save a new draft version for review.`,
                      },
                      [toAttachment(file)],
                    );
                  }}
                  onDraft={personalize}
                  onAsk={(text) => {
                    showPanel("agent");
                    chat.ask({
                      title: "Discuss policy passage",
                      text: `Explain this passage from our policy and suggest any improvements based on our workspace memory.\n\n${text}`,
                    });
                  }}
                />
              </Suspense>
            )}
            {mine.length > 0 && (
              <>
                <Separator />
                <h2 className="text-lg font-medium">Version history</h2>
                <Table>
                  <TableHeader>
                    <TableRow>
                      {["Version", "Date", "Changed by", "Status"].map((label) => (
                        <TableHead key={label}>{label}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {mine.map((v) => (
                      <TableRow key={v.id}>
                        <TableCell>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={(event) => {
                              selectVersion(v.id);
                              event.currentTarget
                                .closest("article")
                                ?.parentElement?.scrollTo({ top: 0 });
                            }}
                          >
                            v{v.revision}
                          </Button>
                        </TableCell>
                        <TableCell>{shortDate(v.created_at)}</TableCell>
                        <TableCell>
                          {v.source === "member"
                            ? (nameOf(v.created_by_id) ?? "Member")
                            : "Comp AI"}
                        </TableCell>
                        <TableCell>{labelOf(VERSION_STATUS_LABELS, v.status)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </>
            )}
          </article>
        </div>
      </div>
    </PageShell>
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
