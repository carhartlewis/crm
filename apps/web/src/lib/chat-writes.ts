import type { WriteBody } from "./sync-collections.ts";

/**
 * The API writes one optimistic chat update makes (ADR 0066): a rename or a mode change is a
 * PATCH with only what changed; sharing on or off is its own PUT to `…/share`. An update that
 * changes both makes both.
 */

/** The columns of a chat row its starter changes. */
export interface ChatChanges {
  readonly title?: string | undefined;
  readonly permission_mode?: string | undefined;
  readonly shared_at?: string | null | undefined;
}

export interface ChatWrite {
  readonly path: string;
  readonly method: "PATCH" | "PUT";
  readonly body: WriteBody;
}

export function chatUpdateWrites(id: string, changes: ChatChanges): ChatWrite[] {
  const path = `/api/chats/${encodeURIComponent(id)}`;
  const writes: ChatWrite[] = [];

  if (changes.title !== undefined || changes.permission_mode !== undefined) {
    writes.push({
      path,
      method: "PATCH",
      body: { title: changes.title, permissionMode: changes.permission_mode },
    });
  }

  if (changes.shared_at !== undefined) {
    writes.push({
      path: `${path}/share`,
      method: "PUT",
      body: { shared: changes.shared_at !== null },
    });
  }

  return writes;
}
