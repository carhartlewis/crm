import { createFileRoute, redirect } from "@tanstack/react-router";

/** The old Spaces page (ADR 0034). Kept so bookmarks and history entries land on New chat. */
export const Route = createFileRoute("/_authed/_workspace/spaces/")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
