import checkmarkOutline16 from "@carbon/icons/es/checkmark--outline/16.js";
import pauseOutline16 from "@carbon/icons/es/pause--outline/16.js";
import warning16 from "@carbon/icons/es/warning/16.js";
import { CONNECTION_STATUSES, isOneOf } from "@comp/core/compliance";
import { type Access, type Integration, scanCapability, toolsCapability } from "@comp/integrations";
import { Button } from "@comp/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@comp/ui/components/dropdown-menu";
import { carbonIcon } from "@comp/ui/components/icon";
import { preloadable } from "@comp/ui/lib/preloadable";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { EntityAction, EntitySection } from "@comp/ui/patterns/entity-sheet";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import {
  activeScan,
  connectionPermissions,
  intervalChoices,
  intervalLabel,
  lastScan,
  nextScan,
  sinceTime,
  untilTime,
  type Viewer,
} from "../../lib/compliance/connection-rules.ts";
import {
  ACCESS_LABELS,
  CONNECTION_STATUS_LABELS,
  labelOf,
  SCAN_COVERAGE_LABELS,
  SCAN_ERROR_LABELS,
} from "../../lib/compliance/labels.ts";
import type { VendorScan } from "../../lib/compliance/rows.ts";
import {
  disconnectConnectionMutation,
  scanNowMutation,
  startConnectMutation,
  updateConnectionMutation,
} from "../../lib/compliance/vendor-connections.ts";
import { accessLabels, type Connection, connectionsCollection } from "../../lib/connections.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { ChoiceDetail, DetailList, DetailRow, StaticDetail } from "../records/detail-fields.tsx";
import type { PendingConnect } from "./connect-dialog.tsx";

const ConnectDialog = preloadable(() => import("./connect-dialog.tsx"));

const onError = (error: Error) => toast.error(error.message);

/**
 * A connect or reconnect of a vendor's integration, and the dialog it may need. A redirect
 * leaves the page (keep the spinner); a role or keys open the connect dialog.
 */
function useConnect(vendorId: string, name: string, workspaceId: string) {
  const start = useMutation({ ...startConnectMutation, onError });

  const pending: PendingConnect | null =
    start.data && start.data.kind !== "redirect" ? start.data : null;

  return {
    begin: (access?: Access, connectionId?: string) =>
      start.mutate({ vendorId, access, connectionId }),
    busy: start.isPending || (start.isSuccess && start.data.kind === "redirect"),
    warm: () => void ConnectDialog.preload(),
    dialog: pending ? (
      <ConnectDialog
        name={name}
        onClose={() => start.reset()}
        pending={pending}
        workspaceId={workspaceId}
      />
    ) : null,
  };
}

/**
 * The vendor header's Connect (spec 4.7): "Connect" for a workspace entry (owners and admins),
 * "Connect your account" for a personal one. An entry with tools asks for the access first.
 */
export function ConnectAction({
  entry,
  label,
  vendorId,
  workspaceId,
}: {
  entry: Integration;
  label: string;
  vendorId: string;
  workspaceId: string;
}) {
  const connect = useConnect(vendorId, entry.name, workspaceId);

  if (!toolsCapability(entry)) {
    return (
      <>
        <EntityAction
          loading={connect.busy}
          onClick={() => connect.begin()}
          onFocus={connect.warm}
          onPointerEnter={connect.warm}
        >
          {label}
        </EntityAction>
        {connect.dialog}
      </>
    );
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          onFocus={connect.warm}
          onPointerEnter={connect.warm}
          render={<EntityAction loading={connect.busy} />}
        >
          {label}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Connect {entry.name}</DropdownMenuLabel>
            {(["read", "write"] as const).map((access) => (
              <DropdownMenuItem key={access} onClick={() => connect.begin(access)}>
                {accessLabels[access]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {connect.dialog}
    </>
  );
}

/**
 * A connection's state as an icon and a word, never a hue: Connected, Needs reconnect, Paused.
 */
const STATUS_ICONS = {
  active: carbonIcon(checkmarkOutline16),
  needs_reconnect: carbonIcon(warning16),
  paused: carbonIcon(pauseOutline16),
} as const;

export function ConnectionStatus({ status }: { status: string }) {
  const Icon = isOneOf(CONNECTION_STATUSES, status) ? STATUS_ICONS[status] : STATUS_ICONS.paused;

  return (
    <span
      className="flex min-w-0 items-center gap-1.5 data-[status=paused]:text-muted-foreground"
      data-status={status}
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{labelOf(CONNECTION_STATUS_LABELS, status)}</span>
    </span>
  );
}

/** How the last scan reads: "2h ago · Full coverage", or why it failed. */
function scanSummary(scan: VendorScan | undefined, now: number) {
  if (!scan) return null;

  const when = sinceTime(scan.finished_at ?? scan.created_at, now);

  if (scan.status === "failed") {
    return `${when} · ${scan.error_code ? labelOf(SCAN_ERROR_LABELS, scan.error_code) : "Failed"}`;
  }

  return `${when} · ${scan.coverage ? labelOf(SCAN_COVERAGE_LABELS, scan.coverage) : "Done"}`;
}

/**
 * One connection of the vendor on its overview tab (spec 4.7): status, account and access; for an
 * entry with a scan, Scan every, the last and next scan and Scan now; and Reconnect, Pause and
 * Disconnect, each for whom spec 9.1.3 allows.
 */
export function ConnectionSection({
  connection,
  entry,
  scans,
  viewer,
  vendorId,
  workspaceId,
}: {
  connection: Connection;
  entry: Integration | undefined;
  scans: readonly VendorScan[];
  viewer: Viewer;
  vendorId: string;
  workspaceId: string;
}) {
  const now = useMinuteClock();
  const collection = connectionsCollection(workspaceId);
  const may = connectionPermissions(connection, entry, viewer);
  const reconnect = useConnect(vendorId, entry?.name ?? "the app", workspaceId);
  const update = useMutation({ ...updateConnectionMutation, onError });
  const [confirming, setConfirming] = useState(false);

  const disconnect = useMutation({
    ...disconnectConnectionMutation,
    onSuccess: () => {
      setConfirming(false);
      toast(`${entry?.name ?? "The app"} is disconnected`);
    },
  });

  const scanNow = useMutation({
    ...scanNowMutation,
    onError,
    onSuccess: ({ alreadyRunning }) =>
      toast(alreadyRunning ? "A scan is already running" : "Scan started"),
  });

  if (!may.see) return null;

  const hasScan = entry ? scanCapability(entry) !== undefined : false;
  const running = activeScan(scans, connection.id);
  const finished = lastScan(scans, connection.id);
  const next = nextScan(connection);
  const personal = connection.user_id !== null;

  const set = (patch: Parameters<typeof update.mutate>[0]["patch"]) =>
    update.mutate({ collection, id: connection.id, patch });

  const title = [
    personal ? "Your connection" : "Connection",
    connection.account_key ? connection.account_key : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <EntitySection
      action={
        <div className="flex items-center gap-1">
          {may.scanNow && connection.status === "active" ? (
            <Button
              loading={scanNow.isPending || running !== undefined}
              onClick={() => scanNow.mutate({ workspaceId, connectionId: connection.id })}
              size="sm"
              variant="ghost"
            >
              Scan now
            </Button>
          ) : null}
          {may.reconnect && connection.status === "needs_reconnect" ? (
            <Button
              loading={reconnect.busy}
              onClick={() => reconnect.begin(connection.access, connection.id)}
              onFocus={reconnect.warm}
              onPointerEnter={reconnect.warm}
              size="sm"
              variant="ghost"
            >
              Reconnect
            </Button>
          ) : null}
          {may.pause && connection.status !== "needs_reconnect" ? (
            <Button
              onClick={() => set({ status: connection.status === "paused" ? "active" : "paused" })}
              size="sm"
              variant="ghost"
            >
              {connection.status === "paused" ? "Resume" : "Pause"}
            </Button>
          ) : null}
          {may.disconnect ? (
            <Button onClick={() => setConfirming(true)} size="sm" variant="ghost">
              Disconnect
            </Button>
          ) : null}
        </div>
      }
      label={title}
    >
      <DetailList columns={2}>
        <DetailRow label="Status">
          <span className="flex min-w-0 flex-col gap-0.5">
            <ConnectionStatus status={connection.status} />
            {connection.status === "needs_reconnect" && connection.last_error ? (
              <span className="text-pretty text-muted-foreground select-text">
                {connection.last_error}
              </span>
            ) : null}
          </span>
        </DetailRow>
        <DetailRow label="Account">
          <StaticDetail>
            {connection.account_key ? (
              <span className="font-mono text-xs select-text">{connection.account_key}</span>
            ) : null}
          </StaticDetail>
        </DetailRow>
        {entry && toolsCapability(entry) ? (
          <DetailRow label="Access">
            {may.changeAccess ? (
              <ChoiceDetail
                label="Access"
                onSave={(value) =>
                  (value === "read" || value === "write") &&
                  value !== connection.access &&
                  set({ access: value })
                }
                options={(["read", "write"] as const).map((value) => ({
                  value,
                  label: labelOf(ACCESS_LABELS, value),
                }))}
                value={connection.access}
              />
            ) : (
              <StaticDetail>{labelOf(ACCESS_LABELS, connection.access)}</StaticDetail>
            )}
          </DetailRow>
        ) : null}
        {hasScan ? (
          <>
            <DetailRow label="Scan every">
              {may.changeInterval ? (
                <ChoiceDetail
                  label="Scan every"
                  onSave={(value) =>
                    value && set({ scan_interval_minutes: Number.parseInt(value, 10) })
                  }
                  options={intervalChoices(connection.scan_interval_minutes)}
                  value={
                    connection.scan_interval_minutes === null
                      ? null
                      : String(connection.scan_interval_minutes)
                  }
                />
              ) : (
                <StaticDetail>
                  {connection.scan_interval_minutes === null
                    ? null
                    : intervalLabel(connection.scan_interval_minutes)}
                </StaticDetail>
              )}
            </DetailRow>
            <DetailRow label="Last scan">
              <StaticDetail muted={running !== undefined}>
                {running ? "Scanning…" : scanSummary(finished, now)}
              </StaticDetail>
            </DetailRow>
            <DetailRow label="Next scan">
              <StaticDetail>
                {connection.status === "paused" ? "Paused" : untilTime(next, now)}
              </StaticDetail>
            </DetailRow>
          </>
        ) : null}
      </DetailList>
      {reconnect.dialog}
      {confirming ? (
        <ConfirmDialog
          confirmLabel="Disconnect"
          description={
            hasScan
              ? "Scans and tools of this connection stop, and its credentials are deleted. Its findings stay with the vendor."
              : "Its tools stop, and its credentials are deleted."
          }
          error={disconnect.error?.message}
          onConfirm={() => disconnect.mutate({ collection, id: connection.id })}
          onOpenChange={(open) => {
            if (!open) setConfirming(false);
          }}
          open
          pending={disconnect.isPending}
          title={`Disconnect ${entry?.name ?? "this connection"}?`}
        />
      ) : null}
    </EntitySection>
  );
}

/** Adds a second account of a workspace entry, such as another AWS account (owners and admins). */
export function AddAccountAction({
  entry,
  vendorId,
  workspaceId,
}: {
  entry: Integration;
  vendorId: string;
  workspaceId: string;
}) {
  const connect = useConnect(vendorId, entry.name, workspaceId);

  return (
    <>
      <Button
        loading={connect.busy}
        onClick={() => connect.begin()}
        onFocus={connect.warm}
        onPointerEnter={connect.warm}
        size="sm"
        variant="ghost"
      >
        Add an account
      </Button>
      {connect.dialog}
    </>
  );
}
