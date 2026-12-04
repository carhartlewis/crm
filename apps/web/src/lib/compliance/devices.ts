import { DEVICES_SYNC_PATH } from "@comp/core/api";
import { mutationOptions } from "@tanstack/react-query";
import { readOnly } from "../read-only-collection.ts";
import type { Device } from "./rows.ts";
import { writeAndAwait } from "./write.ts";

/**
 * Devices (spec 9.6). The desktop app writes them through the device endpoints (ADR 0056).
 * Members read them through the shape (`readOnly` wraps `perWorkspace`) and remove one through
 * the API, which waits for its txid.
 */

export const devicesCollection = readOnly<Device>("devices", DEVICES_SYNC_PATH);

/**
 * Removes a device (its person, owners and admins): its token stops working, the row stays as
 * removed, and its checks leave the fleet.
 */
export const removeDeviceMutation = mutationOptions({
  mutationKey: ["devices", "remove"],
  mutationFn: (args: { workspaceId: string; deviceId: string }) =>
    writeAndAwait(
      devicesCollection(args.workspaceId),
      `/api/devices/${encodeURIComponent(args.deviceId)}/remove`,
      "POST",
    ),
});
