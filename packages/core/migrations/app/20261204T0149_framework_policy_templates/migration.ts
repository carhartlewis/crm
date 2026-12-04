#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/0f4473a53d331db9e57c8c152226f11b53ac355f78f17a934635990025069407/contract';
import startContract from '../../snapshots/0f4473a53d331db9e57c8c152226f11b53ac355f78f17a934635990025069407/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/377f546c3dbc7237c9e46c48ab7d51aa9ae718c6a7d5bb8d1070703a0c41ae5c/contract';
import endContract from '../../snapshots/377f546c3dbc7237c9e46c48ab7d51aa9ae718c6a7d5bb8d1070703a0c41ae5c/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'policy',
        column: col('template_key', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addUnique({
        schema: 'public',
        table: 'policy',
        constraint: 'policy_workspace_id_template_key_key',
        columns: ['workspace_id', 'template_key'],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
