#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/8db1d3e6c0fde73853e5bee233a401634b60f19fd16192c5413ea4be1c6569e2/contract';
import endContract from '../../snapshots/8db1d3e6c0fde73853e5bee233a401634b60f19fd16192c5413ea4be1c6569e2/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/c2aee4d90f44193412b7db0415daa7d13e8a93db7b7861ca70200df3631ea4bb/contract';
import startContract from '../../snapshots/c2aee4d90f44193412b7db0415daa7d13e8a93db7b7861ca70200df3631ea4bb/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createIndex({
        schema: 'public',
        table: 'company',
        index: 'company_live_name_8a9c632f',
        expression: sql`workspace_id, lower(name)`,
        extras: { where: sql`archived_at IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'contact',
        index: 'contact_live_name_48b87425',
        expression: sql`workspace_id, lower(first_name), lower(coalesce(last_name, ''))`,
        extras: { where: sql`archived_at IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'contact',
        index: 'contact_workspace_id_linkedin_url_idx_b1760809',
        columns: ['workspace_id', 'linkedin_url'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'deal',
        index: 'deal_live_close_345dd7cf',
        expression: sql`workspace_id, expected_close_date, lower(name)`,
        extras: { where: sql`archived_at IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_run',
        index: 'workflow_run_finished_668bd6c4',
        columns: ['finished_at'],
        extras: { where: sql`status IN ('succeeded', 'failed', 'canceled')` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_version',
        index: 'workflow_version_preview_cea5933c',
        columns: ['created_at'],
        extras: { where: sql`source = 'preview'` },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
