#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/2cf4ef7c33d7f268eb0bb69d9343dc13c5472e68dea5bcc88994b0a36f2fe749/contract';
import endContract from '../../snapshots/2cf4ef7c33d7f268eb0bb69d9343dc13c5472e68dea5bcc88994b0a36f2fe749/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/7ec1b98e0a87c9985e44561c8bcd0d4af47bbcf3e10f89372e8caeea3d9b559e/contract';
import startContract from '../../snapshots/7ec1b98e0a87c9985e44561c8bcd0d4af47bbcf3e10f89372e8caeea3d9b559e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'policy_working_copy',
        columns: [
          col('base', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('body', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('policy_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('revision', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [primaryKey(['policy_id', 'base'])],
      }),
      this.createIndex({
        schema: 'public',
        table: 'policy_working_copy',
        index: 'policy_working_copy_policy_id_idx_7bceb98c',
        columns: ['policy_id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'policy_working_copy',
        foreignKey: {
          name: 'policy_working_copy_policy_id_fkey',
          columns: ['policy_id'],
          references: { schema: 'public', table: 'policy', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
