#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/b333b9e42d1ae90d8659e84c34693da917c0df7554092a04607485f162231d41/contract';
import endContract from '../../snapshots/b333b9e42d1ae90d8659e84c34693da917c0df7554092a04607485f162231d41/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b69c371ce7ae40c399e9d1de3d036c035d6642bf2c21c71108c93c2c14771cad/contract';
import startContract from '../../snapshots/b69c371ce7ae40c399e9d1de3d036c035d6642bf2c21c71108c93c2c14771cad/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'workflow',
        column: col('draft_differs', 'bool', {
          notNull: true,
          default: lit(true),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'workflow',
        column: col('draft_graph', 'jsonb', {
          notNull: true,
          default: lit({ edges: [], manual: null, nodes: [], triggers: [] }),
          codecRef: { codecId: 'pg/jsonb@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'workflow',
        column: col('draft_problems', 'jsonb', {
          notNull: true,
          default: lit([]),
          codecRef: { codecId: 'pg/jsonb@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'workflow',
        column: col('draft_revision', 'int4', {
          notNull: true,
          default: lit(0),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
