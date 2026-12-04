#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/377f546c3dbc7237c9e46c48ab7d51aa9ae718c6a7d5bb8d1070703a0c41ae5c/contract';
import startContract from '../../snapshots/377f546c3dbc7237c9e46c48ab7d51aa9ae718c6a7d5bb8d1070703a0c41ae5c/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/7ec1b98e0a87c9985e44561c8bcd0d4af47bbcf3e10f89372e8caeea3d9b559e/contract';
import endContract from '../../snapshots/7ec1b98e0a87c9985e44561c8bcd0d4af47bbcf3e10f89372e8caeea3d9b559e/contract.json' with { type: 'json' };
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
        table: 'policy_comment',
        columns: [
          col('author_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('body', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('parent_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('policy_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('quote', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('resolved', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.addColumn({
        schema: 'public',
        table: 'policy',
        column: col('audience', 'text', {
          notNull: true,
          default: lit('everyone'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'policy',
        column: col('classification', 'text', {
          notNull: true,
          default: lit('internal'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.createIndex({
        schema: 'public',
        table: 'policy_comment',
        index: 'policy_comment_policy_id_idx_7bceb98c',
        columns: ['policy_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'policy_comment',
        index: 'policy_comment_workspace_id_policy_id_idx_3eae0918',
        columns: ['workspace_id', 'policy_id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'policy_comment',
        foreignKey: {
          name: 'policy_comment_policy_id_fkey',
          columns: ['policy_id'],
          references: { schema: 'public', table: 'policy', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
