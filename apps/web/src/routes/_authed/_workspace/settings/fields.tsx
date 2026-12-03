import { createFileRoute, redirect } from "@tanstack/react-router";

/** Workspace Fields left the app (spec 4.2). Kept so bookmarks land on General. */
export const Route = createFileRoute("/_authed/_workspace/settings/fields")({
  beforeLoad: () => {
    throw redirect({ to: "/settings", replace: true });
  },
});
