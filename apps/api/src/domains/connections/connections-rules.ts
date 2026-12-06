import type { ConnectionInfo } from "@comp/core/api";
import { ERROR_TEXT_MAX } from "@comp/core/compliance";
import { Schema } from "effect";
import type { ConnectionRow, MemberRole } from "./connections-store.ts";

/** The connect rules (spec 9.1.3, 12) and the keys connections keep in Redis. No services. */

export const PENDING_REDIRECT_SECONDS = 10 * 60;
export const PENDING_ROLE_SECONDS = 60 * 60;
export const TOOLS_CACHE_SECONDS = 10 * 60;

/** Rows `resealLegacy` reads per page. */
export const RESEAL_PAGE = 100;

// A stored logo is kept for a month; a miss is retried after a day.
export const LOGO_TTL_SECONDS = 30 * 24 * 60 * 60;
export const LOGO_MISS_TTL_SECONDS = 24 * 60 * 60;

export const logoKey = (domain: string) => `connections:logo:${domain}`;
export const redirectKey = (state: string) => `connections:pending:${state}`;
export const startKey = (connectionId: string) => `connections:start:${connectionId}`;

/** The tools/list cache of one connection: Redis `comp:connection:tools:<connectionId>`. */
export const toolsCacheKey = (connectionId: string) => `connection:tools:${connectionId}`;

export const isManager = (role: MemberRole) => role === "owner" || role === "admin";

export function toInfo(row: ConnectionRow): ConnectionInfo {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    vendor_id: row.vendorId,
    integration: row.integration,
    user_id: row.userId,
    key: row.key,
    account_key: row.accountKey,
    access: row.access,
    status: row.status,
    last_error: row.lastError,
    scan_interval_minutes: row.scanIntervalMinutes,
    next_scan_at: row.nextScanAt?.toISOString() ?? null,
    last_scan_at: row.lastScanAt?.toISOString() ?? null,
    connected_by_id: row.connectedById,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/** `<base>`, else `<base>-2`, `<base>-3`, … among the workspace's keys. */
export function nextConnectionKey(base: string, taken: ReadonlySet<string>) {
  if (!taken.has(base)) return base;

  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** When the next scheduled scan is due (spec 9.1.5): `max(now, last_scan_at + interval)`. */
export function nextScanAt(lastScanAt: Date | null, intervalMinutes: number, now: Date) {
  if (!lastScanAt) return now;

  return new Date(Math.max(now.getTime(), lastScanAt.getTime() + intervalMinutes * 60_000));
}

export const trimError = (text: string) => text.slice(0, ERROR_TEXT_MAX);

/**
 * The connect rules (spec 9.1.3, 12): a workspace entry is connected, reconnected, changed and
 * disconnected by owners and admins; a personal one only by its own member.
 */
export function canManageConnection(
  role: MemberRole,
  userId: string,
  target: { readonly audience: "workspace" | "personal"; readonly ownerId: string | null },
) {
  return target.audience === "workspace" ? isManager(role) : target.ownerId === userId;
}

/** A new unguessable OAuth `state`: 32 random bytes, base64url. */
export const newState = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

// The whole tool, so a cached list keeps each tool's description and `readOnlyHint`.
export const decodeTools = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        inputSchema: Schema.Unknown,
        annotations: Schema.optional(Schema.Unknown),
      }),
    ),
  ),
);
