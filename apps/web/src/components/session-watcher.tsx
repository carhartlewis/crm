import { desktopBridge } from "@comp/core/desktop";
import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  reportDeviceAccount,
  requestEnrolmentCode,
  watchDeviceChecks,
} from "../lib/device-checks.ts";
import { sessionQuery, WORKSPACE_CHANGED_KEY } from "../lib/session.ts";
import { releaseSynced } from "../lib/synced.ts";

/** Refreshes the session on focus and on a workspace switch in another tab. When its scope
 * changes, release the old subscriptions and re-run the route guards and loaders. In the desktop
 * app it also tells main who is signed in, for device checks (ADR 0056). */
export function SessionWatcher() {
  const queryClient = useQueryClient();
  const router = useRouter();

  useQuery({ ...sessionQuery, refetchOnWindowFocus: "always" });

  useMountEffect(() => {
    const read = () => queryClient.getQueryData(sessionQuery.queryKey);
    let previous = read();
    // Older desktop builds and web browsers have no device checks.
    const devices = desktopBridge()?.deviceChecks;

    const stopDevices = devices
      ? watchDeviceChecks({ bridge: devices, readSession: read, requestCode: requestEnrolmentCode })
      : undefined;

    if (devices) reportDeviceAccount(devices, previous);

    const onStorage = (event: StorageEvent) => {
      if (event.key === WORKSPACE_CHANGED_KEY)
        void queryClient.invalidateQueries({ queryKey: sessionQuery.queryKey, exact: true });
    };

    window.addEventListener("storage", onStorage);

    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;

      if (event.query.queryHash !== JSON.stringify(sessionQuery.queryKey)) return;

      const current = read();

      if (devices) reportDeviceAccount(devices, current);

      const prior = previous;
      previous = current;
      const workspace = current?.session.activeOrganizationId;
      const accountChanged = current?.user.id !== prior?.user.id;

      if (!accountChanged && workspace === prior?.session.activeOrganizationId) return;

      if (prior?.user.id && accountChanged)
        queryClient.removeQueries({ predicate: (query) => query.queryKey.includes(prior.user.id) });

      if (prior) void releaseSynced(accountChanged ? undefined : (workspace ?? undefined));
      void router.invalidate();
    });

    return () => {
      window.removeEventListener("storage", onStorage);
      unsubscribe();
      stopDevices?.();
    };
  });

  return null;
}
