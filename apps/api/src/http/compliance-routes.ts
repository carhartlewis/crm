import { CompApi, CurrentSession, CurrentUser } from "@comp/core/api";
import { Effect, Layer } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { Compliance } from "../services/Compliance.ts";
import type { StoredFile } from "../services/compliance/files.ts";
import { Controls } from "../services/Controls.ts";
import { Evidence } from "../services/Evidence.ts";
import { EvidenceCaptures, type NamedFile } from "../services/evidence-captures.ts";
import { People } from "../services/People.ts";
import { Policies } from "../services/Policies.ts";
import type { Actor } from "../services/record-writes.ts";
import { Risks } from "../services/Risks.ts";
import { Tasks } from "../services/Tasks.ts";
import { VendorDocuments } from "../services/vendor-documents.ts";
import { VendorFindings } from "../services/vendor-findings.ts";
import { Vendors } from "../services/Vendors.ts";

/**
 * The compliance endpoints (spec 11): the compliance groups of `CompApi`, with vendor findings,
 * control links and vendor reports. Every write returns its txid; files are served after a
 * membership check with `no-store` and as attachments.
 */

const actor = Effect.gen(function* () {
  const user = yield* CurrentUser;
  const session = yield* CurrentSession;

  return { userId: user.id, activeWorkspaceId: session.activeWorkspaceId } satisfies Actor;
});

const as = <A, E, R>(fn: (who: Actor) => Effect.Effect<A, E, R>) => Effect.flatMap(actor, fn);

/** A stored file, never cached and never rendered in the app's origin. */
export const fileResponse = (file: StoredFile) =>
  HttpServerResponse.uint8Array(file.bytes, {
    contentType: file.contentType,
    headers: {
      "cache-control": "private, no-store",
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
    },
  });

/** A stored file that downloads under its own name, never cached. */
const namedFileResponse = (file: NamedFile) =>
  HttpServerResponse.uint8Array(file.bytes, {
    contentType: file.contentType,
    headers: {
      "cache-control": "private, no-store",
      "content-disposition": `attachment; filename="${file.filename.replace(/[^\w.-]/g, "_")}"`,
      "x-content-type-options": "nosniff",
    },
  });

const FrameworksHandlers = HttpApiBuilder.group(
  CompApi,
  "frameworks",
  Effect.fn(function* (handlers) {
    const compliance = yield* Compliance;

    return handlers
      .handle("supported", () => as(compliance.supported))
      .handle("adopt", ({ payload }) => as((who) => compliance.adopt(who, payload)))
      .handle("order", ({ payload }) => as((who) => compliance.order(who, payload.ids)))
      .handle("updateProfiles", ({ params, payload }) =>
        as((who) => compliance.updateProfiles(who, params.id, payload.profiles)),
      )
      .handle("archive", ({ params }) => as((who) => compliance.archive(who, params.id)));
  }),
);

const ControlsHandlers = HttpApiBuilder.group(
  CompApi,
  "controls",
  Effect.fn(function* (handlers) {
    const controls = yield* Controls;

    return handlers
      .handle("getControl", ({ params }) => as((who) => controls.getControl(who, params.id)))
      .handle("updateControl", ({ params, payload }) =>
        as((who) => controls.updateControl(who, params.id, payload)),
      )
      .handle("getRequirement", ({ params }) =>
        as((who) => controls.getRequirement(who, params.id)),
      );
  }),
);

const EvidenceHandlers = HttpApiBuilder.group(
  CompApi,
  "evidence",
  Effect.fn(function* (handlers) {
    const evidence = yield* Evidence;
    const captures = yield* EvidenceCaptures;

    return handlers
      .handle("addProof", ({ params, payload }) =>
        as((who) => evidence.addProof(who, params.id, payload)),
      )
      .handle("updateEvidence", ({ params, payload }) =>
        as((who) => evidence.updateEvidence(who, params.id, payload)),
      )
      .handle("revokeProof", ({ params, payload }) =>
        as((who) => evidence.revokeProof(who, params.id, payload.reason)),
      )
      .handle("proofFile", ({ params }) =>
        as((who) => evidence.proofFile(who, params.id)).pipe(Effect.map(fileResponse)),
      )
      .handle("getCapture", ({ params }) => as((who) => captures.get(who, params.id)))
      .handle("captureFile", ({ params }) =>
        as((who) => captures.file(who, params.id, params.part)).pipe(Effect.map(namedFileResponse)),
      )
      .handle("verifyCapture", ({ params }) => as((who) => captures.verify(who, params.id)))
      .handle("exportCapture", ({ params }) =>
        as((who) => captures.exportZip(who, params.id)).pipe(Effect.map(namedFileResponse)),
      );
  }),
);

const TasksHandlers = HttpApiBuilder.group(
  CompApi,
  "tasks",
  Effect.fn(function* (handlers) {
    const tasks = yield* Tasks;

    return handlers
      .handle("create", ({ payload }) => as((who) => tasks.create(who, payload)))
      .handle("update", ({ params, payload }) =>
        as((who) => tasks.update(who, params.id, payload)),
      );
  }),
);

const PeopleHandlers = HttpApiBuilder.group(
  CompApi,
  "people",
  Effect.fn(function* (handlers) {
    const people = yield* People;

    return handlers
      .handle("create", ({ payload }) => as((who) => people.create(who, payload)))
      .handle("update", ({ params, payload }) =>
        as((who) => people.update(who, params.id, payload)),
      )
      .handle("recordCheck", ({ params, payload }) =>
        as((who) => people.recordCheck(who, params.id, payload)),
      );
  }),
);

const PoliciesHandlers = HttpApiBuilder.group(
  CompApi,
  "policies",
  Effect.fn(function* (handlers) {
    const policies = yield* Policies;

    return handlers
      .handle("create", ({ payload }) => as((who) => policies.create(who, payload)))
      .handle("update", ({ params, payload }) =>
        as((who) => policies.update(who, params.id, payload)),
      )
      .handle("workingCopy", ({ params }) =>
        as((who) => policies.workingCopy(who, params.id, params.base)),
      )
      .handle("saveWorkingCopy", ({ params, payload }) =>
        as((who) => policies.saveWorkingCopy(who, params.id, params.base, payload)),
      )
      .handle("comment", ({ params, payload }) =>
        as((who) => policies.comment(who, params.id, payload)),
      )
      .handle("resolveComment", ({ params, payload }) =>
        as((who) => policies.resolveComment(who, params.id, params.commentId, payload.resolved)),
      )
      .handle("draftVersion", ({ params, payload }) =>
        as((who) => policies.draftVersion(who, params.id, payload)),
      )
      .handle("getVersion", ({ params }) =>
        as((who) => policies.getVersion(who, params.id, params.versionId)),
      )
      .handle("publish", ({ params, payload }) =>
        as((who) => policies.publish(who, params.id, payload.version_id)),
      )
      .handle("decline", ({ params, payload }) =>
        as((who) => policies.decline(who, params.id, payload.version_id)),
      )
      .handle("acknowledge", ({ params }) => as((who) => policies.acknowledge(who, params.id)));
  }),
);

const VendorsHandlers = HttpApiBuilder.group(
  CompApi,
  "vendors",
  Effect.fn(function* (handlers) {
    const vendors = yield* Vendors;

    return handlers
      .handle("create", ({ payload }) => as((who) => vendors.create(who, payload)))
      .handle("update", ({ params, payload }) =>
        as((who) => vendors.update(who, params.id, payload)),
      )
      .handle("uploadDocument", ({ params, payload }) =>
        as((who) => vendors.uploadDocument(who, params.id, payload)),
      )
      .handle("documentFile", ({ params }) =>
        as((who) => vendors.documentFile(who, params.id)).pipe(Effect.map(fileResponse)),
      )
      .handle("decideRequirement", ({ params, payload }) =>
        as((who) => vendors.decideRequirement(who, params.id, payload.status)),
      );
  }),
);

const RisksHandlers = HttpApiBuilder.group(
  CompApi,
  "risks",
  Effect.fn(function* (handlers) {
    const risks = yield* Risks;

    return handlers
      .handle("create", ({ payload }) => as((who) => risks.create(who, payload)))
      .handle("update", ({ params, payload }) => as((who) => risks.update(who, params.id, payload)))
      .handle("accept", ({ params, payload }) => as((who) => risks.accept(who, params.id, payload)))
      .handle("revokeAcceptance", ({ params }) =>
        as((who) => risks.revokeAcceptance(who, params.id)),
      );
  }),
);

const VendorFindingsHandlers = HttpApiBuilder.group(
  CompApi,
  "vendorFindings",
  Effect.fn(function* (handlers) {
    const findings = yield* VendorFindings;

    return handlers
      .handle("list", ({ query }) => as((who) => findings.list(who, query)))
      .handle("get", ({ params }) => as((who) => findings.get(who, params.id)))
      .handle("setStatus", ({ params, payload }) =>
        as((who) => findings.setStatus(who, params.id, payload)),
      );
  }),
);

/** `Controls.updateLinks` (spec 9.1.6): the LinkWriter lives with the findings. */
const ControlLinksHandlers = HttpApiBuilder.group(
  CompApi,
  "controlLinks",
  Effect.fn(function* (handlers) {
    const findings = yield* VendorFindings;

    return handlers.handle("update", ({ payload }) =>
      as((who) => findings.updateLinks(who, payload)),
    );
  }),
);

const VendorDocumentsHandlers = HttpApiBuilder.group(
  CompApi,
  "vendorDocuments",
  Effect.fn(function* (handlers) {
    const documents = yield* VendorDocuments;

    return handlers.handle("update", ({ params, payload }) =>
      as((who) => documents.update(who, params.id, payload)),
    );
  }),
);

/** The handlers of the compliance groups, provided to `CompApi`'s layer in routes.ts. */
export const ComplianceHandlers = Layer.mergeAll(
  FrameworksHandlers,
  ControlsHandlers,
  EvidenceHandlers,
  TasksHandlers,
  PeopleHandlers,
  PoliciesHandlers,
  VendorsHandlers,
  RisksHandlers,
  VendorFindingsHandlers,
  ControlLinksHandlers,
  VendorDocumentsHandlers,
);
