#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/1f8510bf29e4b413f6440e2af501335f81531f5d15dbf65ba32796d02fb775c0/contract';
import startContract from '../../snapshots/1f8510bf29e4b413f6440e2af501335f81531f5d15dbf65ba32796d02fb775c0/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/ae673be7c4989e32cb0afa4e660705151bbb55a6ef75a9d5d2bb7c48554e0587/contract';
import endContract from '../../snapshots/ae673be7c4989e32cb0afa4e660705151bbb55a6ef75a9d5d2bb7c48554e0587/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'chat',
        column: col('shared_at', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
