/**
 * The scalar functions a `function` node may name — Postgres's own
 * spellings, closed so a function name can never come from userland
 * text.
 */
export const SqlFunctionName = {
    Lower: "lower",
    Upper: "upper",
    Length: "length",
    Trim: "trim",
    Abs: "abs",
    Round: "round",
    Coalesce: "coalesce",
    Nullif: "nullif",
    Greatest: "greatest",
    Least: "least",
    Now: "now",
    CurrentDate: "current_date",
    Random: "random",
    GenRandomUuid: "gen_random_uuid",
    Uuidv7: "uuidv7",
    ToTsVector: "to_tsvector",
    TsRank: "ts_rank",
    TsRankCd: "ts_rank_cd",
    TsHeadline: "ts_headline",
    JsonbSet: "jsonb_set",
    JsonbArrayLength: "jsonb_array_length",
    JsonArrayLength: "json_array_length",
    JsonbBuildObject: "jsonb_build_object",
    ToJsonb: "to_jsonb",
    ArrayLength: "array_length",
    ArrayAppend: "array_append",
    ArrayPrepend: "array_prepend",
    ArrayRemove: "array_remove",
    VectorDims: "vector_dims",
} as const;

export type SqlFunctionName = typeof SqlFunctionName[keyof typeof SqlFunctionName];
