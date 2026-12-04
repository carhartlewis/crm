import type { DeviceEnrolment } from "@comp/core/api";
import type { DeviceChecksAccount, DeviceChecksBridge } from "@comp/core/desktop";
import { request } from "./api-fetch.ts";

/**
 * Device checks in the desktop app (ADR 0056). The window tells main who is signed in. When main
 * has no device token for that member and workspace, it sends a PKCE challenge; the window asks
 * the API for a one-time enrolment code with its session and hands the code back. A web browser
 * or a desktop build without `deviceChecks` does nothing here.
 */

/** The parts of the session payload this needs. */
export interface SessionLike {
  readonly user: { readonly id: string };
  readonly session: { readonly activeOrganizationId?: string | null };
}

/** Who device checks report for: the member and the active workspace, or null. */
export function deviceAccount(session: SessionLike | null): DeviceChecksAccount | null {
  const workspaceId = session?.session.activeOrganizationId;

  return session && workspaceId ? { userId: session.user.id, workspaceId } : null;
}

const sameAccount = (a: DeviceChecksAccount | null, b: DeviceChecksAccount | null) =>
  a?.userId === b?.userId && a?.workspaceId === b?.workspaceId;

/** Asks the API for a one-time code bound to main's challenge, for the viewer's own person. */
export const requestEnrolmentCode = (challenge: string) =>
  request<typeof DeviceEnrolment.Type>("/api/devices/enrolments", {
    method: "POST",
    body: JSON.stringify({ code_challenge: challenge }),
  }).then((enrolment) => enrolment.code);

/**
 * Answers main's code requests while mounted. `readSession` is the session now: a code is handed
 * back only if the window is still signed in as the account it was asked for. A member with no
 * person in the workspace gets no code, and main asks again later.
 */
export function watchDeviceChecks(deps: {
  readonly bridge: DeviceChecksBridge;
  readonly readSession: () => SessionLike | null | undefined;
  readonly requestCode: (challenge: string) => Promise<string>;
}) {
  return deps.bridge.onCodeRequest((challenge) => {
    const asked = deviceAccount(deps.readSession() ?? null);

    if (!asked) return;

    void deps
      .requestCode(challenge)
      .then((code) =>
        sameAccount(asked, deviceAccount(deps.readSession() ?? null))
          ? deps.bridge.enrol(challenge, code)
          : undefined,
      )
      .catch(() => undefined);
  });
}

/** Tells main who is signed in; undefined means the session is not known yet. */
export function reportDeviceAccount(
  bridge: DeviceChecksBridge,
  session: SessionLike | null | undefined,
) {
  if (session !== undefined) bridge.setAccount(deviceAccount(session));
}
