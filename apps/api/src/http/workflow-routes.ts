import { CompApi, CurrentSession, CurrentUser, NotFound, Unauthorized } from "@comp/core/api";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { Auth } from "../domains/auth/auth.ts";
import {
  type WorkflowActor,
  type WorkflowFailure,
  Workflows,
} from "../domains/workflows/workflows.ts";
import { EditorApiRoutes } from "./internal-api/internal-routes.ts";
import { proxyFailure, segment } from "./proxy-failure.ts";

/**
 * Workflows over HTTP (spec 6, 8):
 * - the `workflows` HttpApi group for the browser (`/api/workflows/*`);
 * - the `workflows` agent's routes (`/api/agent/workflows/:id/*`, `InternalEditorApi`);
 * - the browser proxy to the agent's chat (`/api/workflows/:id/agent/*`), which forwards only the
 *   member's own session.
 */

/** The member as a workflow handler sees them. */
const actor = Effect.gen(function* () {
  const user = yield* CurrentUser;
  const session = yield* CurrentSession;

  return {
    userId: user.id,
    activeWorkspaceId: session.activeWorkspaceId,
    name: user.name,
    email: user.email,
  } satisfies WorkflowActor;
});

/** Runs a service call as the member. */
const as = <A>(fn: (who: WorkflowActor) => Effect.Effect<A, WorkflowFailure>) =>
  Effect.flatMap(actor, fn);

export const WorkflowsHandlers = HttpApiBuilder.group(CompApi, "workflows", (handlers) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows;

    return handlers
      .handle("create", ({ payload }) => as((who) => workflows.create(who, payload)))
      .handle("get", ({ params }) => as((who) => workflows.get(who, params.id)))
      .handle("update", ({ params, payload }) =>
        as((who) => workflows.update(who, params.id, payload)),
      )
      .handle("stepCode", ({ params }) =>
        as((who) =>
          workflows
            .stepCode(who, params.id, params.key)
            .pipe(Effect.map(({ key, code }) => ({ key, code }))),
        ),
      )
      .handle("publish", ({ params, payload }) =>
        as((who) =>
          workflows.publish(who, params.id, payload.note, {
            draftVersion: payload.draftVersion,
            draftRevision: payload.draftRevision,
          }),
        ),
      )
      .handle("versions", ({ params }) => as((who) => workflows.versions(who, params.id)))
      .handle("version", ({ params }) =>
        as((who) => workflows.version(who, params.id, params.versionId)),
      )
      .handle("restoreVersion", ({ params }) =>
        as((who) => workflows.restoreVersion(who, params.id, params.versionId)),
      )
      .handle("compare", ({ params, query }) =>
        as((who) => workflows.compare(who, params.id, query.against)),
      )
      .handle("reset", ({ params }) => as((who) => workflows.reset(who, params.id)))
      .handle("pause", ({ params }) => as((who) => workflows.setStatus(who, params.id, "pause")))
      .handle("resume", ({ params }) => as((who) => workflows.setStatus(who, params.id, "resume")))
      .handle("archive", ({ params }) =>
        as((who) => workflows.setStatus(who, params.id, "archive")),
      )
      .handle("bulk", ({ payload }) =>
        as((who) => workflows.bulk(who, payload.action, payload.ids)),
      )
      .handle("run", ({ params, payload }) => as((who) => workflows.run(who, params.id, payload)))
      .handle("preview", ({ params, payload }) =>
        as((who) => workflows.preview(who, params.id, payload.input)),
      )
      .handle("runDetail", ({ params }) =>
        as((who) => workflows.runDetail(who, params.id, params.runId)),
      )
      .handle("cancelRun", ({ params }) =>
        as((who) => workflows.cancelRun(who, params.id, params.runId)),
      )
      .handle("subjectRuns", ({ params }) =>
        as((who) => workflows.subjectRuns(who, params.kind, params.subjectId)),
      )
      .handle("chat", ({ params }) => as((who) => workflows.chat(who, params.id)));
  }),
);

const PROXY_PATH = /^\/api\/workflows\/([^/]+)\/agent(\/.*)$/;

/**
 * The browser's `useEveAgent` uses `/api/workflows/<id>/agent` as its base URL (spec 6). The
 * member must be able to read the workflow, and only their own session's routes pass. A raw
 * route: eve's NDJSON stream passes straight through.
 */
const EditorProxyRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const workflows = yield* Workflows;

    yield* router.add("*", "/api/workflows/:id/agent/*", (request) =>
      Effect.gen(function* () {
        const match = PROXY_PATH.exec(new URL(request.url, "http://api").pathname);

        const session = yield* auth
          .session(new Headers(request.headers))
          .pipe(Effect.orElseSucceed(() => Option.none()));

        if (Option.isNone(session))
          return proxyFailure(new Unauthorized({ message: "Not signed in" }));

        const workflowId = match?.[1] ? segment(match[1]) : null;

        if (!workflowId || !match?.[2])
          return proxyFailure(new NotFound({ message: "Chat not found" }));

        const { user, activeWorkspaceId } = session.value;
        const web = yield* Effect.orDie(HttpServerRequest.toWeb(request));

        return yield* workflows
          .forward(
            { userId: user.id, activeWorkspaceId, name: user.name, email: user.email },
            workflowId,
            match[2],
            web,
          )
          .pipe(
            Effect.map(HttpServerResponse.fromWeb),
            Effect.catch((error) => Effect.succeed(proxyFailure(error))),
          );
      }),
    );
  }),
);

export const WorkflowRoutes = Layer.mergeAll(EditorApiRoutes, EditorProxyRoutes);
