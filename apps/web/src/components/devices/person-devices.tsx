import type { DeviceChecksAccount, DeviceChecksState } from "@comp/core/desktop";
import type { EntityTableColumn } from "@comp/ui/patterns/entity-sheet";
import { checkTally, deviceState } from "../../lib/compliance/device-rules.ts";
import type { Device } from "../../lib/compliance/rows.ts";
import { type DevicesPlace, devicesTabCopy } from "../../lib/this-computer.ts";
import { counted, SheetList } from "../compliance/sheet-parts.tsx";
import { DesktopDownloadLink } from "./desktop-download.tsx";
import { CheckInTime, DeviceStateMark } from "./device-visuals.tsx";

/**
 * The person sheet's Devices tab (ADR 0056), the one list of a person's devices. Inside the
 * desktop app your own sheet says where this computer stands; only a browser offers the app.
 */
export function PersonDevices({
  rows,
  own,
  place,
  state,
  viewer,
  now,
  onRowClick,
}: {
  readonly rows: readonly Device[];
  /** The sheet is the viewer's own person. */
  readonly own: boolean;
  readonly place: DevicesPlace;
  /** This computer's device checks, from main; null when unknown. */
  readonly state: DeviceChecksState | null;
  readonly viewer: DeviceChecksAccount;
  readonly now: Date;
  readonly onRowClick: (row: Device) => void;
}) {
  const enrolled = rows.filter((device) => device.removed_at === null).length;

  const copy = devicesTabCopy({
    place,
    own,
    hasDevices: rows.length > 0,
    state,
    viewer,
    now: now.getTime(),
  });

  return (
    <SheetList
      actions={copy.download ? <DesktopDownloadLink /> : null}
      columns={deviceColumns({ now })}
      empty={copy.empty}
      getRowId={(row) => row.id}
      label="Devices"
      note={copy.thisComputer}
      onRowClick={onRowClick}
      rows={rows}
      summary={counted(enrolled, "device")}
    />
  );
}

/** A person's devices: name, state, checks and last check-in. */
function deviceColumns({ now }: { readonly now: Date }): readonly EntityTableColumn<Device>[] {
  return [
    {
      id: "name",
      header: "Device",
      width: "34%",
      cell: (row) => (
        <span className="truncate select-text" title={row.hostname}>
          {row.name}
        </span>
      ),
    },
    {
      id: "state",
      header: "Status",
      cell: (row) => <DeviceStateMark state={deviceState(row, now)} />,
    },
    {
      id: "checks",
      header: "Checks",
      cell: (row) => {
        const { passed, all } = checkTally(row);

        return (
          <span className="truncate tabular-nums text-muted-foreground">
            {all ? `${passed} of ${all} pass` : "—"}
          </span>
        );
      },
    },
    {
      id: "check_in",
      header: "Last check-in",
      cell: (row) => <CheckInTime value={row.last_check_in_at} />,
    },
  ];
}
