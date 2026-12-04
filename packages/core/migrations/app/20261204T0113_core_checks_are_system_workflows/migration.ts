#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/0f4473a53d331db9e57c8c152226f11b53ac355f78f17a934635990025069407/contract';
import endContract from '../../snapshots/0f4473a53d331db9e57c8c152226f11b53ac355f78f17a934635990025069407/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/af0a8cee8238cb0291ffd6505626e1dc6ede618c8dbcf775317ef3989783c86d/contract';
import startContract from '../../snapshots/af0a8cee8238cb0291ffd6505626e1dc6ede618c8dbcf775317ef3989783c86d/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropIndex({
        schema: 'public',
        table: 'workflow_run',
        index: 'workflow_run_live_f689b38e',
      }),
      this.addColumn({
        schema: 'public',
        table: 'hub_delivery',
        column: col('run_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'workflow_run',
        column: col('driver', 'text', {
          notNull: true,
          default: lit('engine'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.createIndex({
        schema: 'public',
        table: 'hub_delivery',
        index: 'hub_delivery_paused_7ea65afb',
        columns: ['workspace_id', 'listener'],
        extras: { where: sql`status = 'paused'` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_run',
        index: 'workflow_run_live_31c8ba51',
        columns: ['created_at'],
        extras: { where: sql`status IN ('queued', 'running', 'waiting') AND driver = 'engine'` },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
