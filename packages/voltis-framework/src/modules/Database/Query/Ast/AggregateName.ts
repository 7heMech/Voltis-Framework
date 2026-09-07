/** The aggregate functions an `aggregate` node may name. */
export const AggregateName = {
    Count: "count",
    Sum: "sum",
    Avg: "avg",
    Min: "min",
    Max: "max",
    BoolAnd: "bool_and",
    BoolOr: "bool_or",
    StringAgg: "string_agg",
    ArrayAgg: "array_agg",
    JsonbAgg: "jsonb_agg",
} as const;

export type AggregateName = typeof AggregateName[keyof typeof AggregateName];
