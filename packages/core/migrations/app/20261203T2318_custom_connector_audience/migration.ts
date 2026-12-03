#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/0dd6807dd2d6073631e8f5e70df150feb4a0d8f0767a60479b29dadc73c35ac0/contract';
import endContract from '../../snapshots/0dd6807dd2d6073631e8f5e70df150feb4a0d8f0767a60479b29dadc73c35ac0/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/4fcdc866ca8e7e7425b2da6a1f160bff57118788dff81e340834ea37a5c5f09d/contract';
import startContract from '../../snapshots/4fcdc866ca8e7e7425b2da6a1f160bff57118788dff81e340834ea37a5c5f09d/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'custom_connector',
        column: col('audience', 'text', {
          notNull: true,
          default: lit('personal'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
