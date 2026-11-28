import { createFileRoute, redirect } from "@tanstack/react-router";

/** An old space page (ADR 0034). Kept so bookmarks and history entries land on New chat. */
export const Route = createFileRoute("/_authed/_workspace/spaces/$spaceId")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
