import type { HubEvent } from "@comp/core/events";

/** The connection a `vendor.connected`, `.disconnected` or `.connection_lost` event names. */
export function connectionOfEvent(event: HubEvent) {
  switch (event.type) {
    case "vendor.connected":
    case "vendor.disconnected":
    case "vendor.connection_lost":
      return event.payload.connectionId;
    default:
      return null;
  }
}
