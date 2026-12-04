import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { removeDeviceMutation } from "../../lib/compliance/devices.ts";
import type { Device } from "../../lib/compliance/rows.ts";

/**
 * Asks before removing a device: its device token stops working, its checks leave the fleet,
 * and the task to collect it closes. Mounted while open, so each removal starts clean.
 */
export function RemoveDeviceDialog({
  device,
  workspaceId,
  onClose,
}: {
  device: Pick<Device, "id" | "name">;
  workspaceId: string;
  onClose: () => void;
}) {
  const remove = useMutation({
    ...removeDeviceMutation,
    onSuccess: () => {
      onClose();
      toast.success(`${device.name} removed`);
    },
  });

  return (
    <ConfirmDialog
      confirmLabel="Remove device"
      description="Its token stops working, and its checks no longer count. If Comp AI is still signed in on it, the app adds it again."
      error={remove.error?.message}
      onConfirm={() => remove.mutate({ workspaceId, deviceId: device.id })}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      pending={remove.isPending}
      title={`Remove ${device.name}?`}
    />
  );
}
