#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/266eb8316bb8f726940f77e842f38feec7a2b7e3dccd2860adecf1dd7a8a073a/contract';
import startContract from '../../snapshots/266eb8316bb8f726940f77e842f38feec7a2b7e3dccd2860adecf1dd7a8a073a/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/c2aee4d90f44193412b7db0415daa7d13e8a93db7b7861ca70200df3631ea4bb/contract';
import endContract from '../../snapshots/c2aee4d90f44193412b7db0415daa7d13e8a93db7b7861ca70200df3631ea4bb/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createIndex({
        schema: 'public',
        table: 'chat',
        index: 'chat_workspace_id_created_by_id_idx_7e9a9a65',
        columns: ['workspace_id', 'created_by_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'company',
        index: 'company_live_created_42f5d301',
        columns: ['workspace_id', 'created_at', 'id'],
        extras: { where: sql`archived_at IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'company',
        index: 'company_open_research_6530cf20',
        columns: ['created_at', 'id'],
        extras: { where: sql`archived_at IS NULL AND enrichment_status IN ('pending', 'running')` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'company',
        index: 'company_workspace_id_domain_idx_6f248fd0',
        columns: ['workspace_id', 'domain'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'connection',
        index: 'connection_slack_team_90f13324',
        expression: sql`split_part(credentials, ':', 1)`,
        extras: { where: sql`integration = '@native/slack'` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'contact',
        index: 'contact_live_created_42f5d301',
        columns: ['workspace_id', 'created_at', 'id'],
        extras: { where: sql`archived_at IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'contact',
        index: 'contact_open_research_6530cf20',
        columns: ['created_at', 'id'],
        extras: { where: sql`archived_at IS NULL AND enrichment_status IN ('pending', 'running')` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'contact',
        index: 'contact_workspace_id_email_idx_416255a8',
        columns: ['workspace_id', 'email'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_message',
        index: 'email_message_workspace_id_sent_at_id_idx_4ad89cc1',
        columns: ['workspace_id', 'sent_at', 'id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'memory_fact',
        index: 'memory_fact_workspace_own_b8d83eb8',
        columns: ['workspace_id'],
        extras: { where: sql`company_id IS NULL AND contact_id IS NULL AND deal_id IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'memory_source',
        index: 'memory_source_processing_f8053239',
        columns: ['workspace_id'],
        extras: { where: sql`status = 'processing'` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'memory_source',
        index: 'memory_source_workspace_own_b8d83eb8',
        columns: ['workspace_id'],
        extras: { where: sql`company_id IS NULL AND contact_id IS NULL AND deal_id IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_event',
        index: 'workflow_event_pending_subject_c3f55f79',
        columns: ['workspace_id', 'type', 'subject_id'],
        extras: { where: sql`processed_at IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_event',
        index: 'workflow_event_processed_a0f96102',
        columns: ['occurred_at'],
        extras: { where: sql`processed_at IS NOT NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_run',
        index: 'workflow_run_preview_1f58323e',
        columns: ['workflow_id', 'created_at', 'id'],
        extras: { where: sql`trigger_type = 'preview'` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_step_item',
        index: 'workflow_step_item_stalled_f4cfebb0',
        columns: ['started_at'],
        extras: { where: sql`status = 'running' AND eve_session_id IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'workflow_step_run',
        index: 'workflow_step_run_stalled_f4cfebb0',
        columns: ['started_at'],
        extras: { where: sql`status = 'running' AND eve_session_id IS NULL` },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
