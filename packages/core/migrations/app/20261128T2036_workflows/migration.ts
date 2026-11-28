#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/626e7f3db7aaf9e37a0367aebab2f75f7dd8cd2693b19ea9036202c0d4141832/contract';
import startContract from '../../snapshots/626e7f3db7aaf9e37a0367aebab2f75f7dd8cd2693b19ea9036202c0d4141832/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/b69c371ce7ae40c399e9d1de3d036c035d6642bf2c21c71108c93c2c14771cad/contract';
import endContract from '../../snapshots/b69c371ce7ae40c399e9d1de3d036c035d6642bf2c21c71108c93c2c14771cad/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  fn,
  lit,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'workflow',
        columns: [
          col('active_version_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('concurrency', 'int4', {
            notNull: true,
            default: lit(5),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('consecutive_failures', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('created_by', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('customized_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('description', 'text', {
            notNull: true,
            default: lit(''),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('draft_definition', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('owner_kind', 'text', {
            notNull: true,
            default: lit('workspace'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('preset_key', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('preset_version', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('draft'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('suspended_reason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('updated_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'workflow_chat',
        columns: [
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('session_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('user_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workflow_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'workflow_draft_checkpoint',
        columns: [
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('created_by', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('definition', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('label', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workflow_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'workflow_event',
        columns: [
          col('actor_user_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('occurred_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('processed_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('subject_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('type', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'workflow_run',
        columns: [
          col('acts_as', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('dedupe_key', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('event_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('finished_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('input', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('request_key', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('scheduled_slot', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('skipped_reason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('started_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('started_by', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('queued'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('subject_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('subject_kind', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('trigger_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('trigger_type', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('version_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workflow_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'workflow_step_item',
        columns: [
          col('attempt', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('eve_session_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('finished_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('index', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('items', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('lease_until', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('node_key', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('output', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('run_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('started_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('pending'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'workflow_step_run',
        columns: [
          col('attempt', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('eve_session_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('finished_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('lease_until', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('log', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('node_key', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('node_name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('output', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('resume_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('resume_state', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('run_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('started_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('pending'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('would_do', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'workflow_trigger',
        columns: [
          col('config', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('enabled', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('next_run_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('type', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updated_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('workflow_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'workflow_version',
        columns: [
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('definition', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('note', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('published_by', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('revision', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('source', 'text', {
            notNull: true,
            default: lit('member'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('workflow_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.addUnique({
        schema: 'public',
        table: 'workflow',
        constraint: 'workflow_workspace_id_preset_key_key',
        columns: ['workspace_id', 'preset_key'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'workflow_chat',
        constraint: 'workflow_chat_workflow_id_user_id_key',
        columns: ['workflow_id', 'user_id'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'workflow_run',
        constraint: 'workflow_run_event_id_trigger_id_key',
        columns: ['event_id', 'trigger_id'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'workflow_run',
        constraint: 'workflow_run_trigger_id_scheduled_slot_key',
        columns: ['trigger_id', 'scheduled_slot'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'workflow_run',
        constraint: 'workflow_run_workflow_id_request_key_key',
        columns: ['workflow_id', 'request_key'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'workflow_step_item',
        constraint: 'workflow_step_item_run_id_node_key_index_key',
        columns: ['run_id', 'node_key', 'index'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'workflow_step_run',
        constraint: 'workflow_step_run_run_id_node_key_key',
        columns: ['run_id', 'node_key'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'workflow_version',
        constraint: 'workflow_version_workflow_id_revision_key',
        columns: ['workflow_id', 'revision'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow',
        index: 'workflow_active_version_id_idx_cef55526',
        columns: ['active_version_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_chat',
        index: 'workflow_chat_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_draft_checkpoint',
        index: 'workflow_draft_checkpoint_workflow_id_created_at_idx_0c6207bd',
        columns: ['workflow_id', 'created_at'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_draft_checkpoint',
        index: 'workflow_draft_checkpoint_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_event',
        index: 'workflow_event_unprocessed_553438b9',
        columns: ['occurred_at'],
        extras: { where: sql`processed_at IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_event',
        index: 'workflow_event_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_run',
        index: 'workflow_run_live_dedupe_5d7800de',
        columns: ['workflow_id', 'dedupe_key'],
        extras: { where: sql`status IN ('queued', 'running', 'waiting')`, unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_run',
        index: 'workflow_run_live_f689b38e',
        columns: ['created_at'],
        extras: { where: sql`status IN ('queued', 'running', 'waiting')` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_run',
        index: 'workflow_run_version_id_idx_2a6112e4',
        columns: ['version_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_run',
        index: 'workflow_run_workflow_id_created_at_idx_0c6207bd',
        columns: ['workflow_id', 'created_at'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_run',
        index: 'workflow_run_workspace_id_subject_kind_subject_id_idx_51292ffc',
        columns: ['workspace_id', 'subject_kind', 'subject_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_step_item',
        index: 'workflow_step_item_lease_25c131a0',
        columns: ['lease_until'],
        extras: { where: sql`lease_until IS NOT NULL AND status IN ('running', 'waiting')` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_step_item',
        index: 'workflow_step_item_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_step_run',
        index: 'workflow_step_run_lease_25c131a0',
        columns: ['lease_until'],
        extras: { where: sql`lease_until IS NOT NULL AND status IN ('running', 'waiting')` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_step_run',
        index: 'workflow_step_run_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_trigger',
        index: 'workflow_trigger_due_e4990798',
        columns: ['next_run_at'],
        extras: { where: sql`enabled AND type = 'schedule'` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_trigger',
        index: 'workflow_trigger_workflow_id_idx_b4eb7c18',
        columns: ['workflow_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_trigger',
        index: 'workflow_trigger_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_version',
        index: 'workflow_version_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow',
        foreignKey: {
          name: 'workflow_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow',
        foreignKey: {
          name: 'workflow_active_version_id_fkey',
          columns: ['active_version_id'],
          references: { schema: 'public', table: 'workflow_version', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_chat',
        foreignKey: {
          name: 'workflow_chat_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_chat',
        foreignKey: {
          name: 'workflow_chat_workflow_id_fkey',
          columns: ['workflow_id'],
          references: { schema: 'public', table: 'workflow', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_draft_checkpoint',
        foreignKey: {
          name: 'workflow_draft_checkpoint_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_draft_checkpoint',
        foreignKey: {
          name: 'workflow_draft_checkpoint_workflow_id_fkey',
          columns: ['workflow_id'],
          references: { schema: 'public', table: 'workflow', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_event',
        foreignKey: {
          name: 'workflow_event_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_run',
        foreignKey: {
          name: 'workflow_run_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_run',
        foreignKey: {
          name: 'workflow_run_workflow_id_fkey',
          columns: ['workflow_id'],
          references: { schema: 'public', table: 'workflow', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_run',
        foreignKey: {
          name: 'workflow_run_version_id_fkey',
          columns: ['version_id'],
          references: { schema: 'public', table: 'workflow_version', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_step_item',
        foreignKey: {
          name: 'workflow_step_item_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_step_item',
        foreignKey: {
          name: 'workflow_step_item_run_id_fkey',
          columns: ['run_id'],
          references: { schema: 'public', table: 'workflow_run', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_step_run',
        foreignKey: {
          name: 'workflow_step_run_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_step_run',
        foreignKey: {
          name: 'workflow_step_run_run_id_fkey',
          columns: ['run_id'],
          references: { schema: 'public', table: 'workflow_run', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_trigger',
        foreignKey: {
          name: 'workflow_trigger_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_trigger',
        foreignKey: {
          name: 'workflow_trigger_workflow_id_fkey',
          columns: ['workflow_id'],
          references: { schema: 'public', table: 'workflow', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_version',
        foreignKey: {
          name: 'workflow_version_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'workflow_version',
        foreignKey: {
          name: 'workflow_version_workflow_id_fkey',
          columns: ['workflow_id'],
          references: { schema: 'public', table: 'workflow', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
