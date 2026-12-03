import { createFileRoute, redirect } from "@tanstack/react-router";

/** The old CRM page (spec 4.10). Kept so bookmarks and history entries land on Overview. */
export const Route = createFileRoute("/_authed/_workspace/companies")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
