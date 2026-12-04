#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/527b88357b1787d561cf8b34dd48036f17977b9ec23e0d5586edd45598c1e3ce/contract';
import endContract from '../../snapshots/527b88357b1787d561cf8b34dd48036f17977b9ec23e0d5586edd45598c1e3ce/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/5e73a8e221fb13264b07ab9064e6b1def6acbde541aa7eec2b99fbbde766e672/contract';
import startContract from '../../snapshots/5e73a8e221fb13264b07ab9064e6b1def6acbde541aa7eec2b99fbbde766e672/contract.json' with { type: 'json' };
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

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'device',
        columns: [
          col('agent_version', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('check_details', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('checks', 'jsonb', {
            notNull: true,
            default: lit({}),
            codecRef: { codecId: 'pg/jsonb@1' },
          }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('device_key', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('hardware_model', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('hostname', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('last_check_in_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('last_run_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('os_version', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('person_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('platform', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('previous_token_expires_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('previous_token_hash', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('removed_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('removed_by_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('serial_number', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('unknown'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('token_hash', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('token_issued_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('updated_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'device_fields_f12fa575',
            sql`char_length(device_key) BETWEEN 1 AND 255 AND char_length(name) BETWEEN 1 AND 200 AND char_length(hostname) BETWEEN 1 AND 255 AND char_length(os_version) BETWEEN 1 AND 255 AND char_length(coalesce(hardware_model, '')) <= 200 AND char_length(coalesce(serial_number, '')) <= 200 AND char_length(coalesce(agent_version, '')) <= 100 AND char_length(coalesce(last_run_id, '')) <= 64`,
          ),
          checkExpression(
            'device_platform_3c4980c1',
            sql`platform IN ('macos', 'windows', 'linux')`,
          ),
          checkExpression(
            'device_removed_token_57f71bcf',
            sql`removed_at IS NULL OR token_hash IS NULL`,
          ),
          checkExpression('device_status_255c4df5', sql`status IN ('pass', 'fail', 'unknown')`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'trust_center',
        columns: [
          col('content', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('published_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('published_by_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('revision', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('stale_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updated_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('withdrawn_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['workspace_id']),
          checkExpression('trust_center_revision_43b898db', sql`revision >= 1`),
          checkExpression(
            'trust_center_status_1e065cc9',
            sql`status IN ('published', 'withdrawn')`,
          ),
          checkExpression(
            'trust_center_withdrawn_2d2bc553',
            sql`(status = 'withdrawn') = (withdrawn_at IS NOT NULL)`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'trust_claim',
        columns: [
          col('control_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('eligible', 'bool', { notNull: true, codecRef: { codecId: 'pg/bool@1' } }),
          col('framework_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('reason', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updated_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('trust_claim_eligible_be75defa', sql`eligible = (reason = 'passing')`),
          checkExpression(
            'trust_claim_reason_a044a726',
            sql`reason IN ('passing', 'failing', 'incomplete', 'not_applicable', 'framework_archived')`,
          ),
        ],
      }),
      this.addUnique({
        schema: 'public',
        table: 'device',
        constraint: 'device_token_hash_key',
        columns: ['token_hash'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'device',
        constraint: 'device_previous_token_hash_key',
        columns: ['previous_token_hash'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'device',
        constraint: 'device_person_id_device_key_key',
        columns: ['person_id', 'device_key'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'trust_claim',
        constraint: 'trust_claim_framework_id_control_id_key',
        columns: ['framework_id', 'control_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'device',
        index: 'device_last_check_in_89439191',
        columns: ['last_check_in_at'],
        extras: { where: sql`removed_at IS NULL AND last_check_in_at IS NOT NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'device',
        index: 'device_removed_by_id_idx_3d3b16e1',
        columns: ['removed_by_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'device',
        index: 'device_workspace_id_person_id_idx_c51511cf',
        columns: ['workspace_id', 'person_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'trust_center',
        index: 'trust_center_published_by_id_idx_80253c7f',
        columns: ['published_by_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'trust_claim',
        index: 'trust_claim_control_id_idx_dc07fbe9',
        columns: ['control_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'trust_claim',
        index: 'trust_claim_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'device',
        foreignKey: {
          name: 'device_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'device',
        foreignKey: {
          name: 'device_person_id_fkey',
          columns: ['person_id'],
          references: { schema: 'public', table: 'person', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'device',
        foreignKey: {
          name: 'device_removed_by_id_fkey',
          columns: ['removed_by_id'],
          references: { schema: 'public', table: 'user', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'trust_center',
        foreignKey: {
          name: 'trust_center_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'trust_center',
        foreignKey: {
          name: 'trust_center_published_by_id_fkey',
          columns: ['published_by_id'],
          references: { schema: 'public', table: 'user', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'trust_claim',
        foreignKey: {
          name: 'trust_claim_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'trust_claim',
        foreignKey: {
          name: 'trust_claim_framework_id_fkey',
          columns: ['framework_id'],
          references: { schema: 'public', table: 'framework', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'trust_claim',
        foreignKey: {
          name: 'trust_claim_control_id_fkey',
          columns: ['control_id'],
          references: { schema: 'public', table: 'control', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
