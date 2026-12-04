#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/9bd73ff5b3a85906e0ee10b77b3c31b7206a9c75f3f3896563a7d6833321f820/contract';
import startContract from '../../snapshots/9bd73ff5b3a85906e0ee10b77b3c31b7206a9c75f3f3896563a7d6833321f820/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/fcdb9d82187b8d3087cbc29d0a71bef689d191bf53a5d8876dfe4a02e32d69bc/contract';
import endContract from '../../snapshots/fcdb9d82187b8d3087cbc29d0a71bef689d191bf53a5d8876dfe4a02e32d69bc/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'task',
        column: col('items', 'jsonb', {
          notNull: true,
          default: lit([]),
          codecRef: { codecId: 'pg/jsonb@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'task',
        column: col('words_basis', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
