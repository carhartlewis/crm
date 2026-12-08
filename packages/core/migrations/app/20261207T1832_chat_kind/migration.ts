#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/1f8510bf29e4b413f6440e2af501335f81531f5d15dbf65ba32796d02fb775c0/contract';
import endContract from '../../snapshots/1f8510bf29e4b413f6440e2af501335f81531f5d15dbf65ba32796d02fb775c0/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/9a6ec0f757473e0dfd7cb342f76798fec17663536f67908a52b37ec25ea84c8d/contract';
import startContract from '../../snapshots/9a6ec0f757473e0dfd7cb342f76798fec17663536f67908a52b37ec25ea84c8d/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'chat',
        column: col('kind', 'text', {
          notNull: true,
          default: lit('chat'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'chat',
        constraint: 'chat_kind_b299644b',
        expression: sql`kind IN ('chat', 'research', 'preview', 'browser', 'evidence')`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
