#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/58615015a98ba2dff7fa67630c2be4dc05d6a23f536852b755e93e8708c7f734/contract';
import startContract from '../../snapshots/58615015a98ba2dff7fa67630c2be4dc05d6a23f536852b755e93e8708c7f734/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/626e7f3db7aaf9e37a0367aebab2f75f7dd8cd2693b19ea9036202c0d4141832/contract';
import endContract from '../../snapshots/626e7f3db7aaf9e37a0367aebab2f75f7dd8cd2693b19ea9036202c0d4141832/contract.json' with { type: 'json' };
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
        table: 'memory_source',
        columns: [
          col('company_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('contact_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('deal_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('kind', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('summary', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('synced_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('title', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updated_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.addColumn({
        schema: 'public',
        table: 'memory_fact',
        column: col('contact_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'memory_fact',
        column: col('deal_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'memory_fact',
        column: col('is_forgotten', 'bool', {
          notNull: true,
          default: lit(false),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'memory_fact',
        column: col('is_latest', 'bool', {
          notNull: true,
          default: lit(true),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'memory_fact',
        column: col('source_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'memory_fact',
        column: col('updated_at', 'timestamptz(3)', {
          notNull: true,
          default: fn(sql`now()`),
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'memory_fact',
        column: col('version', 'int4', {
          notNull: true,
          default: lit(1),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.createIndex({
        schema: 'public',
        table: 'memory_fact',
        index: 'memory_fact_contact_id_idx_f6f6ad79',
        columns: ['contact_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'memory_fact',
        index: 'memory_fact_deal_id_idx_ca15613b',
        columns: ['deal_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'memory_fact',
        index: 'memory_fact_source_id_idx_b2d19e21',
        columns: ['source_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'memory_source',
        index: 'memory_source_company_id_idx_1303a718',
        columns: ['company_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'memory_source',
        index: 'memory_source_contact_id_idx_f6f6ad79',
        columns: ['contact_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'memory_source',
        index: 'memory_source_deal_id_idx_ca15613b',
        columns: ['deal_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'memory_source',
        index: 'memory_source_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'memory_fact',
        foreignKey: {
          name: 'memory_fact_contact_id_fkey',
          columns: ['contact_id'],
          references: { schema: 'public', table: 'contact', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'memory_fact',
        foreignKey: {
          name: 'memory_fact_deal_id_fkey',
          columns: ['deal_id'],
          references: { schema: 'public', table: 'deal', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'memory_source',
        foreignKey: {
          name: 'memory_source_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'memory_source',
        foreignKey: {
          name: 'memory_source_company_id_fkey',
          columns: ['company_id'],
          references: { schema: 'public', table: 'company', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'memory_source',
        foreignKey: {
          name: 'memory_source_contact_id_fkey',
          columns: ['contact_id'],
          references: { schema: 'public', table: 'contact', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'memory_source',
        foreignKey: {
          name: 'memory_source_deal_id_fkey',
          columns: ['deal_id'],
          references: { schema: 'public', table: 'deal', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'memory_fact',
        foreignKey: {
          name: 'memory_fact_source_id_fkey',
          columns: ['source_id'],
          references: { schema: 'public', table: 'memory_source', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
