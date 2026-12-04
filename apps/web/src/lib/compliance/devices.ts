import { DEVICES_SYNC_PATH, type DeviceEnrolment } from "@comp/core/api";
import { mutationOptions } from "@tanstack/react-query";
import { request } from "../api-fetch.ts";
import { readOnly } from "../read-only-collection.ts";
import type { Device } from "./rows.ts";
import { writeAndAwait } from "./write.ts";

/**
 * Devices (spec 9.6). The agent writes them through its own endpoints; members read them through
 * the shape (`readOnly` wraps `perWorkspace`) and remove one through the API, which waits for
 * its txid.
 */

export const devicesCollection = readOnly<Device>("devices", DEVICES_SYNC_PATH);

/** Where people download the device agent: the newest build of each platform. */
export const DEVICE_AGENT_DOWNLOAD_URL =
  "https://github.com/carhartlewis/crm/releases?q=device-agent&expanded=true";

/**
 * Asks for a one-time enrolment code for the viewer's own person, bound to the agent's PKCE
 * challenge. The code works once, for ten minutes; only the agent that holds the verifier can
 * trade it for a token.
 */
export const startEnrolmentMutation = mutationOptions({
  mutationKey: ["devices", "enrol"],
  mutationFn: (args: { codeChallenge: string }) =>
    request<typeof DeviceEnrolment.Type>("/api/devices/enrolments", {
      method: "POST",
      body: JSON.stringify({ code_challenge: args.codeChallenge }),
    }),
});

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
