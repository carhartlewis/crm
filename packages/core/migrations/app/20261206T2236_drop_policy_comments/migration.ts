#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/9a6ec0f757473e0dfd7cb342f76798fec17663536f67908a52b37ec25ea84c8d/contract';
import endContract from '../../snapshots/9a6ec0f757473e0dfd7cb342f76798fec17663536f67908a52b37ec25ea84c8d/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/fcdb9d82187b8d3087cbc29d0a71bef689d191bf53a5d8876dfe4a02e32d69bc/contract';
import startContract from '../../snapshots/fcdb9d82187b8d3087cbc29d0a71bef689d191bf53a5d8876dfe4a02e32d69bc/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [this.dropTable({ schema: 'public', table: 'policy_comment' })];
  }
}

MigrationCLI.run(import.meta.url, M);
