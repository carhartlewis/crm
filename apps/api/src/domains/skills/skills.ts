import {
  Invalid,
  NoActiveWorkspace,
  NotFound,
  type SkillDetail,
  type SkillsShResult,
  type SkillSummary,
  UpstreamUnavailable,
} from "@comp/core/api";
import { skillDescriptionError, skillInstructionsError, skillNameError } from "@comp/integrations";
import { isSkillsShId } from "@comp/integrations/skills-sh";
import { Context, DateTime, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { SkillsShRefused } from "./errors.ts";
import { SkillsSh } from "./skills-sh.ts";
import { type AgentSkill, type Owner, type SkillRecord, SkillsStore } from "./skills-store.ts";

export type { AgentSkill, SkillRecord } from "./skills-store.ts";

/** Who is acting: the session user and the session's (unverified) active workspace. */
export interface SkillActor {
  readonly userId: string;
  readonly activeWorkspaceId: string | null;
}

/** A write's Postgres transaction id, for the client to wait for in its synced rows. */
type TxId = { readonly txid: number };

/** A skill just added: its id, and the transaction that added it. */
type AddedSkill = { readonly id: string; readonly txid: number };

export interface SkillsService {
  readonly list: (actor: SkillActor) => Effect.Effect<readonly SkillSummary[], NoActiveWorkspace>;
  readonly discover: (
    actor: SkillActor,
    query: string,
  ) => Effect.Effect<readonly SkillsShResult[], NoActiveWorkspace | UpstreamUnavailable>;
  readonly create: (
    actor: SkillActor,
    input: { name: string; description: string; content: string },
  ) => Effect.Effect<AddedSkill, NoActiveWorkspace | Invalid>;
  readonly install: (
    actor: SkillActor,
    sourceId: string,
  ) => Effect.Effect<AddedSkill, NoActiveWorkspace | Invalid | UpstreamUnavailable>;
  readonly get: (
    actor: SkillActor,
    id: string,
  ) => Effect.Effect<SkillDetail, NoActiveWorkspace | NotFound>;
  readonly setEnabled: (
    actor: SkillActor,
    id: string,
    enabled: boolean,
  ) => Effect.Effect<TxId, NoActiveWorkspace | NotFound>;
  readonly remove: (
    actor: SkillActor,
    id: string,
  ) => Effect.Effect<TxId, NoActiveWorkspace | NotFound>;
  /** The enabled skills of a workspace, for the agent. Empty for a non-member. */
  readonly forAgent: (owner: Owner) => Effect.Effect<readonly AgentSkill[]>;
}

const noWorkspace = () =>
  new NoActiveWorkspace({ message: "Choose a workspace you belong to first" });

const notFound = () => new NotFound({ message: "No such skill in this workspace" });

const skillsDown = () =>
  new UpstreamUnavailable({ message: "Skills could not be loaded. Try again." });

function toSummary(record: SkillRecord): SkillSummary {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    source: record.source,
    sourceId: record.sourceId,
    enabled: record.enabled,
    addedBy: record.addedBy,
    fileCount: Object.keys(record.files).length,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function toDetail(record: SkillRecord): SkillDetail {
  return {
    ...toSummary(record),
    content: record.content,
    files: Object.entries(record.files).map(([path, text]) => ({ path, size: text.length })),
  };
}

export class Skills extends Context.Service<Skills, SkillsService>()("@comp/api/skills/Skills") {
  /** Needs a `SkillsStore` and `SkillsSh`: their layers in the app, memory doubles in tests. */
  static readonly layer = Layer.effect(
    Skills,
    Effect.gen(function* () {
      const store = yield* SkillsStore;
      const skillsSh = yield* SkillsSh;

      const owner = Effect.fnUntraced(function* (actor: SkillActor) {
        const workspaceId = actor.activeWorkspaceId;

        if (!workspaceId) return yield* noWorkspace();

        if (!(yield* store.isMember({ workspaceId, userId: actor.userId }))) {
          return yield* noWorkspace();
        }

        return { workspaceId, userId: actor.userId };
      });

      const list = Effect.fn("Skills.list")(function* (actor: SkillActor) {
        const scope = yield* owner(actor);

        return (yield* store.list(scope.workspaceId)).map(toSummary);
      }, dieOnStoreError);

      const discover = Effect.fn("Skills.discover")(function* (actor: SkillActor, query: string) {
        const scope = yield* owner(actor);
        const text = query.trim();

        const [results, installed] = yield* Effect.all([
          // Before a real search (it needs 2 characters), show the most installed skills.
          (text.length < 2 ? skillsSh.top : skillsSh.search(text)).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("skills: skills.sh search failed", error.cause),
            ),
            Effect.mapError(skillsDown),
          ),
          store.list(scope.workspaceId),
        ]);

        const have = new Set(installed.map((skill) => skill.sourceId));

        return results.map(({ id, name, source, installs }) => ({
          id,
          name,
          source,
          installs,
          installed: have.has(id),
        }));
      }, dieOnStoreError);

      const create = Effect.fn("Skills.create")(function* (
        actor: SkillActor,
        input: { name: string; description: string; content: string },
      ) {
        const scope = yield* owner(actor);

        const error =
          skillNameError(input.name) ??
          skillDescriptionError(input.description) ??
          skillInstructionsError(input.content);

        if (error) return yield* new Invalid({ message: error });

        const name = input.name.trim();

        const inserted = yield* store.insert(
          scope,
          {
            name,
            description: input.description.trim(),
            content: input.content.trim(),
            files: {},
            source: "custom",
            sourceId: null,
            enabled: true,
          },
          yield* DateTime.nowAsDate,
        );

        if (!inserted.result) {
          return yield* new Invalid({
            message: `This workspace already has a skill named ${name}`,
          });
        }

        return { id: inserted.result, txid: inserted.txid };
      }, dieOnStoreError);

      const install = Effect.fn("Skills.install")(function* (actor: SkillActor, sourceId: string) {
        const scope = yield* owner(actor);

        if (!isSkillsShId(sourceId)) {
          return yield* new Invalid({ message: "That is not a skills.sh skill" });
        }

        const skill = yield* skillsSh.fetch(sourceId).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(
              `skills: fetching ${sourceId} failed`,
              error instanceof SkillsShRefused ? error.message : error.cause,
            ),
          ),
          Effect.catchTags({
            SkillsShRefused: (error) => Effect.fail(new Invalid({ message: error.message })),
            SkillsShUnavailable: () => Effect.fail(skillsDown()),
          }),
        );

        const inserted = yield* store.insert(
          scope,
          { ...skill, source: "skills.sh", sourceId, enabled: true },
          yield* DateTime.nowAsDate,
        );

        if (!inserted.result) {
          return yield* new Invalid({
            message: `This workspace already has a skill named ${skill.name}`,
          });
        }

        return { id: inserted.result, txid: inserted.txid };
      }, dieOnStoreError);

      const get = Effect.fn("Skills.get")(function* (actor: SkillActor, id: string) {
        const scope = yield* owner(actor);
        const record = yield* store.find(scope.workspaceId, id);

        if (!record) return yield* notFound();

        return toDetail(record);
      }, dieOnStoreError);

      const setEnabled = Effect.fn("Skills.setEnabled")(function* (
        actor: SkillActor,
        id: string,
        enabled: boolean,
      ) {
        const scope = yield* owner(actor);

        const changed = yield* store.setEnabled(
          scope.workspaceId,
          id,
          enabled,
          yield* DateTime.nowAsDate,
        );

        if (!changed.result) return yield* notFound();

        return { txid: changed.txid };
      }, dieOnStoreError);

      const remove = Effect.fn("Skills.remove")(function* (actor: SkillActor, id: string) {
        const scope = yield* owner(actor);
        const removed = yield* store.remove(scope.workspaceId, id);

        if (!removed.result) return yield* notFound();

        return { txid: removed.txid };
      }, dieOnStoreError);

      const forAgent = Effect.fn("Skills.forAgent")(function* (scope: Owner) {
        if (!(yield* store.isMember(scope))) return [];

        return yield* store.enabled(scope.workspaceId);
      }, dieOnStoreError);

      return Skills.of({ list, discover, create, install, get, setEnabled, remove, forAgent });
    }),
  );
}
