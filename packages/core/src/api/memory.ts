import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { Invalid, NoActiveWorkspace, NotFound, UpstreamUnavailable } from "./errors.ts";
import { TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

/** Where a remembered source came from (see `@comp/memory`). */
export const MemorySourceKind = Schema.Literals([
  "website_research",
  "research",
  "member_note",
  "agent_fact",
  "chat",
  "email",
]);

/** One remembered fact. Supermemory extracts facts from sources in the background. */
export const MemoryFact = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** Lasting (from the profile) rather than current. */
  isStatic: Schema.Boolean,
  /** Supermemory inferred it from several sources rather than reading it in one. */
  isInference: Schema.Boolean,
  createdAt: Schema.String,
});

export type MemoryFact = typeof MemoryFact.Type;

export const MemorySource = Schema.Struct({
  id: Schema.String,
  kind: Schema.NullOr(MemorySourceKind),
  title: Schema.String,
  status: Schema.Literals(["processing", "done", "failed"]),
  updatedAt: Schema.String,
});

export type MemorySource = typeof MemorySource.Type;

/** A source with its text and when it was first saved, for its record sheet. */
export const MemorySourceDetail = Schema.Struct({
  ...MemorySource.fields,
  content: Schema.String,
  createdAt: Schema.String,
});

export type MemorySourceDetail = typeof MemorySourceDetail.Type;

/** A workspace's or a record's memory, as the Workspace knowledge page and record sheets show it. */
export const Knowledge = Schema.Struct({
  /** False when the API has no memory store configured. */
  enabled: Schema.Boolean,
  /** The lasting summary (Supermemory's profile), then everything else, newest first. */
  profile: Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String })),
  facts: Schema.Array(MemoryFact),
  sources: Schema.Array(MemorySource),
});

export type Knowledge = typeof Knowledge.Type;

const GraphRelation = Schema.Literals(["updates", "extends", "derives"]);

/**
 * The graph's core: the workspace (or the company, on its Knowledge tab) that every source links
 * back to, as in comp-neo. The record's website research is the core once it lands (ADR 0026);
 * until then the core is drawn under this id, not stored, so it never opens as a source.
 */
export const MEMORY_CORE_ID = "memory-core";

/**
 * Sources and their facts in the shape `@supermemory/memory-graph` draws: each document is a
 * source, each memory a fact extracted from it, plus the core (`MEMORY_CORE_ID`) they link to.
 * The client builds it from the synced copy with `toMemoryGraph` (`@comp/core/memory`, ADR 0037).
 */
export const MemoryGraph = Schema.Struct({
  documents: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.NullOr(Schema.String),
      summary: Schema.NullOr(Schema.String),
      documentType: Schema.String,
      createdAt: Schema.String,
      updatedAt: Schema.String,
      memories: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          memory: Schema.String,
          content: Schema.NullOr(Schema.String),
          isStatic: Schema.Boolean,
          spaceId: Schema.String,
          isLatest: Schema.Boolean,
          isForgotten: Schema.Boolean,
          forgetAfter: Schema.NullOr(Schema.String),
          forgetReason: Schema.NullOr(Schema.String),
          version: Schema.Number,
          parentMemoryId: Schema.NullOr(Schema.String),
          rootMemoryId: Schema.NullOr(Schema.String),
          createdAt: Schema.String,
          updatedAt: Schema.String,
          relation: Schema.NullOr(GraphRelation),
          updatesMemoryId: Schema.NullOr(Schema.String),
          nextVersionId: Schema.NullOr(Schema.String),
          memoryRelations: Schema.NullOr(Schema.Record(Schema.String, GraphRelation)),
        }),
      ),
    }),
  ),
  totals: Schema.Struct({ sources: Schema.Number, facts: Schema.Number }),
});

export type MemoryGraph = typeof MemoryGraph.Type;

/** A fact that matches a search, with the source it came from. */
export const MemoryHit = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  sourceId: Schema.NullOr(Schema.String),
});

export type MemoryHit = typeof MemoryHit.Type;

const MemoryErrors = [NotFound, NoActiveWorkspace, Invalid, UpstreamUnavailable];

/**
 * The optional record a memory call is about (at most one); without one, the workspace's own
 * memory.
 */
const MemoryTarget = {
  companyId: Schema.optional(Schema.String),
  contactId: Schema.optional(Schema.String),
  dealId: Schema.optional(Schema.String),
};

/**
 * Workspace and record memory. Any member reads and writes it; the memory store's key stays
 * in the API.
 */
export class MemoryApi extends HttpApiGroup.make("memory")
  .add(
    HttpApiEndpoint.get("workspace", "/", { success: Knowledge, error: MemoryErrors }),
    HttpApiEndpoint.get("search", "/search", {
      query: { ...MemoryTarget, q: Schema.String },
      success: Schema.Array(MemoryHit),
      error: MemoryErrors,
    }),
    HttpApiEndpoint.get("source", "/sources/:id", {
      params: { id: Schema.String },
      query: MemoryTarget,
      success: MemorySourceDetail,
      error: MemoryErrors,
    }),
    /** Deletes a source and every fact read from it. */
    HttpApiEndpoint.delete("deleteSource", "/sources/:id", {
      params: { id: Schema.String },
      query: MemoryTarget,
      success: HttpApiSchema.NoContent,
      error: MemoryErrors,
    }),
    HttpApiEndpoint.get("company", "/companies/:id", {
      params: { id: Schema.String },
      success: Knowledge,
      error: MemoryErrors,
    }),
    HttpApiEndpoint.get("contact", "/contacts/:id", {
      params: { id: Schema.String },
      success: Knowledge,
      error: MemoryErrors,
    }),
    HttpApiEndpoint.get("deal", "/deals/:id", {
      params: { id: Schema.String },
      success: Knowledge,
      error: MemoryErrors,
    }),
    /**
     * A note in a member's own words, under the id the browser chose (`newNoteSourceId`, store id
     * `note-<uuid>`). Its source row is written at once and `txid` returned to await in the memory
     * sources shape; facts appear once the store has read it.
     */
    HttpApiEndpoint.post("addNote", "/notes", {
      payload: Schema.Struct({ ...MemoryTarget, id: Schema.String, text: Schema.String }),
      success: TxId,
      error: MemoryErrors,
    }),
    /** Reads the website again (context.dev) and replaces the earlier research. Not for contacts or deals. */
    HttpApiEndpoint.post("research", "/research", {
      payload: Schema.Struct(MemoryTarget),
      success: HttpApiSchema.NoContent,
      error: MemoryErrors,
    }),
    HttpApiEndpoint.post("forget", "/forget", {
      payload: Schema.Struct({ ...MemoryTarget, factId: Schema.String }),
      success: HttpApiSchema.NoContent,
      error: MemoryErrors,
    }),
    /**
     * Starts refreshing the workspace's stale fact copies (`MEMORY_FACTS_SYNC_PATH`) and returns
     * at once; the copies arrive through sync. ⌘K calls it when it opens.
     */
    HttpApiEndpoint.post("refresh", "/refresh", {
      success: HttpApiSchema.NoContent,
      error: MemoryErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/memory") {}
