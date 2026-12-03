#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/4fcdc866ca8e7e7425b2da6a1f160bff57118788dff81e340834ea37a5c5f09d/contract';
import endContract from '../../snapshots/4fcdc866ca8e7e7425b2da6a1f160bff57118788dff81e340834ea37a5c5f09d/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/f811c80b87d76954ed7daa14da02621db1d4cdb9bc290bcb17c2ff4d6ca18fe1/contract';
import startContract from '../../snapshots/f811c80b87d76954ed7daa14da02621db1d4cdb9bc290bcb17c2ff4d6ca18fe1/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';

const client = postgres({ contract: contractFromJson<End>(endContract) });
const { sql: db, contract } = client;

// Spec 9.1.3, "Migration of today's rows". The SQL builder cannot insert rows from a select
// (prisma/orm#30488) or set a column from a subquery or a joined table (prisma/orm#30489), and a
// vendor per connection, the Slack rows and the workflow grants need both. So, as in
// `20261203T2007_rename_comp`, those steps are raw SQL inside data transforms: whole statements
// on the client's raw lane, or raw expressions inside builder queries. Each `check` still finds
// the rows that remain, so a database with nothing to move skips the step.
//
// This migration only moves data. `credentials` keep the sealed value they had: the API seals a
// row again in its new form (AES-256-GCM, HKDF from BETTER_AUTH_SECRET, associated data
// `connection:<workspaceId>:<connectionId>`) the first time it opens one.

const OLD_SLACK = '@native/slack';
const CUSTOM_PREFIX = 'custom:';
const CONNECTION_PREFIX = 'cnx_';
const VENDOR_PREFIX = 'vnd_';

// The catalog entries a stored connection can name, as they were when this migration was written
// (`@comp/integrations`). Frozen here, so a later catalog change does not change this migration.
const CATALOG = JSON.stringify(
  [
    ['aws', 'AWS', 'aws.amazon.com'],
    ['google-workspace', 'Google Workspace', 'workspace.google.com'],
    ['slack', 'Slack', 'slack.com'],
    ['granola', 'Granola', 'granola.ai'],
    ['superhuman', 'Superhuman', 'superhuman.com'],
    ['apollo', 'Apollo', 'apollo.io'],
    ['lusha', 'Lusha', 'lusha.com'],
    ['explorium', 'Explorium', 'explorium.ai'],
    ['clay', 'Clay', 'clay.com'],
    ['harmonic', 'Harmonic', 'harmonic.ai'],
    ['happenstance', 'Happenstance', 'happenstance.ai'],
    ['common-room', 'Common Room', 'commonroom.io'],
    ['fairvalid', 'FairValid', 'fairvalid.com'],
    ['tavily', 'Tavily', 'tavily.com'],
    ['you-com', 'You.com', 'you.com'],
    ['search1api', 'Search1API', 'search1api.com'],
    ['specstream', 'Specstream', 'specstream.ai'],
    ['similarweb', 'Similarweb', 'similarweb.com'],
    ['cb-insights', 'CB Insights', 'cbinsights.com'],
    ['factiva', 'Factiva', 'dowjones.com'],
    ['fireflies', 'Fireflies', 'fireflies.ai'],
    ['fathom', 'Fathom', 'fathom.ai'],
    ['otter', 'Otter', 'otter.ai'],
    ['grain', 'Grain', 'grain.com'],
    ['circleback', 'Circleback', 'circleback.ai'],
    ['read-ai', 'Read AI', 'read.ai'],
    ['fellow', 'Fellow', 'fellow.ai'],
    ['sybill', 'Sybill', 'sybill.ai'],
    ['calendly', 'Calendly', 'calendly.com'],
    ['cal-com', 'Cal.com', 'cal.com'],
    ['outreach', 'Outreach', 'outreach.io'],
    ['instantly', 'Instantly', 'instantly.ai'],
    ['lemlist', 'lemlist', 'lemlist.com'],
    ['mixmax', 'Mixmax', 'mixmax.com'],
    ['attio', 'Attio', 'attio.com'],
    ['close', 'Close', 'close.com'],
    ['streak', 'Streak', 'streak.com'],
    ['stripe', 'Stripe', 'stripe.com'],
    ['pandadoc', 'PandaDoc', 'pandadoc.com'],
    ['crossbeam', 'Crossbeam', 'crossbeam.com'],
    ['intercom', 'Intercom', 'intercom.com'],
    ['pylon', 'Pylon', 'usepylon.com'],
  ].map(([id, name, domain]) => ({ id, name, domain })),
);

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropConstraint({
        schema: 'public',
        table: 'connection',
        constraint: 'connection_workspace_id_user_id_integration_key',
      }),
      this.dropIndex({
        schema: 'public',
        table: 'connection',
        index: 'connection_slack_team_90f13324',
      }),
      this.createTable({
        schema: 'public',
        table: 'slack_member',
        columns: [
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('slack_user_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('team_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('user_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['team_id', 'slack_user_id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'vendor_finding',
        columns: [
          col('account_key', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('check_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('check_title', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('connection_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('details', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('fingerprint', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('first_found_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('fix_applied_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('last_scan_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('last_seen_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('provider', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('region', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('resolved_by', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('resource_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('resource_kind', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('risk_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('service', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('severity', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('open'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('suppressed', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('suppression_reason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('updated_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('vendor_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('verified_absent', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('verified_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('verified_scan_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'vendor_scan',
        columns: [
          col('connection_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('coverage', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('error_code', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('finished_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('fixed', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('found', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('leased_until', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('reopened', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('started_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('queued'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('trigger', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('vendor_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'vendor_scan_error_length_7299c496',
            sql`error IS NULL OR char_length(error) <= 300`,
          ),
        ],
      }),
      this.addColumn({
        schema: 'public',
        table: 'connection',
        column: col('account_key', 'text', {
          notNull: true,
          default: lit(''),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'connection',
        column: col('connected_by_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'connection',
        column: col('last_error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'connection',
        column: col('last_scan_at', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'connection',
        column: col('next_scan_at', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'connection',
        column: col('scan_interval_minutes', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'connection',
        column: col('status', 'text', {
          notNull: true,
          default: lit('active'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'vendor_document',
        column: col('scope_covers_service', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'connection',
        column: col('key', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'connection',
        column: col('vendor_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.dropNotNull({ schema: 'public', table: 'connection', column: 'user_id' }),
      // A custom connector's connections name it `custom:<connectorId>`; the old integration value
      // (the connector's key) stays the tool prefix, as `key`.
      this.dataTransform(contract, 'custom-connector-integrations', {
        check: () =>
          db.public.connection
            .select('id')
            .where((f, fns) => customConnection(fns, f.workspace_id, f.integration))
            .limit(1),
        run: () =>
          db.public.connection
            .update((f, fns) => ({
              key: f.integration,
              integration: fns.raw`${CUSTOM_PREFIX}::text || (SELECT cc.id FROM custom_connector cc WHERE cc.workspace_id = ${f.workspace_id} AND cc.key = ${f.integration})`.returns(
                'pg/text@1',
              ),
            }))
            .where((f, fns) => customConnection(fns, f.workspace_id, f.integration)),
      }),
      // Each member's Slack user becomes a `slack_member` row. A Slack user linked in two
      // workspaces keeps the newest link.
      this.dataTransform(contract, 'slack-members', {
        check: () =>
          db.public.connection
            .select('id')
            .where((f, fns) => unlinkedSlackUser(fns, f.integration, f.credentials))
            .limit(1),
        run: () =>
          client.raw.sql`INSERT INTO slack_member (workspace_id, user_id, team_id, slack_user_id, created_at)
            SELECT DISTINCT ON (split_part(c.credentials, ':', 1), split_part(c.credentials, ':', 2))
              c.workspace_id, c.user_id, split_part(c.credentials, ':', 1), split_part(c.credentials, ':', 2), c.created_at
            FROM connection c
            WHERE c.integration = ${OLD_SLACK}::text AND c.user_id IS NOT NULL
            ORDER BY split_part(c.credentials, ':', 1), split_part(c.credentials, ':', 2), c.updated_at DESC
            ON CONFLICT (team_id, slack_user_id) DO NOTHING`
            .affectedCount()
            .build(),
      }),
      // The Slack rows of one workspace and one team become one workspace connection with the
      // newest bot token. The team id moves to `account_key`, so `credentials` keeps only the
      // sealed token; the API seals it again in the new form on first read.
      this.dataTransform(contract, 'slack-workspace-connections', {
        check: () =>
          db.public.connection
            .select('id')
            .where((f, fns) => slackTeamWithoutConnection(fns, f.workspace_id, f.integration, f.credentials))
            .limit(1),
        run: () => statement(SLACK_WORKSPACE_CONNECTIONS),
      }),
      this.dataTransform(contract, 'remove-member-slack-connections', {
        check: () =>
          db.public.connection
            .select('id')
            .where((f, fns) => fns.eq(f.integration, OLD_SLACK))
            .limit(1),
        run: () => db.public.connection.delete().where((f, fns) => fns.eq(f.integration, OLD_SLACK)),
      }),
      // Each connection gets the vendor of its integration: the workspace vendor whose domain is
      // the entry's domain (or the custom connector's), or a new one in review. An integration
      // that is in neither list matches a vendor of the same `integration`.
      this.dataTransform(contract, 'connection-vendors', {
        check: () => rows(CONNECTIONS_WITHOUT_VENDOR),
        run: () => statement(INSERT_VENDORS),
      }),
      this.dataTransform(contract, 'backfill-connection-vendor_id', {
        backfillsColumn: { schema: 'public', table: 'connection', column: 'vendor_id' },
        check: () =>
          db.public.connection
            .select('id')
            .where((f, fns) => fns.eq(f.vendor_id, null))
            .limit(1),
        run: () => statement(SET_CONNECTION_VENDORS),
      }),
      this.dataTransform(contract, 'backfill-connection-key', {
        backfillsColumn: { schema: 'public', table: 'connection', column: 'key' },
        check: () =>
          db.public.connection
            .select('id')
            .where((f, fns) => fns.eq(f.key, null))
            .limit(1),
        run: () =>
          db.public.connection
            .update((f) => ({ key: f.integration }))
            .where((f, fns) => fns.eq(f.key, null)),
      }),
      this.setNotNull({ schema: 'public', table: 'connection', column: 'key' }),
      this.setNotNull({ schema: 'public', table: 'connection', column: 'vendor_id' }),
      // Stored workflow grants named an app by its slug. Each slug with a workspace connection of
      // that integration now names the connection (`cnx_…`). Personal connections are not
      // grantable, so a grant with no workspace connection keeps its slug and refuses at run.
      this.dataTransform(contract, 'workflow-version-grants', {
        check: () =>
          db.public.workflow_version
            .select('id')
            .where((f, fns) => slugGrant(fns, f.workspace_id, f.definition))
            .limit(1),
        run: () =>
          db.public.workflow_version
            .update((f, fns) => ({ definition: grantsMapped(fns, f.workspace_id, f.definition) }))
            .where((f, fns) => slugGrant(fns, f.workspace_id, f.definition)),
      }),
      this.dataTransform(contract, 'workflow-draft-grants', {
        check: () =>
          db.public.workflow
            .select('id')
            .where((f, fns) =>
              fns.or(
                slugGrant(fns, f.workspace_id, f.draft_definition),
                slugGrant(fns, f.workspace_id, f.draft_graph),
              ),
            )
            .limit(1),
        run: () =>
          db.public.workflow
            .update((f, fns) => ({
              draft_definition: grantsMapped(fns, f.workspace_id, f.draft_definition),
              draft_graph: grantsMapped(fns, f.workspace_id, f.draft_graph),
              updated_at: f.updated_at,
            }))
            .where((f, fns) =>
              fns.or(
                slugGrant(fns, f.workspace_id, f.draft_definition),
                slugGrant(fns, f.workspace_id, f.draft_graph),
              ),
            ),
      }),
      this.dataTransform(contract, 'workflow-checkpoint-grants', {
        check: () =>
          db.public.workflow_draft_checkpoint
            .select('id')
            .where((f, fns) => slugGrant(fns, f.workspace_id, f.definition))
            .limit(1),
        run: () =>
          db.public.workflow_draft_checkpoint
            .update((f, fns) => ({ definition: grantsMapped(fns, f.workspace_id, f.definition) }))
            .where((f, fns) => slugGrant(fns, f.workspace_id, f.definition)),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'connection',
        constraint: 'connection_last_error_length_33500e83',
        expression: sql`last_error IS NULL OR char_length(last_error) <= 300`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'connection',
        constraint: 'connection_scan_interval_75816bdc',
        expression: sql`scan_interval_minutes IS NULL OR scan_interval_minutes BETWEEN 60 AND 43200`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'vendor_finding',
        constraint: 'vendor_finding_workspace_id_fingerprint_key',
        columns: ['workspace_id', 'fingerprint'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'connection',
        index: 'connection_connected_by_id_idx_d91368c4',
        columns: ['connected_by_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'connection',
        index: 'connection_next_scan_7efb1624',
        columns: ['next_scan_at'],
        extras: { where: sql`status = 'active' AND scan_interval_minutes IS NOT NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'connection',
        index: 'connection_vendor_id_idx_77af3ed6',
        columns: ['vendor_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'connection',
        index: 'connection_workspace_account_aaa12849',
        columns: ['workspace_id', 'vendor_id', 'account_key'],
        extras: { where: sql`user_id IS NULL`, unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'connection',
        index: 'connection_workspace_key_b6516378',
        columns: ['workspace_id', 'key'],
        extras: { where: sql`user_id IS NULL`, unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'connection',
        index: 'connection_personal_c69066f4',
        columns: ['workspace_id', 'user_id', 'integration'],
        extras: { where: sql`user_id IS NOT NULL`, unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'slack_member',
        index: 'slack_member_user_id_idx_6c952402',
        columns: ['user_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'slack_member',
        index: 'slack_member_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'slack_member',
        index: 'slack_member_workspace_id_user_id_idx_49e01545',
        columns: ['workspace_id', 'user_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'vendor_finding',
        index: 'vendor_finding_connection_id_idx_6326007a',
        columns: ['connection_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'vendor_finding',
        index: 'vendor_finding_risk_id_idx_7e1d15cb',
        columns: ['risk_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'vendor_finding',
        index: 'vendor_finding_vendor_id_idx_77af3ed6',
        columns: ['vendor_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'vendor_finding',
        index: 'vendor_finding_workspace_id_vendor_id_status_idx_db5f7315',
        columns: ['workspace_id', 'vendor_id', 'status'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'vendor_scan',
        index: 'vendor_scan_active_4c9674d7',
        columns: ['connection_id'],
        extras: { where: sql`status IN ('queued', 'running', 'importing')`, unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'vendor_scan',
        index: 'vendor_scan_connection_id_idx_6326007a',
        columns: ['connection_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'vendor_scan',
        index: 'vendor_scan_lease_20900153',
        columns: ['leased_until'],
        extras: { where: sql`status IN ('running', 'importing')` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'vendor_scan',
        index: 'vendor_scan_vendor_id_idx_77af3ed6',
        columns: ['vendor_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'vendor_scan',
        index: 'vendor_scan_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'vendor_scan',
        index: 'vendor_scan_workspace_id_vendor_id_created_at_idx_8c7e3011',
        columns: ['workspace_id', 'vendor_id', 'created_at'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'connection',
        foreignKey: {
          name: 'connection_connected_by_id_fkey',
          columns: ['connected_by_id'],
          references: { schema: 'public', table: 'user', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'connection',
        foreignKey: {
          name: 'connection_vendor_id_fkey',
          columns: ['vendor_id'],
          references: { schema: 'public', table: 'vendor', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'slack_member',
        foreignKey: {
          name: 'slack_member_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'slack_member',
        foreignKey: {
          name: 'slack_member_user_id_fkey',
          columns: ['user_id'],
          references: { schema: 'public', table: 'user', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'vendor_finding',
        foreignKey: {
          name: 'vendor_finding_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'vendor_finding',
        foreignKey: {
          name: 'vendor_finding_vendor_id_fkey',
          columns: ['vendor_id'],
          references: { schema: 'public', table: 'vendor', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'vendor_finding',
        foreignKey: {
          name: 'vendor_finding_connection_id_fkey',
          columns: ['connection_id'],
          references: { schema: 'public', table: 'connection', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'vendor_finding',
        foreignKey: {
          name: 'vendor_finding_risk_id_fkey',
          columns: ['risk_id'],
          references: { schema: 'public', table: 'risk', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'vendor_scan',
        foreignKey: {
          name: 'vendor_scan_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'vendor_scan',
        foreignKey: {
          name: 'vendor_scan_vendor_id_fkey',
          columns: ['vendor_id'],
          references: { schema: 'public', table: 'vendor', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'vendor_scan',
        foreignKey: {
          name: 'vendor_scan_connection_id_fkey',
          columns: ['connection_id'],
          references: { schema: 'public', table: 'connection', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
    ];
  }
}

/** The functions a builder query's callbacks receive, and one value a raw expression takes. */
type Functions = Parameters<Parameters<typeof db.public.connection.update>[0]>[1];

type Column = Parameters<Functions['raw']>[1];

/** A tagged template's strings for SQL text built here from constants, with no values. */
function text(sqlText: string): TemplateStringsArray {
  return Object.assign([sqlText], { raw: [sqlText] });
}

/** A whole statement on the raw lane. */
function statement(sqlText: string) {
  return client.raw.sql(text(sqlText)).affectedCount().build();
}

/** A rowset query on the raw lane, for a `check`: any row means work remains. */
function rows(sqlText: string) {
  return client.raw.sql(text(sqlText)).returnsRow({ id: 'pg/text@1' }).build();
}

/** A SQL string literal of a constant of this file. */
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/**
 * 24 random base62 characters, as `createId` makes them, as a lateral subquery with a column
 * `body`. It reads `outer`, a column of the row it joins, so Postgres makes one per row.
 */
const randomBody = (outer: string) => `SELECT string_agg(substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', 1 + floor(random() * 62)::int, 1), '') AS body
  FROM generate_series(1, 24 + 0 * coalesce(char_length(${outer}::text), 0))`;

/**
 * The vendor a connection `c` belongs with, as a lateral subquery with `name` and `domain`: its
 * catalog entry, else its custom connector (the domain of its MCP URL, as `connectorDomain` makes
 * it), else its integration with no domain.
 */
const TARGET = `SELECT coalesce(cat.name, cc.name, c.integration) AS name, coalesce(cat.domain, cc.domain) AS domain
  FROM (SELECT 1) one
  LEFT JOIN jsonb_to_recordset(${literal(CATALOG)}::jsonb) AS cat(id text, name text, domain text)
    ON cat.id = c.integration
  LEFT JOIN (
    SELECT custom.id, custom.name,
      regexp_replace(lower(substring(custom.mcp_url FROM '^https?://([^/:?#]+)')), '^(mcp|api|server|www)\\.([^.]+\\..+)$', '\\2') AS domain
    FROM custom_connector custom
    WHERE custom.workspace_id = c.workspace_id
  ) cc ON ${literal(CUSTOM_PREFIX)} || cc.id = c.integration`;

/** The workspace vendors that match a connection `c` and its target `t`. */
const MATCHING_VENDORS = `SELECT v.id FROM vendor v
  WHERE v.workspace_id = c.workspace_id
    AND CASE WHEN t.domain IS NULL THEN v.integration = c.integration ELSE lower(v.domain) = t.domain END`;

const CONNECTIONS_WITHOUT_VENDOR = `SELECT c.id FROM connection c
  CROSS JOIN LATERAL (${TARGET}) t
  WHERE c.vendor_id IS NULL AND NOT EXISTS (${MATCHING_VENDORS})
  LIMIT 1`;

/** One vendor in review for each workspace and target that has none. */
const INSERT_VENDORS = `INSERT INTO vendor (id, workspace_id, name, domain, integration, status, created_at, updated_at)
  SELECT ${literal(VENDOR_PREFIX)} || id_body.body, target.workspace_id, target.name, target.domain, target.integration, 'in_review', now(), now()
  FROM (
    SELECT DISTINCT ON (c.workspace_id, coalesce(t.domain, c.integration))
      c.workspace_id, c.integration, t.name, t.domain
    FROM connection c
    CROSS JOIN LATERAL (${TARGET}) t
    WHERE c.vendor_id IS NULL AND NOT EXISTS (${MATCHING_VENDORS})
    ORDER BY c.workspace_id, coalesce(t.domain, c.integration), c.created_at
  ) target
  CROSS JOIN LATERAL (${randomBody('target.integration')}) id_body`;

/** Each connection's vendor: an active one before an archived one, then the oldest. */
const SET_CONNECTION_VENDORS = `UPDATE connection c SET vendor_id = (
    SELECT v.id FROM (${TARGET}) t
    CROSS JOIN LATERAL (
      SELECT v.id FROM vendor v
      WHERE v.workspace_id = c.workspace_id
        AND CASE WHEN t.domain IS NULL THEN v.integration = c.integration ELSE lower(v.domain) = t.domain END
      ORDER BY v.status = 'archived', v.created_at, v.id
      LIMIT 1
    ) v
  )
  WHERE c.vendor_id IS NULL`;

/**
 * One workspace connection per workspace and Slack team, from its newest member row: key `slack`,
 * then `slack-2` and on for more teams; the team id as `account_key`; the sealed token alone as
 * `credentials` (the part after `<team>:<slack user>:`).
 */
const SLACK_WORKSPACE_CONNECTIONS = `INSERT INTO connection (id, workspace_id, vendor_id, integration, user_id, key, account_key, access, status, credentials, connected_by_id, created_at, updated_at)
  SELECT ${literal(CONNECTION_PREFIX)} || id_body.body, team.workspace_id, NULL, 'slack', NULL,
    CASE WHEN team.n = 1 THEN 'slack' ELSE 'slack-' || team.n END,
    team.team_id, 'write', 'active', team.token, team.user_id, team.created_at, team.updated_at
  FROM (
    SELECT newest.*, row_number() OVER (PARTITION BY newest.workspace_id ORDER BY newest.created_at, newest.team_id) AS n
    FROM (
      SELECT DISTINCT ON (c.workspace_id, split_part(c.credentials, ':', 1))
        c.workspace_id,
        split_part(c.credentials, ':', 1) AS team_id,
        substring(c.credentials FROM char_length(split_part(c.credentials, ':', 1)) + char_length(split_part(c.credentials, ':', 2)) + 3) AS token,
        c.user_id,
        min(c.created_at) OVER (PARTITION BY c.workspace_id, split_part(c.credentials, ':', 1)) AS created_at,
        c.updated_at
      FROM connection c
      WHERE c.integration = ${literal(OLD_SLACK)}
      ORDER BY c.workspace_id, split_part(c.credentials, ':', 1), c.updated_at DESC
    ) newest
  ) team
  CROSS JOIN LATERAL (${randomBody('team.team_id')}) id_body
  WHERE NOT EXISTS (
    SELECT 1 FROM connection w
    WHERE w.workspace_id = team.workspace_id AND w.user_id IS NULL
      AND w.integration = 'slack' AND w.account_key = team.team_id
  )`;

/** Whether a connection names a custom connector of its workspace by key. */
function customConnection(fns: Functions, workspaceId: Column, integration: Column) {
  return fns.raw`EXISTS (SELECT 1 FROM custom_connector cc WHERE cc.workspace_id = ${workspaceId} AND cc.key = ${integration})`.returns(
    'pg/bool@1',
  );
}

/** Whether a member's Slack row has no `slack_member` row for its Slack user yet. */
function unlinkedSlackUser(fns: Functions, integration: Column, credentials: Column) {
  return fns.raw`(${integration} = ${OLD_SLACK}::text AND NOT EXISTS (SELECT 1 FROM slack_member m WHERE m.team_id = split_part(${credentials}, ':', 1) AND m.slack_user_id = split_part(${credentials}, ':', 2)))`.returns(
    'pg/bool@1',
  );
}

/** Whether a member's Slack row has no workspace connection for its team yet. */
function slackTeamWithoutConnection(
  fns: Functions,
  workspaceId: Column,
  integration: Column,
  credentials: Column,
) {
  return fns.raw`(${integration} = ${OLD_SLACK}::text AND NOT EXISTS (SELECT 1 FROM connection w WHERE w.workspace_id = ${workspaceId} AND w.user_id IS NULL AND w.integration = 'slack' AND w.account_key = split_part(${credentials}, ':', 1)))`.returns(
    'pg/bool@1',
  );
}

/** Whether a stored definition holds an app grant whose slug has a workspace connection. */
function slugGrant(fns: Functions, workspaceId: Column, definition: Column) {
  return fns.raw`(CASE WHEN jsonb_typeof(${definition}->'nodes') = 'array' THEN EXISTS (
      SELECT 1 FROM jsonb_array_elements(${definition}->'nodes') node
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(node->'tools') = 'array' THEN node->'tools' ELSE '[]'::jsonb END) tool
      JOIN connection w ON w.workspace_id = ${workspaceId} AND w.user_id IS NULL AND w.integration = tool->>'connectionId'
      WHERE tool->>'kind' = 'app'
    ) ELSE false END)`.returns('pg/bool@1');
}

/** A definition with each such grant naming the oldest workspace connection of its integration. */
function grantsMapped(fns: Functions, workspaceId: Column, definition: Column) {
  return fns.raw`(CASE WHEN jsonb_typeof(${definition}->'nodes') = 'array' THEN jsonb_set(${definition}, '{nodes}', (
      SELECT coalesce(jsonb_agg(
        CASE WHEN jsonb_typeof(node->'tools') = 'array' THEN jsonb_set(node, '{tools}', (
          SELECT coalesce(jsonb_agg(
            CASE WHEN tool->>'kind' = 'app' AND mapped.id IS NOT NULL
              THEN jsonb_set(tool, '{connectionId}', to_jsonb(mapped.id)) ELSE tool END
            ORDER BY tool_at), '[]'::jsonb)
          FROM jsonb_array_elements(node->'tools') WITH ORDINALITY AS tools(tool, tool_at)
          LEFT JOIN LATERAL (
            SELECT w.id FROM connection w
            WHERE w.workspace_id = ${workspaceId} AND w.user_id IS NULL AND w.integration = tool->>'connectionId'
            ORDER BY w.created_at, w.id LIMIT 1
          ) mapped ON true
        )) ELSE node END
        ORDER BY node_at), '[]'::jsonb)
      FROM jsonb_array_elements(${definition}->'nodes') WITH ORDINALITY AS nodes(node, node_at)
    )) ELSE ${definition} END)`.returns({ codecId: 'pg/jsonb@1', nullable: true });
}

MigrationCLI.run(import.meta.url, M);
