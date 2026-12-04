#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/5e73a8e221fb13264b07ab9064e6b1def6acbde541aa7eec2b99fbbde766e672/contract';
import endContract from '../../snapshots/5e73a8e221fb13264b07ab9064e6b1def6acbde541aa7eec2b99fbbde766e672/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/75149428ee3d4d21e3bc4b65771d6bb3eeb6ee910351eb7fac98b60e165a8c2e/contract';
import startContract from '../../snapshots/75149428ee3d4d21e3bc4b65771d6bb3eeb6ee910351eb7fac98b60e165a8c2e/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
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
        table: 'policy_drift',
        columns: [
          col('detected_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('detections', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('fact', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('observed_hash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('policy_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('resolved_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['policy_id', 'fact']),
          checkExpression('policy_drift_detections_89b995ca', sql`detections >= 1`),
          checkExpression('policy_drift_status_46ac8813', sql`status IN ('open', 'resolved')`),
        ],
      }),
      this.createIndex({
        schema: 'public',
        table: 'policy_drift',
        index: 'policy_drift_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'policy_drift',
        foreignKey: {
          name: 'policy_drift_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'policy_drift',
        foreignKey: {
          name: 'policy_drift_policy_id_fkey',
          columns: ['policy_id'],
          references: { schema: 'public', table: 'policy', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
