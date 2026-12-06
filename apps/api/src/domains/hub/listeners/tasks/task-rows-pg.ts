import type { TaskOp } from "@comp/compliance/tasks";
import { storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import {
  documentRequirementTaskOps,
  reconnectTaskOps,
  requirementTaskOps,
} from "../../../vendors/vendor-findings-tasks-pg.ts";
import { reportTaskOps, vendorReviewTaskOps } from "../../../vendors/vendor-report-tasks-pg.ts";

/**
 * The rows the `tasks` listener looks up to route an event to its rules, the rows its reconcile
 * walks, and the vendor adapter's task rules, each one named read in the delivery's transaction.
 */

/** The ids a query finds. */
const ids = (operation: string, query: () => PromiseLike<readonly { readonly id: string }[]>) =>
  storeCall(operation, async () => (await query()).map((row) => row.id));

// ─── One subject ─────────────────────────────────────────────────────────────────────────────

/** A signal's source; null when the signal is gone. */
export const signalSource = (tx: DbTx, workspaceId: string, signalId: string) =>
  storeCall("hub.tasks.signalSource", async () => {
    const signal = await tx.orm.public.ControlSignal.where({ workspaceId, id: signalId }).first();

    return signal ? { kind: signal.sourceKind, id: signal.sourceId } : null;
  });

/** The report a customer requirement came from; null for none. */
export const requirementDocument = (tx: DbTx, workspaceId: string, requirementId: string) =>
  storeCall("hub.tasks.requirementDocument", async () => {
    const requirement = await tx.orm.public.VendorRequirement.where({
      workspaceId,
      id: requirementId,
    })
      .select("vendorDocumentId")
      .first();

    return requirement?.vendorDocumentId ?? null;
  });

/** A control's owner; null when the control is gone. */
export const controlOwner = (tx: DbTx, workspaceId: string, controlId: string) =>
  storeCall("hub.tasks.controlOwner", async () => {
    const control = await tx.orm.public.Control.where({ workspaceId, id: controlId }).first();

    return control ? { id: control.id, ownerUserId: control.ownerUserId } : null;
  });

/** A person check's person; null when the check is gone. */
export const checkPerson = (tx: DbTx, workspaceId: string, checkId: string) =>
  storeCall("hub.tasks.checkPerson", async () => {
    const check = await tx.orm.public.PersonCheck.where({ workspaceId, id: checkId }).first();

    return check ? check.personId : null;
  });

/** A report's vendor; null when the report is gone. */
export const documentVendor = (tx: DbTx, workspaceId: string, documentId: string) =>
  storeCall("hub.tasks.documentVendor", async () => {
    const document = await tx.orm.public.VendorDocument.where({ workspaceId, id: documentId })
      .select("vendorId")
      .first();

    return document ? document.vendorId : null;
  });

// ─── The vendor adapter's rules ──────────────────────────────────────────────────────────────

export const vendorReviewOps = (
  tx: DbTx,
  workspaceId: string,
  now: Date,
  vendorId: string,
  trigger: Parameters<typeof vendorReviewTaskOps>[4],
) =>
  storeCall("hub.tasks.vendorReviewOps", () =>
    vendorReviewTaskOps(tx, workspaceId, now, vendorId, trigger),
  );

export const reportOps = (
  tx: DbTx,
  workspaceId: string,
  now: Date,
  documentId: string,
  type: Parameters<typeof reportTaskOps>[4],
) =>
  storeCall("hub.tasks.reportOps", async (): Promise<readonly TaskOp[]> => {
    const { ops } = await reportTaskOps(tx, workspaceId, now, documentId, type);

    return ops;
  });

export const documentRequirementOps = (tx: DbTx, workspaceId: string, documentId: string) =>
  storeCall("hub.tasks.documentRequirementOps", () =>
    documentRequirementTaskOps(tx, workspaceId, documentId),
  );

export const requirementOps = (tx: DbTx, workspaceId: string, requirementId: string) =>
  storeCall("hub.tasks.requirementOps", () => requirementTaskOps(tx, workspaceId, requirementId));

export const reconnectOps = (tx: DbTx, workspaceId: string, connectionId: string) =>
  storeCall("hub.tasks.reconnectOps", () => reconnectTaskOps(tx, workspaceId, connectionId));

// ─── Reconcile ───────────────────────────────────────────────────────────────────────────────

export const workspacePeople = (tx: DbTx, workspaceId: string) =>
  ids("hub.tasks.workspacePeople", () =>
    tx.orm.public.Person.where({ workspaceId }).select("id").all(),
  );

/** Every source with signals, once each, in first-seen order. */
export const signalSources = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.tasks.signalSources", async () => {
    const signals = await tx.orm.public.ControlSignal.where({ workspaceId })
      .select("sourceKind", "sourceId")
      .all();

    const keys = [...new Set(signals.map((signal) => `${signal.sourceKind}\n${signal.sourceId}`))];

    return keys.map((key) => {
      const [kind = "", id = ""] = key.split("\n");

      return { kind, id };
    });
  });

/** Every applicable item that is not paused. */
export const plannedEvidence = (tx: DbTx, workspaceId: string) =>
  ids("hub.tasks.plannedEvidence", () =>
    tx.orm.public.Evidence.where({ workspaceId })
      .where((row) => row.notApplicableReason.isNull())
      .where((row) => row.automationPausedAt.isNull())
      .select("id")
      .all(),
  );

export const workspaceRisks = (tx: DbTx, workspaceId: string) =>
  ids("hub.tasks.workspaceRisks", () =>
    tx.orm.public.Risk.where({ workspaceId }).select("id").all(),
  );

export const workspacePolicies = (tx: DbTx, workspaceId: string) =>
  ids("hub.tasks.workspacePolicies", () =>
    tx.orm.public.Policy.where({ workspaceId }).select("id").all(),
  );

export const workspaceVendors = (tx: DbTx, workspaceId: string) =>
  ids("hub.tasks.workspaceVendors", () =>
    tx.orm.public.Vendor.where({ workspaceId }).select("id").all(),
  );

/** Connections that need a reconnect. */
export const lostConnections = (tx: DbTx, workspaceId: string) =>
  ids("hub.tasks.lostConnections", () =>
    tx.orm.public.Connection.where({ workspaceId, status: "needs_reconnect" }).select("id").all(),
  );

/** Customer requirements still open. */
export const openRequirements = (tx: DbTx, workspaceId: string) =>
  ids("hub.tasks.openRequirements", () =>
    tx.orm.public.VendorRequirement.where({ workspaceId, status: "open" }).select("id").all(),
  );

/** Browser sign-ins that need a sign-in. */
export const lostSignins = (tx: DbTx, workspaceId: string) =>
  ids("hub.tasks.lostSignins", () =>
    tx.orm.public.BrowserSignin.where({ workspaceId, status: "needs_login" }).select("id").all(),
  );
