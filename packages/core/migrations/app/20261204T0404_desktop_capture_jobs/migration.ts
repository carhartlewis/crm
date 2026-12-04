#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/9bd73ff5b3a85906e0ee10b77b3c31b7206a9c75f3f3896563a7d6833321f820/contract';
import endContract from '../../snapshots/9bd73ff5b3a85906e0ee10b77b3c31b7206a9c75f3f3896563a7d6833321f820/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/e7b10b8274670933e989aa63e228727d61fa374829a5c99880f45fda364c67f4/contract';
import startContract from '../../snapshots/e7b10b8274670933e989aa63e228727d61fa374829a5c99880f45fda364c67f4/contract.json' with { type: 'json' };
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
        table: 'desktop_capture_job',
        columns: [
          col('account', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('capture_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('expect_text', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('failure', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('finished_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('full_page', 'bool', { notNull: true, codecRef: { codecId: 'pg/bool@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('node_key', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('owner_user_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('run_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('signin_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('pending'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('url', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'desktop_capture_job_status_e4858016',
            sql`status IN ('pending', 'done', 'failed')`,
          ),
        ],
      }),
      this.addColumn({
        schema: 'public',
        table: 'browser_signin',
        column: col('runner', 'text', {
          notNull: true,
          default: lit('sandbox'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'browser_signin',
        constraint: 'browser_signin_runner_6702b746',
        expression: sql`runner IN ('sandbox', 'desktop')`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'desktop_capture_job',
        constraint: 'desktop_capture_job_run_id_node_key_key',
        columns: ['run_id', 'node_key'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'desktop_capture_job',
        index: 'desktop_capture_job_pending_e80fd119',
        columns: ['workspace_id', 'owner_user_id'],
        extras: { where: sql`status = 'pending'` },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'desktop_capture_job',
        foreignKey: {
          name: 'desktop_capture_job_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'desktop_capture_job',
        foreignKey: {
          name: 'desktop_capture_job_signin_id_fkey',
          columns: ['signin_id'],
          references: { schema: 'public', table: 'browser_signin', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
