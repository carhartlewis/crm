#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/2cf4ef7c33d7f268eb0bb69d9343dc13c5472e68dea5bcc88994b0a36f2fe749/contract';
import startContract from '../../snapshots/2cf4ef7c33d7f268eb0bb69d9343dc13c5472e68dea5bcc88994b0a36f2fe749/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/e7b10b8274670933e989aa63e228727d61fa374829a5c99880f45fda364c67f4/contract';
import endContract from '../../snapshots/e7b10b8274670933e989aa63e228727d61fa374829a5c99880f45fda364c67f4/contract.json' with { type: 'json' };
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
        table: 'browser_signin',
        columns: [
          col('account', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('label', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('last_used_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('lost_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('owner_user_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('sealed', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('signin_url', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sites', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('active'),
            codecRef: { codecId: 'pg/text@1' },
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
          checkExpression('browser_signin_label_length_146fc41a', sql`char_length(label) <= 120`),
          checkExpression(
            'browser_signin_status_ecff2fba',
            sql`status IN ('active', 'needs_login', 'paused')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'evidence_capture',
        columns: [
          col('actor_user_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('captured_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('evidence_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('file_key', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('manifest', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('manifest_sha256', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('origin_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('origin_kind', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('received_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('sha256', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('stamped_key', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('stamped_sha256', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('timestamp_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('timestamp_key', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('title', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('tsa_url', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('url', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'evidence_capture_origin_kind_3b776194',
            sql`origin_kind IN ('chat', 'workflow')`,
          ),
        ],
      }),
      this.addColumn({
        schema: 'public',
        table: 'evidence_proof',
        column: col('capture_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.createIndex({
        schema: 'public',
        table: 'browser_signin',
        index: 'browser_signin_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'evidence_capture',
        index: 'evidence_capture_workspace_id_created_at_idx_3f0db799',
        columns: ['workspace_id', 'created_at'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'browser_signin',
        foreignKey: {
          name: 'browser_signin_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'browser_signin',
        foreignKey: {
          name: 'browser_signin_owner_user_id_fkey',
          columns: ['owner_user_id'],
          references: { schema: 'public', table: 'user', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'evidence_capture',
        foreignKey: {
          name: 'evidence_capture_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'evidence_capture',
        foreignKey: {
          name: 'evidence_capture_actor_user_id_fkey',
          columns: ['actor_user_id'],
          references: { schema: 'public', table: 'user', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'evidence_proof',
        foreignKey: {
          name: 'evidence_proof_capture_id_fkey',
          columns: ['capture_id'],
          references: { schema: 'public', table: 'evidence_capture', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
