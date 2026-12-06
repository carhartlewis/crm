/**
 * What the column statements share. Nullable values and times travel as one JSON parameter
 * (`jsonb_to_record`): the raw SQL lane binds text and numbers only.
 */

export const json = <T>(value: T) => JSON.stringify(value);

export const iso = (date: Date | null) => (date ? date.toISOString() : null);

export const TEXT = "pg/text@1";
export const TIME = "pg/timestamptz-date@1";
export const INT = "pg/int4@1";
export const BOOL = "pg/bool@1";
export const JSONB = "pg/jsonb@1";
export const FLOAT = "pg/float4@1";
