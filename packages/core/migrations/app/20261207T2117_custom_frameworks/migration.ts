#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/7d573b2d2e4905ffaafd6d3294bc79429f8bb23fb7ddc2d2bfb766594d4b5f2d/contract';
import endContract from '../../snapshots/7d573b2d2e4905ffaafd6d3294bc79429f8bb23fb7ddc2d2bfb766594d4b5f2d/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/ae673be7c4989e32cb0afa4e660705151bbb55a6ef75a9d5d2bb7c48554e0587/contract';
import startContract from '../../snapshots/ae673be7c4989e32cb0afa4e660705151bbb55a6ef75a9d5d2bb7c48554e0587/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'control',
        column: col('edited_at', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'control',
        column: col('source', 'text', {
          notNull: true,
          default: lit('catalog'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'evidence',
        column: col('edited_at', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'evidence',
        column: col('source', 'text', {
          notNull: true,
          default: lit('catalog'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'framework',
        column: col('description', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'framework',
        column: col('source', 'text', {
          notNull: true,
          default: lit('catalog'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'requirement',
        column: col('edited_at', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'requirement',
        column: col('removed_at', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'requirement',
        column: col('source', 'text', {
          notNull: true,
          default: lit('catalog'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'requirement_control',
        column: col('edited_at', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'requirement_control',
        column: col('removed_at', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'requirement_control',
        column: col('source', 'text', {
          notNull: true,
          default: lit('catalog'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'task',
        column: col('framework_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'task',
        column: col('requirement_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.dropNotNull({ schema: 'public', table: 'control', column: 'release_id' }),
      this.dropNotNull({ schema: 'public', table: 'framework', column: 'release_id' }),
      this.dropNotNull({ schema: 'public', table: 'requirement', column: 'catalog_id' }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'control',
        constraint: 'control_source_release_f0dff45c',
        expression: sql`(source = 'catalog') = (release_id IS NOT NULL)`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'control',
        constraint: 'control_weight_175f364e',
        expression: sql`weight BETWEEN 1 AND 10`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'framework',
        constraint: 'framework_source_release_f0dff45c',
        expression: sql`(source = 'catalog') = (release_id IS NOT NULL)`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'requirement',
        constraint: 'requirement_source_catalog_3278033b',
        expression: sql`(source = 'catalog') = (catalog_id IS NOT NULL)`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'requirement_control',
        constraint: 'requirement_control_strength_0989eb94',
        expression: sql`strength BETWEEN 1 AND 10`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'task',
        index: 'task_framework_id_idx_4eaa2fa7',
        columns: ['framework_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'task',
        index: 'task_requirement_id_idx_f9044c84',
        columns: ['requirement_id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'task',
        foreignKey: {
          name: 'task_framework_id_fkey',
          columns: ['framework_id'],
          references: { schema: 'public', table: 'framework', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'task',
        foreignKey: {
          name: 'task_requirement_id_fkey',
          columns: ['requirement_id'],
          references: { schema: 'public', table: 'requirement', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
