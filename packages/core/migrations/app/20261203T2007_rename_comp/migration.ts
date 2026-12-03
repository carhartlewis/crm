#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/f811c80b87d76954ed7daa14da02621db1d4cdb9bc290bcb17c2ff4d6ca18fe1/contract';
import endContract from '../../snapshots/f811c80b87d76954ed7daa14da02621db1d4cdb9bc290bcb17c2ff4d6ca18fe1/contract.json' with { type: 'json' };
import startContract from '../../snapshots/f811c80b87d76954ed7daa14da02621db1d4cdb9bc290bcb17c2ff4d6ca18fe1/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';

const { sql: db, contract } = postgres({ contract: contractFromJson<End>(endContract) });

// The agent's MCP client was `crm-agent`. The API registers `comp-agent` at startup and the agent
// signs in again without a prompt, so the old client and everything it holds go.
const OLD_CLIENT = 'crm-agent';

// Spec 4.1, step 2. The SQL builder has no `regexp_replace`, so the value rewrites below are raw
// expressions inside builder updates (the prisma-8 skill's "builder cannot express" case). Each
// one works on the jsonb text, where step code is a JSON string: the patterns hold no character
// that JSON escapes, and `"kind": "crm"` matches only a grant, since jsonb prints every key as
// `"key": value` and a quote inside code is escaped.
//
// A definition still needs the rename while it holds the old grant kind, an old step SDK name or
// `CrmError`. Postgres regular expressions: `\m` and `\M` are word bounds.
const OLD_DEFINITION =
  '"kind": "crm"|\\{\\s*inputs\\s*,\\s*crm\\s*\\}|\\{\\s*crm\\s*,\\s*inputs\\s*\\}|\\{\\s*crm\\s*\\}|\\mcrm\\.(tools|apps|wait|emit|skip|retry|log)\\M|\\mCrmError\\M';

// The local bucket path of a stored image (`http://127.0.0.1:59000/crm/public/…`). Only the
// local storage host has a bucket segment; Vercel Blob and other hosts never match.
const OLD_IMAGE = '^(https?://(127\\.0\\.0\\.1|localhost)(:[0-9]+)?)/crm/';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dataTransform(contract, 'remove-crm-agent-client', {
        invariantId: 'rename-comp',
        check: () =>
          db.public.oauthClient
            .select('id')
            .where((f, fns) => fns.eq(f.clientId, OLD_CLIENT))
            .limit(1),
        run: [
          () => db.public.oauthAccessToken.delete().where((f, fns) => fns.eq(f.clientId, OLD_CLIENT)),
          () => db.public.oauthRefreshToken.delete().where((f, fns) => fns.eq(f.clientId, OLD_CLIENT)),
          () => db.public.oauthConsent.delete().where((f, fns) => fns.eq(f.clientId, OLD_CLIENT)),
          () =>
            db.public.oauthClientResource.delete().where((f, fns) => fns.eq(f.clientId, OLD_CLIENT)),
          () => db.public.oauthClient.delete().where((f, fns) => fns.eq(f.clientId, OLD_CLIENT)),
        ],
      }),
      // Each stored definition: published versions, drafts, draft graphs and checkpoints.
      this.dataTransform(contract, 'rename-workflow-versions', {
        check: () =>
          db.public.workflow_version
            .select('id')
            .where((f, fns) => oldDefinition(fns, f.definition))
            .limit(1),
        run: () =>
          db.public.workflow_version
            .update((f, fns) => ({ definition: renamed(fns, f.definition) }))
            .where((f, fns) => oldDefinition(fns, f.definition)),
      }),
      this.dataTransform(contract, 'rename-workflow-drafts', {
        check: () =>
          db.public.workflow
            .select('id')
            .where((f, fns) =>
              fns.or(oldDefinition(fns, f.draft_definition), oldDefinition(fns, f.draft_graph)),
            )
            .limit(1),
        run: () =>
          db.public.workflow
            .update((f, fns) => ({
              draft_definition: renamed(fns, f.draft_definition),
              draft_graph: renamed(fns, f.draft_graph),
              updated_at: f.updated_at,
            }))
            .where((f, fns) =>
              fns.or(oldDefinition(fns, f.draft_definition), oldDefinition(fns, f.draft_graph)),
            ),
      }),
      this.dataTransform(contract, 'rename-workflow-checkpoints', {
        check: () =>
          db.public.workflow_draft_checkpoint
            .select('id')
            .where((f, fns) => oldDefinition(fns, f.definition))
            .limit(1),
        run: () =>
          db.public.workflow_draft_checkpoint
            .update((f, fns) => ({ definition: renamed(fns, f.definition) }))
            .where((f, fns) => oldDefinition(fns, f.definition)),
      }),
      // Each image column that `ImageCache` writes.
      this.dataTransform(contract, 'rename-user-images', {
        check: () =>
          db.public.user
            .select('id')
            .where((f, fns) => oldImage(fns, f.image))
            .limit(1),
        run: () =>
          db.public.user
            .update((f, fns) => ({ image: bucket(fns, f.image) }))
            .where((f, fns) => oldImage(fns, f.image)),
      }),
      this.dataTransform(contract, 'rename-workspace-logos', {
        check: () =>
          db.public.workspace
            .select('id')
            .where((f, fns) => oldImage(fns, f.logo))
            .limit(1),
        run: () =>
          db.public.workspace
            .update((f, fns) => ({ logo: bucket(fns, f.logo) }))
            .where((f, fns) => oldImage(fns, f.logo)),
      }),
      this.dataTransform(contract, 'rename-vendor-logos', {
        check: () =>
          db.public.vendor
            .select('id')
            .where((f, fns) => oldImage(fns, f.logo))
            .limit(1),
        run: () =>
          db.public.vendor
            .update((f, fns) => ({ logo: bucket(fns, f.logo), updated_at: f.updated_at }))
            .where((f, fns) => oldImage(fns, f.logo)),
      }),
      this.dataTransform(contract, 'rename-contact-images', {
        check: () =>
          db.public.contact
            .select('id')
            .where((f, fns) => oldImage(fns, f.image_url))
            .limit(1),
        run: () =>
          db.public.contact
            .update((f, fns) => ({ image_url: bucket(fns, f.image_url), updated_at: f.updated_at }))
            .where((f, fns) => oldImage(fns, f.image_url)),
      }),
      this.dataTransform(contract, 'rename-company-logos', {
        check: () =>
          db.public.company
            .select('id')
            .where((f, fns) =>
              fns.or(
                oldImage(fns, f.logo_url),
                oldImage(fns, f.logo_dark_url),
                oldImage(fns, f.icon_url),
                oldImage(fns, f.icon_dark_url),
              ),
            )
            .limit(1),
        run: () =>
          db.public.company
            .update((f, fns) => ({
              logo_url: bucket(fns, f.logo_url),
              logo_dark_url: bucket(fns, f.logo_dark_url),
              icon_url: bucket(fns, f.icon_url),
              icon_dark_url: bucket(fns, f.icon_dark_url),
              updated_at: f.updated_at,
            }))
            .where((f, fns) =>
              fns.or(
                oldImage(fns, f.logo_url),
                oldImage(fns, f.logo_dark_url),
                oldImage(fns, f.icon_url),
                oldImage(fns, f.icon_dark_url),
              ),
            ),
      }),
    ];
  }
}

/** The functions a builder update's callback receives, and one value a raw expression takes. */
type Functions = Parameters<Parameters<typeof db.public.workflow.update>[0]>[1];

type Column = Parameters<Functions['raw']>[1];

/** Whether a stored definition still holds an old name. */
function oldDefinition(fns: Functions, column: Column) {
  return fns.raw`coalesce(${column}::text ~ ${OLD_DEFINITION}, false)`.returns('pg/bool@1');
}

/** Whether an image URL is on the old local bucket. */
function oldImage(fns: Functions, column: Column) {
  return fns.raw`coalesce(${column} ~ ${OLD_IMAGE}, false)`.returns('pg/bool@1');
}

/** A definition with the grant kind and the step SDK names of row 8 renamed. */
function renamed(fns: Functions, column: Column) {
  return fns.raw`regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(${column}::text, '"kind": "crm"', '"kind": "comp"', 'g'), '\\{(\\s*)inputs(\\s*),(\\s*)crm(\\s*)\\}', '{\\1inputs\\2,\\3comp\\4}', 'g'), '\\{(\\s*)crm(\\s*),(\\s*)inputs(\\s*)\\}', '{\\1comp\\2,\\3inputs\\4}', 'g'), '\\{(\\s*)crm(\\s*)\\}', '{\\1comp\\2}', 'g'), '\\mcrm\\.(tools|apps|wait|emit|skip|retry|log)\\M', 'comp.\\1', 'g'), '\\mCrmError\\M', 'CompError', 'g')::jsonb`.returns(
    { codecId: 'pg/jsonb@1', nullable: true },
  );
}

/** An image URL on the local bucket `comp` instead of `crm`. */
function bucket(fns: Functions, column: Column) {
  return fns.raw`regexp_replace(${column}, ${OLD_IMAGE}, '\\1/comp/')`.returns({
    codecId: 'pg/text@1',
    nullable: true,
  });
}

MigrationCLI.run(import.meta.url, M);
