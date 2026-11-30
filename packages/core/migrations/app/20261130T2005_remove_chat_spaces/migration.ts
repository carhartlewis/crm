#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/2797a6af0d8012ffe453d68ae2b35f609455af37189a8faea3b4028edb91c275/contract';
import endContract from '../../snapshots/2797a6af0d8012ffe453d68ae2b35f609455af37189a8faea3b4028edb91c275/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/8db1d3e6c0fde73853e5bee233a401634b60f19fd16192c5413ea4be1c6569e2/contract';
import startContract from '../../snapshots/8db1d3e6c0fde73853e5bee233a401634b60f19fd16192c5413ea4be1c6569e2/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropConstraint({
        schema: 'public',
        table: 'chat',
        constraint: 'chat_space_id_fkey',
        kind: 'foreignKey',
      }),
      this.dropIndex({ schema: 'public', table: 'chat', index: 'chat_space_id_idx_5ce13788' }),
      this.dropColumn({ schema: 'public', table: 'chat', column: 'space_id' }),
      this.dropTable({ schema: 'public', table: 'chat_space_member' }),
      this.dropTable({ schema: 'public', table: 'chat_space' }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
