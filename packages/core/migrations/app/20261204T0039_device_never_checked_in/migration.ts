#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/527b88357b1787d561cf8b34dd48036f17977b9ec23e0d5586edd45598c1e3ce/contract';
import startContract from '../../snapshots/527b88357b1787d561cf8b34dd48036f17977b9ec23e0d5586edd45598c1e3ce/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/af0a8cee8238cb0291ffd6505626e1dc6ede618c8dbcf775317ef3989783c86d/contract';
import endContract from '../../snapshots/af0a8cee8238cb0291ffd6505626e1dc6ede618c8dbcf775317ef3989783c86d/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createIndex({
        schema: 'public',
        table: 'device',
        index: 'device_never_checked_in_d09c08fe',
        columns: ['created_at'],
        extras: { where: sql`removed_at IS NULL AND last_check_in_at IS NULL` },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
