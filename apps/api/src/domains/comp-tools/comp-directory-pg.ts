/** The Postgres adapter of `CompDirectory` (ADR 0062): parameterised SQL over the shared pool. */
import type { Pool } from "pg";
import { storeCall } from "../../platform/failures.ts";
import type {
  CompDirectoryService,
  DirectoryCompany,
  DirectoryContact,
  DirectoryDeal,
  ListPage,
} from "./comp-directory.ts";

interface CompanyRow {
  id: string;
  name: string;
  domain: string | null;
  industry: string | null;
  employee_count: string | null;
  city: string | null;
  country: string | null;
  description: string | null;
  owner_name: string | null;
  contacts: number;
  open_deals: number;
  last_activity_at: Date | null;
  created_at: Date;
  archived_at: Date | null;
  enriched_at: Date | null;
}

const iso = (date: Date | null) => date?.toISOString() ?? null;

const toCompany = (row: CompanyRow): DirectoryCompany => ({
  id: row.id,
  name: row.name,
  domain: row.domain,
  industry: row.industry,
  employee_count: row.employee_count,
  city: row.city,
  country: row.country,
  location: [row.city, row.country].filter(Boolean).join(", ") || null,
  description: row.description,
  ownerName: row.owner_name,
  contacts: Number(row.contacts),
  openDeals: Number(row.open_deals),
  lastActivityAt: iso(row.last_activity_at),
  createdAt: row.created_at.toISOString(),
  archivedAt: iso(row.archived_at),
  enrichedAt: iso(row.enriched_at),
});

const OPEN_STAGES = "('demo_booked','qualified_to_buy','decision_maker_bought_in','contract_sent')";

const COMPANY_COLUMNS = `c.id, c.name, c.domain, c.industry, c.employee_count, c.city, c.country, c.description, u.name AS owner_name,
  (SELECT count(*) FROM contact x WHERE x.company_id = c.id AND x.archived_at IS NULL) AS contacts,
  (SELECT count(*) FROM deal d WHERE d.company_id = c.id AND d.archived_at IS NULL AND d.stage IN ${OPEN_STAGES}) AS open_deals,
  c.last_activity_at, c.created_at, c.archived_at, c.enriched_at
  FROM company c LEFT JOIN "user" u ON u.id = c.owner_id`;

interface ContactRow {
  id: string;
  first_name: string;
  last_name: string | null;
  title: string | null;
  email: string | null;
  phone: string | null;
  company_id: string | null;
  company_name: string | null;
  owner_name: string | null;
  last_activity_at: Date | null;
  archived_at: Date | null;
  enriched_at: Date | null;
}

const toContact = (row: ContactRow): DirectoryContact => ({
  id: row.id,
  name: [row.first_name, row.last_name].filter(Boolean).join(" "),
  title: row.title,
  email: row.email,
  phone: row.phone,
  companyId: row.company_id,
  companyName: row.company_name,
  ownerName: row.owner_name,
  lastActivityAt: iso(row.last_activity_at),
  archivedAt: iso(row.archived_at),
  enrichedAt: iso(row.enriched_at),
});

const CONTACT_COLUMNS = `p.id, p.first_name, p.last_name, p.title, p.email, p.phone, p.company_id,
  c.name AS company_name, u.name AS owner_name, p.last_activity_at, p.archived_at, p.enriched_at
  FROM contact p LEFT JOIN company c ON c.id = p.company_id LEFT JOIN "user" u ON u.id = p.owner_id`;

interface DealRow {
  id: string;
  name: string;
  stage: string;
  amount: string | null;
  currency: string;
  expected_close_date: string | Date | null;
  company_id: string;
  company_name: string;
  owner_name: string | null;
  description: string | null;
  closed_reason: string | null;
  last_activity_at: Date | null;
  archived_at: Date | null;
}

const toDeal = (row: DealRow): DirectoryDeal => ({
  id: row.id,
  name: row.name,
  stage: row.stage,
  amount: row.amount,
  currency: row.currency,
  expectedCloseDate:
    row.expected_close_date instanceof Date
      ? row.expected_close_date.toISOString().slice(0, 10)
      : row.expected_close_date,
  companyId: row.company_id,
  companyName: row.company_name,
  ownerName: row.owner_name,
  description: row.description,
  closedReason: row.closed_reason,
  lastActivityAt: iso(row.last_activity_at),
  archivedAt: iso(row.archived_at),
});

const DEAL_COLUMNS = `d.id, d.name, d.stage, d.amount::text AS amount, d.currency, d.expected_close_date::text AS expected_close_date,
  d.company_id, c.name AS company_name, u.name AS owner_name, d.description, d.closed_reason, d.last_activity_at, d.archived_at
  FROM deal d JOIN company c ON c.id = d.company_id LEFT JOIN "user" u ON u.id = d.owner_id`;

/** `%` and `_` in a search are literal text, not patterns. */
const likeText = (query: string) => query.replaceAll(/[\\%_]/g, (match) => `\\${match}`);

const BY_NAME: ListPage = { order: "name" };

/**
 * The `oldest` order: creation time, then id, after the cursor that parameter `$cursor` holds
 * (null: from the start). A cursor is `<created_at>|<id>` (what `next` gives), so a page still
 * follows when that record was deleted since; a bare record id (older callers) is looked up. The
 * table and alias come from this file, never from the caller.
 */
function creationOrder(table: "company" | "contact" | "deal", alias: string, cursor: number) {
  const c = `$${cursor}::text`;

  return {
    where: `AND (${c} IS NULL OR (${alias}.created_at, ${alias}.id) > (
      CASE WHEN strpos(${c}, '|') > 0 THEN split_part(${c}, '|', 1)::timestamptz
           ELSE (SELECT a.created_at FROM ${table} a WHERE a.workspace_id = $1 AND a.id = ${c}) END,
      CASE WHEN strpos(${c}, '|') > 0 THEN split_part(${c}, '|', 2) ELSE ${c} END))`,
    order: `${alias}.created_at, ${alias}.id`,
  };
}

/** The cursor column of a list row: its creation time to the microsecond, then its id. */
const cursorColumn = (alias: string) =>
  `to_char(${alias}.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || ${alias}.id AS page_cursor`;

/** A list row with its cursor. */
const withCursor = <R extends { readonly page_cursor: string }, T>(row: R, map: (row: R) => T) => ({
  ...map(row),
  cursor: row.page_cursor,
});

/**
 * The WHERE part and ORDER BY of a list: the given name order, or creation order after a cursor.
 * In name order the cursor parameter is still sent (as null), so the parameter list is fixed.
 */
function listOrder(
  page: ListPage,
  table: "company" | "contact" | "deal",
  alias: string,
  cursor: number,
  byName: string,
) {
  return page.order === "oldest"
    ? creationOrder(table, alias, cursor)
    : { where: `AND $${cursor}::text IS NULL`, order: byName };
}

/** The cursor parameter: the `after` id in creation order, else null. */
const afterOf = (page: ListPage) => (page.order === "oldest" ? page.after : null);

/** The tools' reads, as parameterised SQL over the shared pool. Always scoped to one workspace. */
export function postgresDirectory(pool: Pool): CompDirectoryService {
  return {
    companies: (workspaceId, query, limit, page = BY_NAME) =>
      storeCall("directory.companies", async () => {
        const order = listOrder(page, "company", "c", 4, "lower(c.name)");

        const { rows } = await pool.query<CompanyRow & { page_cursor: string }>(
          `SELECT ${cursorColumn("c")}, ${COMPANY_COLUMNS} WHERE c.workspace_id = $1 AND c.archived_at IS NULL AND ($2 = '' OR c.name ILIKE '%' || $2 || '%' OR c.domain ILIKE '%' || $2 || '%')
          ${order.where} ORDER BY ${order.order} LIMIT $3`,
          [workspaceId, likeText(query), limit, afterOf(page)],
        );

        return rows.map((row) => withCursor(row, toCompany));
      }),
    company: (workspaceId, id) =>
      storeCall("directory.company", async () => {
        const { rows } = await pool.query<CompanyRow>(
          `SELECT ${COMPANY_COLUMNS} WHERE c.workspace_id = $1 AND c.id = $2`,
          [workspaceId, id],
        );

        return rows[0] ? toCompany(rows[0]) : null;
      }),
    contacts: (workspaceId, query, filter, limit, page = BY_NAME) =>
      storeCall("directory.contacts", async () => {
        const order = listOrder(
          page,
          "contact",
          "p",
          6,
          "lower(p.first_name), lower(coalesce(p.last_name, ''))",
        );

        const { rows } = await pool.query<ContactRow & { page_cursor: string }>(
          `SELECT ${cursorColumn("p")}, ${CONTACT_COLUMNS} WHERE p.workspace_id = $1 AND p.archived_at IS NULL AND ($3 = '' OR p.company_id = $3)
          AND ($5 = '' OR p.id IN (SELECT dc.contact_id FROM deal_contact dc WHERE dc.workspace_id = $1 AND dc.deal_id = $5))
          AND ($2 = '' OR (p.first_name || ' ' || coalesce(p.last_name, '')) ILIKE '%' || $2 || '%' OR p.email ILIKE '%' || $2 || '%' OR p.title ILIKE '%' || $2 || '%')
          ${order.where} ORDER BY ${order.order} LIMIT $4`,
          [workspaceId, likeText(query), filter.companyId, limit, filter.dealId, afterOf(page)],
        );

        return rows.map((row) => withCursor(row, toContact));
      }),
    contact: (workspaceId, id) =>
      storeCall("directory.contact", async () => {
        const { rows } = await pool.query<ContactRow>(
          `SELECT ${CONTACT_COLUMNS} WHERE p.workspace_id = $1 AND p.id = $2`,
          [workspaceId, id],
        );

        return rows[0] ? toContact(rows[0]) : null;
      }),
    deals: (workspaceId, query, filter, limit, page = BY_NAME) =>
      storeCall("directory.deals", async () => {
        const order = listOrder(
          page,
          "deal",
          "d",
          7,
          "d.expected_close_date NULLS LAST, lower(d.name)",
        );

        const { rows } = await pool.query<DealRow & { page_cursor: string }>(
          `SELECT ${cursorColumn("d")}, ${DEAL_COLUMNS} WHERE d.workspace_id = $1 AND d.archived_at IS NULL AND ($3 = '' OR d.company_id = $3)
          AND ($4 = '' OR ($4 = 'open' AND d.stage IN ${OPEN_STAGES}) OR ($4 = 'closed' AND d.stage NOT IN ${OPEN_STAGES}) OR d.stage = $4)
          AND ($6 = '' OR d.id IN (SELECT dc.deal_id FROM deal_contact dc WHERE dc.workspace_id = $1 AND dc.contact_id = $6))
          AND ($2 = '' OR d.name ILIKE '%' || $2 || '%' OR c.name ILIKE '%' || $2 || '%')
          ${order.where} ORDER BY ${order.order} LIMIT $5`,
          [
            workspaceId,
            likeText(query),
            filter.companyId,
            filter.stage,
            limit,
            filter.contactId,
            afterOf(page),
          ],
        );

        return rows.map((row) => withCursor(row, toDeal));
      }),
    deal: (workspaceId, id) =>
      storeCall("directory.deal", async () => {
        const { rows } = await pool.query<DealRow>(
          `SELECT ${DEAL_COLUMNS} WHERE d.workspace_id = $1 AND d.id = $2`,
          [workspaceId, id],
        );

        return rows[0] ? toDeal(rows[0]) : null;
      }),
    members: (workspaceId) =>
      storeCall("directory.members", async () => {
        const { rows } = await pool.query<{
          id: string;
          name: string;
          email: string;
          role: string;
        }>(
          'SELECT u.id, u.name, u.email, m.role FROM member m JOIN "user" u ON u.id = m."userId" WHERE m."organizationId" = $1 ORDER BY lower(u.name)',
          [workspaceId],
        );

        return rows;
      }),
    workspace: (workspaceId) =>
      storeCall("directory.workspace", async () => {
        const { rows } = await pool.query<{ name: string; website: string }>(
          "SELECT name, website FROM workspace WHERE id = $1",
          [workspaceId],
        );

        return rows[0] ?? null;
      }),
  };
}
