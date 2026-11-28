#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/1f9f72581a5e4d7ecabf553aa5404396f3e25d4a9f9c2dd32fed288432a4c68d/contract';
import endContract from '../../snapshots/1f9f72581a5e4d7ecabf553aa5404396f3e25d4a9f9c2dd32fed288432a4c68d/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b333b9e42d1ae90d8659e84c34693da917c0df7554092a04607485f162231d41/contract';
import startContract from '../../snapshots/b333b9e42d1ae90d8659e84c34693da917c0df7554092a04607485f162231d41/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'email_message',
        columns: [
          col('activity_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('body_key', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('cc_addresses', 'text[]', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('direction', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('from_address', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('has_attachments', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('message_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('owner_user_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('sent_at', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('snippet', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('subject', 'text', {
            notNull: true,
            default: lit(''),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('to_addresses', 'text[]', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('updated_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'email_message_cc_addresses_elem_not_null_6a0e6bc2',
            sql`array_position("cc_addresses", NULL) IS NULL`,
          ),
          checkExpression(
            'email_message_to_addresses_elem_not_null_6d4d6241',
            sql`array_position("to_addresses", NULL) IS NULL`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'email_never_log',
        columns: [
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('created_by_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('pattern', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('user_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'mailbox',
        columns: [
          col('account_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('address', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('google_sub', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('granted_scopes', 'text[]', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('history_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('last_error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('last_synced_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('active'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updated_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('user_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'mailbox_granted_scopes_elem_not_null_5f628666',
            sql`array_position("granted_scopes", NULL) IS NULL`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'mailbox_message',
        columns: [
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('email_message_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('gmail_message_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('gmail_thread_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('mailbox_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['mailbox_id', 'gmail_message_id', 'workspace_id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'outbound_email',
        columns: [
          col('cc_addresses', 'text[]', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('created_by_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('email_message_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('gmail_message_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('gmail_thread_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('html', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('in_reply_to_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('mailbox_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('record_id', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('record_kind', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('sent_at', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('draft'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('subject', 'text', {
            notNull: true,
            default: lit(''),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('text', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('to_addresses', 'text[]', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('updated_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('workspace_id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'outbound_email_cc_addresses_elem_not_null_6a0e6bc2',
            sql`array_position("cc_addresses", NULL) IS NULL`,
          ),
          checkExpression(
            'outbound_email_to_addresses_elem_not_null_6d4d6241',
            sql`array_position("to_addresses", NULL) IS NULL`,
          ),
        ],
      }),
      this.addUnique({
        schema: 'public',
        table: 'email_message',
        constraint: 'email_message_workspace_id_message_id_key',
        columns: ['workspace_id', 'message_id'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'email_message',
        constraint: 'email_message_id_workspace_id_key',
        columns: ['id', 'workspace_id'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'email_never_log',
        constraint: 'email_never_log_workspace_id_user_id_pattern_key',
        columns: ['workspace_id', 'user_id', 'pattern'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'mailbox',
        constraint: 'mailbox_account_id_key',
        columns: ['account_id'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'mailbox',
        constraint: 'mailbox_google_sub_key',
        columns: ['google_sub'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'mailbox_message',
        constraint: 'mailbox_message_email_message_id_workspace_id_mailbox_id_key',
        columns: ['email_message_id', 'workspace_id', 'mailbox_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_message',
        index: 'email_message_activity_id_idx_c0c84520',
        columns: ['activity_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_message',
        index: 'email_message_owner_user_id_idx_89229f56',
        columns: ['owner_user_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_never_log',
        index: 'email_never_log_user_id_idx_6c952402',
        columns: ['user_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_never_log',
        index: 'email_never_log_workspace_pattern_732c0170',
        columns: ['workspace_id', 'pattern'],
        extras: { where: sql`user_id IS NULL`, unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'mailbox',
        index: 'mailbox_user_id_idx_6c952402',
        columns: ['user_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'mailbox_message',
        index: 'mailbox_message_thread_0be45210',
        columns: ['workspace_id', 'mailbox_id', 'gmail_thread_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'outbound_email',
        index: 'outbound_email_created_by_id_idx_2b1d9a03',
        columns: ['created_by_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'outbound_email',
        index: 'outbound_email_email_message_id_idx_45a50b93',
        columns: ['email_message_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'outbound_email',
        index: 'outbound_email_in_reply_to_id_idx_1a5194e2',
        columns: ['in_reply_to_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'outbound_email',
        index: 'outbound_email_mailbox_id_idx_6e8e30b0',
        columns: ['mailbox_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'outbound_email',
        index: 'outbound_email_workspace_id_record_kind_record_id_idx_f8d92cff',
        columns: ['workspace_id', 'record_kind', 'record_id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_message',
        foreignKey: {
          name: 'email_message_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_message',
        foreignKey: {
          name: 'email_message_owner_user_id_fkey',
          columns: ['owner_user_id'],
          references: { schema: 'public', table: 'user', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_message',
        foreignKey: {
          name: 'email_message_activity_id_fkey',
          columns: ['activity_id'],
          references: { schema: 'public', table: 'activity', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_never_log',
        foreignKey: {
          name: 'email_never_log_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_never_log',
        foreignKey: {
          name: 'email_never_log_user_id_fkey',
          columns: ['user_id'],
          references: { schema: 'public', table: 'user', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'mailbox',
        foreignKey: {
          name: 'mailbox_account_id_fkey',
          columns: ['account_id'],
          references: { schema: 'public', table: 'account', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'mailbox',
        foreignKey: {
          name: 'mailbox_user_id_fkey',
          columns: ['user_id'],
          references: { schema: 'public', table: 'user', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'mailbox_message',
        foreignKey: {
          name: 'mailbox_message_mailbox_id_fkey',
          columns: ['mailbox_id'],
          references: { schema: 'public', table: 'mailbox', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'mailbox_message',
        foreignKey: {
          name: 'mailbox_message_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'mailbox_message',
        foreignKey: {
          name: 'mailbox_message_email_message_id_workspace_id_fkey',
          columns: ['email_message_id', 'workspace_id'],
          references: { schema: 'public', table: 'email_message', columns: ['id', 'workspace_id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'outbound_email',
        foreignKey: {
          name: 'outbound_email_workspace_id_fkey',
          columns: ['workspace_id'],
          references: { schema: 'public', table: 'workspace', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'outbound_email',
        foreignKey: {
          name: 'outbound_email_mailbox_id_fkey',
          columns: ['mailbox_id'],
          references: { schema: 'public', table: 'mailbox', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'outbound_email',
        foreignKey: {
          name: 'outbound_email_created_by_id_fkey',
          columns: ['created_by_id'],
          references: { schema: 'public', table: 'user', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'outbound_email',
        foreignKey: {
          name: 'outbound_email_in_reply_to_id_fkey',
          columns: ['in_reply_to_id'],
          references: { schema: 'public', table: 'email_message', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'outbound_email',
        foreignKey: {
          name: 'outbound_email_email_message_id_fkey',
          columns: ['email_message_id'],
          references: { schema: 'public', table: 'email_message', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
