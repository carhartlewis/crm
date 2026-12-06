import { Effect, Layer } from "effect";
import { HttpRouter, type HttpServerResponse } from "effect/http";
import type { HttpApiEndpoint } from "effect/http-api";
import { Auth, type McpPrincipal, type ProtectOptions } from "../../domains/auth/auth.ts";
import {
  AgentToken,
  SettleToken,
  StepToken,
  StepToolBadRequest,
  StepToolRefused,
} from "./agent-api.ts";
import { AgentCaller, privateAnswer, refuseBadInput, tokenCheck } from "./agent-token.ts";
import { EditorForbidden, EditorInvalid, EditorToken } from "./editor-api.ts";
import { BadRequest, Refused } from "./failures.ts";

/**
 * The server side of the agent's token middleware, in the raw routes' order: the guard
 * (`Auth.authorizeMcp`, whose own refusals pass unchanged), the token's own checks, then the body.
 * Every answer the handler gives is `no-store`.
 */
const guarded = <Bad, Refusal>(
  auth: typeof Auth.Service,
  options: ProtectOptions,
  badBody: (message: string) => Bad,
  refuse: (principal: McpPrincipal) => Effect.Effect<void, Refusal, HttpRouter.RouteContext>,
) => {
  return <X, R>(
    httpEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, X, R>,
    { endpoint }: { readonly endpoint: HttpApiEndpoint.Top },
  ) =>
    Effect.gen(function* () {
      const checked = yield* tokenCheck(auth, options);

      if (!checked.passed) return checked.response;

      yield* refuse(checked.principal);

      return yield* httpEffect.pipe(
        Effect.map(privateAnswer),
        Effect.catch(refuseBadInput(endpoint, "Invalid request", badBody)),
        Effect.provideService(AgentCaller, checked.principal),
      );
    });
};

const badRequest = (message: string) => new BadRequest({ message });

/** Chat and OAuth tokens. */
export const agentTokenLayer = Layer.effect(
  AgentToken,
  Effect.map(Auth, (auth) => AgentToken.of(guarded(auth, {}, badRequest, () => Effect.void))),
);

/** An agent step session's token (origin `workflow`): only it settles a step. */
export const settleTokenLayer = Layer.effect(
  SettleToken,
  Effect.map(Auth, (auth) =>
    SettleToken.of(
      guarded(auth, {}, badRequest, (principal) =>
        principal.agentOrigin === "workflow"
          ? Effect.void
          : Effect.fail(new Refused({ message: "Only a workflow session settles a step" })),
      ),
    ),
  ),
);

/** Step tokens only; the runner reads `{ ok: false, error, code }` refusals. */
export const stepTokenLayer = Layer.effect(
  StepToken,
  Effect.map(Auth, (auth) =>
    StepToken.of(
      guarded(
        auth,
        { steps: true },
        (error) => new StepToolBadRequest({ ok: false, error, code: "bad_request" }),
        (principal) =>
          principal.step
            ? Effect.void
            : Effect.fail(
                new StepToolRefused({
                  ok: false,
                  error: "A step token is required",
                  code: "unauthorized",
                }),
              ),
      ),
    ),
  ),
);

/**
 * Workflow editor tokens only, signed for the workflow in the path (spec 6): a token without that
 * workflow, or for another one, reaches nothing.
 */
export const editorTokenLayer = Layer.effect(
  EditorToken,
  Effect.map(Auth, (auth) =>
    EditorToken.of(
      guarded(
        auth,
        { editor: true },
        (message) => new EditorInvalid({ message, code: "invalid" }),
        Effect.fnUntraced(function* (principal) {
          if (principal.agentOrigin !== "workflow-editor")
            return yield* new EditorForbidden({
              message: "Only the workflow agent calls these routes.",
              code: "forbidden",
            });

          const { id } = yield* HttpRouter.params;

          if (principal.record?.kind !== "workflow" || principal.record.id !== id)
            return yield* new EditorForbidden({
              message: "This chat is about another workflow.",
              code: "forbidden",
            });
        }),
      ),
    ),
  ),
);
