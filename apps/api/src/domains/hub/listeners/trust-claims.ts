import type { Listener } from "../listener.ts";
import { step } from "./run.ts";

/**
 * `trust-claims` (spec 8.4, 9.7): keeps the trust claims of a workspace and the published site's
 * staleness up to date through `TrustWriter`. A control state change or a framework adoption or
 * archive changes claims, and a new framework order changes their order; a vendor or policy
 * change (a rename or a restore too) can change the subprocessors or policies the site lists. A
 * framework's structure change (ADR 0067) can link or unlink controls. Each
 * delivery recomputes the whole workspace from current rows, so the hub's events do what comp-neo's database triggers and sweep did. A claim the published site shows that
 * becomes ineligible records `trust_center.claim_lost`.
 */
export const trustClaims: Listener = {
  id: "trust-claims",
  version: 4,
  events: [
    "control.state_changed",
    "framework.adopted",
    "framework.archived",
    "framework.reordered",
    "framework.changed",
    "policy.published",
    "policy.unpublished",
    "policy.updated",
    "policy.archived",
    "vendor.created",
    "vendor.updated",
    "vendor.archived",
  ],
  emits: ["trust_center.claim_lost"],
  // One workspace's claims and site are one state: its events apply in order.
  subject: (event) => event.workspaceId,
  apply: (_events, _prepared, ctx) => step("trust-claims", ctx.writers.trust.sync(ctx)),
  reconcile: (_workspaceId, ctx) => step("trust-claims", ctx.writers.trust.sync(ctx)),
};
