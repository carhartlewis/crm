#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/1f9f72581a5e4d7ecabf553aa5404396f3e25d4a9f9c2dd32fed288432a4c68d/contract';
import startContract from '../../snapshots/1f9f72581a5e4d7ecabf553aa5404396f3e25d4a9f9c2dd32fed288432a4c68d/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/510ee919f47a111c599b4ca97e447ac9b6aaeaebd117337b2fa96ad02cf27a80/contract';
import endContract from '../../snapshots/510ee919f47a111c599b4ca97e447ac9b6aaeaebd117337b2fa96ad02cf27a80/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'mailbox_cursor',
        columns: [
          col('history_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('mailbox_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('synced_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['mailbox_id', 'workspace_id'])],
      }),
      this.addColumn({
        schema: 'public',
        table: 'workspace_setting',
        column: col('mail_body_visibility', 'text', {
          notNull: true,
          default: lit('all'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.createIndex({
        schema: 'public',
        table: 'mailbox_cursor',
        index: 'mailbox_cursor_workspace_id_idx_90a9f461',
        columns: ['workspace_id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'mailbox_cursor',
        foreignKey: {
          name: 'mailbox_cursor_mailbox_id_fkey',
          columns: ['mailbox_id'],
          references: { schema: 'public', table: 'mailbox', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'mailbox_cursor',
        foreignKey: {
          name: 'mailbox_cursor_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
