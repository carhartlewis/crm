#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/266eb8316bb8f726940f77e842f38feec7a2b7e3dccd2860adecf1dd7a8a073a/contract';
import endContract from '../../snapshots/266eb8316bb8f726940f77e842f38feec7a2b7e3dccd2860adecf1dd7a8a073a/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/510ee919f47a111c599b4ca97e447ac9b6aaeaebd117337b2fa96ad02cf27a80/contract';
import startContract from '../../snapshots/510ee919f47a111c599b4ca97e447ac9b6aaeaebd117337b2fa96ad02cf27a80/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'workspace_setting',
        column: col('company_field_rules', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
