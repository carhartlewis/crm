import type { DataTableColumn } from "@comp/ui/patterns/data-table/data-table";
import { createListSearchParams } from "@comp/ui/patterns/data-table/list-search-params";
import { DateCell, TextCell } from "@comp/ui/patterns/data-table/table-cells";
import { useState } from "react";
import {
  canRemoveDevice,
  checkTally,
  type DeviceState,
  deviceState,
  ownPerson,
} from "../../lib/compliance/device-rules.ts";
import {
  DEVICE_PLATFORM_LABELS,
  DEVICE_STATE_LABELS,
  labelOf,
  optionsOf,
} from "../../lib/compliance/labels.ts";
import type { Device, Person } from "../../lib/compliance/rows.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { useOpenRecord } from "../../lib/records.ts";
import {
  byId,
  isManager,
  type Member,
  useDevices,
  useMembers,
  usePeople,
} from "../compliance/use-compliance.ts";
import { NameWithMark, PersonMark } from "../compliance/visuals.tsx";
import { RecordTable, valueOptions } from "../records/record-table.tsx";
import { CheckInTime, DeviceStateMark } from "./device-visuals.tsx";
import { RemoveDeviceDialog } from "./remove-device-dialog.tsx";
import { DESKTOP_DEVICE_HINT, DesktopDownloadLink } from "./desktop-download.tsx";

type Facet = "state" | "platform" | "person";

/** Scoped, so the people list's search, sort and filters never meet these. */
const SEARCH_PARAMS = createListSearchParams<never, Facet>({
  scope: "device",
  defaultSort: "check_in",
  defaultDir: "desc",
  facetIds: ["state", "platform", "person"],
  facetDefaults: { state: ["pass", "fail", "unknown", "stale"] },
});

type Column = "name" | "person" | "platform" | "state" | "checks" | "check_in" | "enrolled";

/** The devices list's columns; their cells read the joins built in render. */
function deviceColumns({
  peopleById,
  stateOf,
  memberOf,
}: {
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly stateOf: (device: Device) => DeviceState;
  readonly memberOf: (id: string | null) => Member | null;
}): DataTableColumn<Device, Column>[] {
  return [
    {
      id: "name",
      kind: "title",
      header: "Device",
      sortable: true,
      hideable: false,
      cell: (row) => (
        <span className="block min-w-0 truncate font-medium select-text" title={row.hostname}>
          {row.name}
        </span>
      ),
    },
    {
      id: "person",
      kind: "person",
      header: "Person",
      sortable: true,
      cell: (row) => {
        const person = peopleById.get(row.person_id);

        return person ? (
          <NameWithMark
            mark={<PersonMark memberOf={memberOf} person={person} />}
            name={person.name}
          />
        ) : (
          <TextCell>{null}</TextCell>
        );
      },
    },
    {
      id: "platform",
      kind: "text",
      header: "Platform",
      sortable: true,
      cell: (row) => (
        <TextCell>{`${labelOf(DEVICE_PLATFORM_LABELS, row.platform)} ${row.os_version}`}</TextCell>
      ),
    },
    {
      id: "state",
      kind: "status",
      header: "Status",
      sortable: true,
      cell: (row) => <DeviceStateMark state={stateOf(row)} />,
    },
    {
      id: "checks",
      kind: "count",
      header: "Checks",
      sortable: true,
      cell: (row) => {
        const { passed, all } = checkTally(row);

        return <TextCell>{all === 0 ? null : `${passed} of ${all} pass`}</TextCell>;
      },
    },
    {
      id: "check_in",
      kind: "date",
      header: "Last check-in",
      sortable: true,
      cell: (row) => <CheckInTime value={row.last_check_in_at} />,
    },
    {
      id: "enrolled",
      kind: "date",
      header: "Enrolled",
      sortable: true,
      defaultHidden: true,
      cell: (row) => <DateCell value={row.created_at} />,
    },
  ];
}

/**
 * The workspace's devices, synced locally (the Devices view of People, spec 9.6): each with its
 * person, its checks and its last check-in. Removed devices show only when the Status filter
 * asks for them.
 */
export function DevicesTable({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const { rows: devices, loading } = useDevices(workspaceId);
  const { rows: people } = usePeople(workspaceId);
  const { roleOf, memberOf } = useMembers(workspaceId);
  const openRecord = useOpenRecord();
  const [removing, setRemoving] = useState<Device | null>(null);
  const now = new Date(useMinuteClock());
  const peopleById = byId(people);
  const viewer = ownPerson(people, userId);
  const manager = isManager(roleOf(userId));
  const stateOf = (device: Device) => deviceState(device, now);
  const personName = (device: Device) => peopleById.get(device.person_id)?.name ?? "";

  return (
    <>
      <RecordTable
        blank={{
          title: "No devices yet",
          description: DESKTOP_DEVICE_HINT,
          action: <DesktopDownloadLink />,
        }}
        columns={deviceColumns({ peopleById, stateOf, memberOf })}
        facetOf={{
          state: stateOf,
          platform: (row) => row.platform,
          person: personName,
        }}
        facets={[
          { id: "state", label: "Status", options: optionsOf(DEVICE_STATE_LABELS) },
          { id: "platform", label: "Platform", options: optionsOf(DEVICE_PLATFORM_LABELS) },
          { id: "person", label: "Person", options: valueOptions(devices.map(personName)) },
        ]}
        haystack={(row) =>
          `${row.name} ${row.hostname} ${row.serial_number ?? ""} ${row.hardware_model ?? ""} ${personName(row)}`
        }
        kind="device"
        label={(row) => row.name}
        loading={loading}
        noun={{ one: "device", many: "devices" }}
        rowMenu={(row) => [
          {
            id: "person",
            label: "View person",
            onSelect: () => void openRecord("person", row.person_id, "devices"),
          },
          ...(canRemoveDevice({ device: row, viewer, manager })
            ? [
                {
                  id: "remove",
                  label: "Remove device",
                  destructive: true,
                  onSelect: () => setRemoving(row),
                },
              ]
            : []),
        ]}
        rows={devices}
        searchParams={SEARCH_PARAMS}
        searchPlaceholder="Search by device, hostname, serial or person…"
        sortValues={{
          name: (row) => row.name.toLowerCase(),
          person: (row) => personName(row).toLowerCase(),
          platform: (row) => `${row.platform} ${row.os_version}`,
          state: stateOf,
          checks: (row) => String(checkTally(row).passed).padStart(4, "0"),
          check_in: (row) => row.last_check_in_at ?? "",
          enrolled: (row) => row.created_at,
        }}
        tableId="devices"
      />
      {removing ? (
        <RemoveDeviceDialog
          device={removing}
          onClose={() => setRemoving(null)}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  );
}
