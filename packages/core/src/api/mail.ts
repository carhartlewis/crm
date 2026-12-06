import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Invalid, NoActiveWorkspace, NotFound, UpstreamUnavailable } from "./errors.ts";
import { Authentication } from "./authentication.ts";

export const MailDraftInput = Schema.Struct({
  to: Schema.Array(Schema.String).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  cc: Schema.optional(Schema.Array(Schema.String).check(Schema.isMaxLength(100))),
  subject: Schema.String.check(Schema.isMaxLength(998)),
  text: Schema.String.check(Schema.isMaxLength(200_000)),
  record: Schema.optional(
    Schema.Struct({ kind: Schema.Literals(["company", "contact", "deal"]), id: Schema.String }),
  ),
  replyToId: Schema.optional(Schema.String),
});

export const MailDraftSave = Schema.Struct({
  ...MailDraftInput.fields,
  expectedRevision: Schema.optional(Schema.String),
});

const MailDraftView = Schema.Struct({
  revision: Schema.String,
  id: Schema.String,
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String),
  subject: Schema.String,
  text: Schema.String,
  status: Schema.String,
  recordKind: Schema.NullOr(Schema.String),
  recordId: Schema.NullOr(Schema.String),
  replyToId: Schema.NullOr(Schema.String),
});

const mailErrors = [Invalid, NoActiveWorkspace, NotFound, UpstreamUnavailable];

export class MailApi extends HttpApiGroup.make("mail")
  .add(
    HttpApiEndpoint.put("setConnection", "/connection", {
      payload: Schema.Struct({ connect: Schema.Boolean }),
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: mailErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("getMessage", "/messages/:id", {
      params: { id: Schema.String },
      success: Schema.Struct({
        text: Schema.NullOr(Schema.String),
        html: Schema.NullOr(Schema.String),
      }),
      error: mailErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("replyDraft", "/activities/:id/reply-draft", {
      params: { id: Schema.String },
      success: Schema.Struct({ id: Schema.String }),
      error: mailErrors,
    }),
  )
  .add(
    HttpApiEndpoint.put("saveDraft", "/drafts/:id", {
      params: { id: Schema.String },
      payload: MailDraftSave,
      success: Schema.Struct({ id: Schema.String, revision: Schema.String }),
      error: mailErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("getDraft", "/drafts/:id", {
      params: { id: Schema.String },
      success: MailDraftView,
      error: mailErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("send", "/drafts/:id/send", {
      query: { revision: Schema.optional(Schema.String) },
      params: { id: Schema.String },
      success: Schema.Struct({
        id: Schema.String,
        gmailMessageId: Schema.String,
        txid: Schema.optional(Schema.Number),
        logged: Schema.optional(Schema.Boolean),
      }),
      error: mailErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/mail") {}
