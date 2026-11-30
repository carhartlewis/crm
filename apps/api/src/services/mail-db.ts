import type { QueryResult, QueryResultRow } from "pg";

/** The part of pg's Pool and PoolClient the mail services use. Tests wrap it to see each statement. */
export interface SqlQuery {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

export interface SqlPool extends SqlQuery {
  connect(): Promise<SqlQuery & { release(): void }>;
}
