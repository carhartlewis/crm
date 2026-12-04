import { DEVICE_STALE_DAYS } from "@comp/core/compliance";
import {
  EntityHeader,
  EntitySection,
  EntitySheet,
  type EntityTableColumn,
} from "@comp/ui/patterns/entity-sheet";
import { useState } from "react";
import {
  canRemoveDevice,
  checkTally,
  type DeviceCheckRow,
  deviceCheckRows,
  deviceState,
  ownPerson,
} from "../../lib/compliance/device-rules.ts";
import {
  DEVICE_CHECK_KIND_LABELS,
  DEVICE_CHECK_REASON_LABELS,
  DEVICE_PLATFORM_LABELS,
  DEVICE_STATE_LABELS,
  labelOf,
} from "../../lib/compliance/labels.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { useOpenRecord, useRecordSheet } from "../../lib/records.ts";
import { SheetList, shortDate } from "../compliance/sheet-parts.tsx";
import { isManager, useDevices, useMembers, usePeople } from "../compliance/use-compliance.ts";
import { RecordLink } from "../compliance/visuals.tsx";
import { DetailList, DetailRow, StaticDetail } from "../records/detail-fields.tsx";
import { CheckInTime, CheckStatusMark, DeviceStateMark } from "./device-visuals.tsx";
import { RemoveDeviceDialog } from "./remove-device-dialog.tsx";

const DATE_TIME = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

/** A date and time, as "Mar 3, 2026, 4:05 PM", or null. */
const dateTime = (value: string | null) => (value ? DATE_TIME.format(new Date(value)) : null);

/** Text the desktop app reported: copyable, on one line. */
function Reported({ value }: { value: string | null }) {
  return (
    <StaticDetail>
      {value ? (
        <span className="truncate select-text" title={value}>
          {value}
        </span>
      ) : null}
    </StaticDetail>
  );
}

/**
 * A device's sheet (`?sheet=device:<id>`), mounted once in the shell (spec 9.6): what the
 * desktop app reported, its person, its state and each check with its result. Its person, owners
 * and admins remove it.
 */
export default function DeviceSheet({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const record = useRecordSheet("device");
  const { rows: devices, loading } = useDevices(workspaceId);
  const { rows: people } = usePeople(workspaceId);
  const { roleOf } = useMembers(workspaceId);
  const openRecord = useOpenRecord();
  const [removing, setRemoving] = useState(false);
  const now = new Date(useMinuteClock());
  const current = devices.find((row) => row.id === record.id);
  const person = people.find((row) => row.id === current?.person_id);
  const state = current ? deviceState(current, now) : "unknown";
  const checks = current ? deviceCheckRows(current) : [];
  const tally = current ? checkTally(current) : { passed: 0, all: 0 };

  const canRemove =
    current !== undefined &&
    canRemoveDevice({
      device: current,
      viewer: ownPerson(people, userId),
      manager: isManager(roleOf(userId)),
    });

  return (
    <>
      <EntitySheet
        header={
          current ? (
            <EntityHeader
              menu={
                canRemove
                  ? [
                      {
                        id: "remove",
                        label: "Remove device",
                        destructive: true,
                        onSelect: () => setRemoving(true),
                      },
                    ]
                  : []
              }
              status={labelOf(DEVICE_STATE_LABELS, state)}
              title={current.name}
            />
          ) : null
        }
        label="Device"
        loading={record.isOpen && !current && loading}
        onClose={() => void record.close()}
        onTabChange={(tab) => void record.setTab(tab)}
        open={record.isOpen}
        facts={
          current
            ? [
                { kind: "status", label: "Status", value: <DeviceStateMark state={state} /> },
                {
                  kind: "count",
                  label: "Checks",
                  value: tally.all ? `${tally.passed} of ${tally.all} pass` : "None yet",
                },
                {
                  kind: "date",
                  label: "Last check-in",
                  value: <CheckInTime value={current.last_check_in_at} />,
                },
                {
                  kind: "person",
                  label: "Person",
                  value: <span className="truncate">{person?.name ?? "—"}</span>,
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
                {state === "stale" ? (
                  <EntitySection label="No recent check-in">
                    <p className="text-pretty">
                      It hasn't checked in for {DEVICE_STALE_DAYS} days, so its checks no longer
                      count. Open Comp AI on it, or remove it if it's gone.
                    </p>
                  </EntitySection>
                ) : null}
                {current.last_check_in_at === null && current.removed_at === null ? (
                  <EntitySection label="Waiting for its first check-in">
                    <p className="text-pretty text-muted-foreground">
                      Its checks show here once the desktop app checks in.
                    </p>
                  </EntitySection>
                ) : null}
                <EntitySection label="Details">
                  <DetailList columns={2}>
                    <DetailRow label="Person">
                      <span className="flex min-w-0 px-2 py-1">
                        {person ? (
                          <RecordLink
                            onOpen={() => void openRecord("person", person.id, "devices")}
                          >
                            {person.name}
                          </RecordLink>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </span>
                    </DetailRow>
                    <DetailRow label="Platform">
                      <StaticDetail>
                        {`${labelOf(DEVICE_PLATFORM_LABELS, current.platform)} ${current.os_version}`}
                      </StaticDetail>
                    </DetailRow>
                    <DetailRow label="Hostname">
                      <Reported value={current.hostname} />
                    </DetailRow>
                    <DetailRow label="Model">
                      <Reported value={current.hardware_model} />
                    </DetailRow>
                    <DetailRow label="Serial number">
                      <Reported value={current.serial_number} />
                    </DetailRow>
                    <DetailRow label="App version">
                      <Reported value={current.agent_version} />
                    </DetailRow>
                    <DetailRow label="Enrolled">
                      <StaticDetail>{dateTime(current.created_at)}</StaticDetail>
                    </DetailRow>
                    <DetailRow label="Last check-in">
                      <StaticDetail>{dateTime(current.last_check_in_at)}</StaticDetail>
                    </DetailRow>
                    {current.removed_at ? (
                      <DetailRow label="Removed">
                        <StaticDetail>{dateTime(current.removed_at)}</StaticDetail>
                      </DetailRow>
                    ) : null}
                  </DetailList>
                </EntitySection>
              </>
            ) : null,
          },
          {
            id: "checks",
            label: "Checks",
            count: checks.length,
            content: current ? (
              <SheetList
                columns={checkColumns}
                empty="No checks yet. They show after the desktop app's first check-in."
                getRowId={(row) => row.kind}
                label="Checks"
                rows={checks}
                summary={
                  tally.all
                    ? `${tally.passed} of ${tally.all} pass · ${shortDate(current.last_check_in_at) ?? ""}`
                    : "No checks"
                }
              />
            ) : null,
          },
        ]}
      />
      {current && removing ? (
        <RemoveDeviceDialog
          device={current}
          onClose={() => setRemoving(false)}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  );
}

/** A device's checks: Check, Result, Why and when it was read. */
const checkColumns: readonly EntityTableColumn<DeviceCheckRow>[] = [
  {
    id: "kind",
    header: "Check",
    width: "34%",
    cell: (row) => <span className="truncate">{labelOf(DEVICE_CHECK_KIND_LABELS, row.kind)}</span>,
  },
  {
    id: "status",
    header: "Result",
    width: "18%",
    cell: (row) => <CheckStatusMark status={row.status} />,
  },
  {
    id: "reason",
    header: "Why",
    cell: (row) => (
      <span className="truncate text-muted-foreground">
        {labelOf(DEVICE_CHECK_REASON_LABELS, row.reason) ?? "—"}
      </span>
    ),
  },
  {
    id: "observed",
    header: "Checked",
    width: "18%",
    cell: (row) => <CheckInTime value={row.observed_at} />,
  },
];
